import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export async function verifyDesktopBrowser(page, desktop, output, model) {
  const require = createRequire(join(desktop, "package.json"));
  const WebSocket = require("ws");
  const initialized = await page.evaluate(() =>
    window.electron.invoke("module-init:init-module", "browser-companion")
  );
  assert.equal(initialized.success, true, JSON.stringify(initialized));
  const socket = new WebSocket("ws://127.0.0.1:24678/browser", {
    origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
  const pending = new Map();
  const events = [];
  const marker = "BROWSER_NATIVE_" + randomBytes(8).toString("hex");
  let pageCalls = 0;
  socket.on("message", raw => {
    const frame = JSON.parse(raw);
    if (frame.type === "JsonRpcResponse") {
      const request = pending.get(frame.id);
      if (!request) return;
      pending.delete(frame.id);
      clearTimeout(request.timer);
      if (frame.error) request.reject(new Error(frame.error.message));
      else request.resolve(frame.result);
    } else if (frame.type === "JsonRpcRequest" && frame.method === "page.tool") {
      pageCalls++;
      socket.send(
        JSON.stringify({
          type: "JsonRpcResponse",
          id: frame.id,
          method: frame.method,
          result: { content: marker },
          error: null,
        })
      );
    } else if (frame.method === "ai.run.event") events.push(frame.data);
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Browser protocol timeout: " + method));
      }, 120000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ type: "JsonRpcRequest", id, method, params }));
    });
  try {
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const pairing = await request("pair.request", {
      clientId: "verification-" + randomBytes(10).toString("hex"),
      nonce: randomBytes(32).toString("hex"),
      info: { browser: "Native protocol verification", os: process.platform, version: "1" },
    });
    assert.equal(pairing.status, "pending");
    const prompts = await page.evaluate(() =>
      window.electron.invoke("browser-companion:pending-prompts")
    );
    assert.equal(prompts.length, 1);
    await page.evaluate(
      id =>
        window.electron.invoke("browser-companion:pair-decide", id, true, [
          "chat",
          "annotations",
          "notes",
          "tools",
        ]),
      prompts[0].requestId
    );
    await request("models.list", {});
    const runId = randomUUID(),
      sessionId = randomUUID(),
      url = "https://example.com/native-browser-verification";
    await request("ai.run.start", {
      runId,
      model,
      session: { id: sessionId, pageUrl: url },
      sessionMode: "create",
      messages: [
        {
          role: "user",
          content:
            "Call page_marker to obtain the live page marker. Then use sql_query with SELECT COUNT(*) AS n FROM articles. Report both tool results. Do not call any other tools.",
        },
      ],
      browserTools: [
        {
          type: "function",
          function: {
            name: "page_marker",
            description: "Read the current page verification marker",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
    });
    const deadline = Date.now() + 120000;
    while (!events.some(value => value.runId === runId && value.event.type === "settled")) {
      assert(Date.now() < deadline, "Browser run did not settle");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const settled = events.find(value => value.runId === runId && value.event.type === "settled");
    assert.equal(settled.event.ok, true, JSON.stringify(settled));
    assert(pageCalls > 0, "The model did not execute the page tool");
    const transcript = await page.evaluate(
      ({ url, session }) =>
        window.electron.invoke("browser-companion:transcript", { url, session }),
      { url, session: sessionId }
    );
    assert(transcript);
    const serialized = JSON.stringify(transcript);
    assert(serialized.includes(marker), "The original page result was not persisted");
    const executions = transcript.messages.flatMap(message =>
      (message.assistant_blocks ?? []).flatMap(block => (block.execution ? [block.execution] : []))
    );
    const sql = executions.find(execution => execution.toolName === "sql_query");
    assert.equal(sql?.status, "success", JSON.stringify(sql));
    assert.deepEqual(JSON.parse(sql.output).rows, [{ n: 0 }]);
    assert(
      executions.some(
        execution =>
          execution.toolName === "page_marker" &&
          execution.status === "success" &&
          execution.output === marker
      )
    );
    assert(
      !serialized.includes("会话所属数据库尚未就绪") && !serialized.includes("工具快照已失效"),
      serialized
    );
    assert(events.some(value => value.event.type === "usage"));
    writeFileSync(
      join(output, "browser-transcript.json"),
      JSON.stringify({ events, transcript }, null, 2)
    );
    return {
      actualWebSocketPairing: true,
      nativeBrowserSession: true,
      originalPageToolCalls: pageCalls,
      desktopSqlTool: true,
      usageAndTranscriptPersisted: true,
    };
  } finally {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error("Verification closed"));
    }
    socket.close();
  }
}
