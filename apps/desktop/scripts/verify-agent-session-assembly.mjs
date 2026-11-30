import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { buildAgentRuntimeVerification } from "./agent-runtime-verification-build.mjs";
import { buildAgentRuntimeWorker } from "./build-agent-runtime-worker.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const electronMode = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

async function verify() {
  const mode = electronMode ? "electron" : "node";
  const output = join(desktop, "output", "agent-session-assembly-" + mode);
  mkdirSync(output, { recursive: true });
  const root = mkdtempSync(join(tmpdir(), "tau-session-assembly-"));
  const report = {
    runId: process.env.TAU_SESSION_ASSEMBLY_RUN_ID ?? randomUUID(),
    status: "running",
    mode,
    startedAt: new Date().toISOString(),
    checks: {},
    errors: [],
    modelRequests: 0,
    fullApplicationIntegration: false,
  };
  const save = () =>
    writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  let session, server, child, processHandle;
  const deadline = AbortSignal.timeout(120000);
  const waitFor = promise => {
    deadline.throwIfAborted();
    let abort;
    const canceled = new Promise((_resolve, reject) => {
      abort = () => reject(deadline.reason);
      deadline.addEventListener("abort", abort, { once: true });
    });
    return Promise.race([promise, canceled]).finally(() =>
      deadline.removeEventListener("abort", abort)
    );
  };
  let diagnostics = "";
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const oldToolEntered = Promise.withResolvers(),
    oldToolRelease = Promise.withResolvers(),
    oldToolFinished = Promise.withResolvers();
  const prepared = [],
    disposed = [],
    calls = [];
  const appendOutput = value => {
    diagnostics = (diagnostics + String(value)).slice(-32000);
  };
  try {
    save();
    if (!process.argv.includes("--reuse-build")) await buildAgentRuntimeVerification(desktop);
    if (electronMode) {
      const { build } = await import("vite");
      await buildAgentRuntimeWorker(build, desktop);
    }
    const bundles = join(desktop, "output/agent-runtime-process");
    const { RemotePiSession } = await import(pathToFileURL(join(bundles, "session.mjs")).href);
    const { PiSessionAccess } = await import(pathToFileURL(join(bundles, "access.mjs")).href);
    const { currentPiHostExecution } = await import(
      pathToFileURL(join(bundles, "execution.mjs")).href
    );
    const processes = await import(pathToFileURL(join(bundles, mode + ".mjs")).href);
    const a = join(root, "资料库 A"),
      b = join(root, "资料库 B"),
      fail = join(root, "装配失败");
    for (const path of [a, b, fail]) mkdirSync(path, { recursive: true });
    const target = SessionManager.create(b, b, { id: randomUUID() });
    target.appendMessage({ role: "user", content: "seed", timestamp: Date.now() });
    const failedTarget = SessionManager.create(fail, fail, { id: randomUUID() });
    failedTarget.appendMessage({ role: "user", content: "failed seed", timestamp: Date.now() });
    const extension = join(root, "assembly-probe.ts");
    writeFileSync(
      extension,
      `export default function(pi) {
      pi.registerTool({ name: 'assembly_probe', label: 'Assembly probe', description: 'Verify the current native host binding', parameters: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'] },
        async execute(_id, args, _signal, _update, ctx) {
          const outcome = await ctx.executeTool('assembly_write', { marker: args.marker });
          pi.appendEntry('assembly-native-proof', { nativePid: process.pid, sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd, prompt: ctx.getSystemPrompt(), result: outcome.result.details });
          return outcome.result;
        }
      });
    }`
    );
    server = createServer(async (request, response) => {
      try {
        let raw = "";
        for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw);
        report.modelRequests++;
        const messages = body.messages.filter(
          message => message.role !== "system" && message.role !== "developer"
        );
        const user = [...messages].reverse().find(message => message.role === "user");
        const marker =
          typeof user?.content === "string"
            ? user.content
            : user?.content
                ?.filter(part => part.type === "text")
                .map(part => part.text)
                .join(" ");
        const latest = messages.at(-1);
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        const base = {
          id: randomUUID(),
          object: "chat.completion.chunk",
          created: 1,
          model: "fixture",
        };
        const send = packet =>
          response.write("data: " + JSON.stringify({ ...base, ...packet }) + "\n\n");
        if (latest?.role !== "tool") {
          assert(
            body.tools?.some(tool => tool.function?.name === "assembly_probe"),
            "Actual native probe is not active"
          );
          send({
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: randomUUID(),
                      type: "function",
                      function: { name: "assembly_probe", arguments: JSON.stringify({ marker }) },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          });
          send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
        } else {
          send({
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Assembly completed" },
                finish_reason: null,
              },
            ],
          });
          send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
        }
        send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } });
        response.end("data: [DONE]\n\n");
      } catch (error) {
        report.errors.push(error.stack ?? String(error));
        oldToolEntered.reject(error);
        if (!response.headersSent) response.writeHead(500);
        response.end(error.message);
      }
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert(address && typeof address !== "string");
    const access = new PiSessionAccess();
    const base = {
      resources: { extensions: [extension], skills: [], prompts: [], themes: [] },
      modules: [],
      desktop: {
        bridgedNames: ["assembly_write"],
        activeBridgeNames: ["assembly_write"],
        hostToolsOnly: false,
        dynamicPrompt: false,
        retryMaxRetries: 0,
      },
    };
    session = await RemotePiSession.create({
      id: randomUUID(),
      workspaceId: "library-a",
      cwd: a,
      agentDir: join(root, "agent"),
      access,
      signal: deadline,
      tools: [],
      process: () => {
        if (electronMode) {
          processHandle = processes.spawnElectronAgentRuntime(
            join(desktop, "dist-electron/main/agent-runtime-worker.mjs"),
            {
              cwd: a,
              name: "Session assembly verification",
              onOutput: (_channel, data) => appendOutput(data),
            }
          );
          return processHandle;
        }
        const env = { ...process.env };
        delete env.ELECTRON_RUN_AS_NODE;
        child = fork(join(bundles, "worker.mjs"), [], {
          cwd: a,
          env,
          stdio: ["ignore", "pipe", "pipe", "ipc"],
          windowsHide: true,
        });
        child.stdout?.on("data", appendOutput);
        child.stderr?.on("data", appendOutput);
        processHandle = processes.nodeAgentProcess(child);
        return processHandle;
      },
      initialization: {
        providers: [
          {
            id: "assembly",
            name: "Assembly",
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            api: "openai-completions",
            apiKey: "fixture-not-secret",
            models: [
              {
                id: "fixture",
                input: ["text"],
                reasoning: false,
                contextWindow: 64000,
                maxTokens: 1024,
              },
            ],
          },
        ],
        modelRef: { providerId: "assembly", modelId: "fixture" },
        sessionDir: a,
        initialMessages: [],
        ...base,
      },
      authorize: async () => undefined,
      systemPrompt: () => "",
      resolveWorkspace: (target, previous) =>
        target.sessionFile?.startsWith(b + sep)
          ? "library-b"
          : target.sessionFile?.startsWith(fail + sep)
            ? "failed-library"
            : previous,
      assemble: async (next, context) => {
        const scope = { ...context.execution };
        if (next.sessionId === failedTarget.getSessionId())
          throw new Error("controlled target assembly failure");
        if (next.sessionId === target.getSessionId()) {
          entered.resolve();
          await release.promise;
        }
        context.signal.throwIfAborted();
        const token = randomUUID();
        prepared.push({ token, scope, reason: next.reason, cwd: next.cwd });
        return {
          configuration: { ...base, systemPrompt: `assembly:${scope.workspaceId}:${token}` },
          resource: {
            dispose() {
              disposed.push(token);
            },
          },
          tools: [
            {
              name: "assembly_write",
              label: "Assembly write",
              description: "Write proof to the bound target",
              parameters: {
                type: "object",
                properties: { marker: { type: "string" } },
                required: ["marker"],
              },
              async execute(_id, args, signal) {
                const execution = currentPiHostExecution();
                calls.push({ token, scope, execution, marker: args.marker });
                const holding = args.marker === "hold-original";
                try {
                  if (holding) {
                    oldToolEntered.resolve();
                    await oldToolRelease.promise;
                  }
                  signal?.throwIfAborted();
                  const value = {
                    token,
                    library: scope.workspaceId,
                    sessionId: scope.sessionId,
                    marker: args.marker,
                  };
                  appendFileSync(
                    join(next.cwd, "actual-writes.jsonl"),
                    JSON.stringify(value) + "\n"
                  );
                  return {
                    content: [{ type: "text", text: JSON.stringify(value) }],
                    details: value,
                  };
                } finally {
                  if (holding) oldToolFinished.resolve();
                }
              },
            },
          ],
        };
      },
      onError: error => appendOutput(error.stack ?? error),
    });
    const stamp = () => ({ ...session.operationContext, requestId: randomUUID() });
    const operate = (domain, method, payload) =>
      session.operate(
        { domain, method, payloadVersion: { major: 1, minor: 0 }, payload },
        stamp(),
        deadline
      );
    const prompt = text => operate("session", "prompt", { text, expandPromptTemplates: false });
    const oldPid = await operate("runtime", "diagnostics", null);
    const oldRun = prompt("hold-original").then(
      value => ({ value }),
      error => ({ error: { code: error.code, message: error.message } })
    );
    await waitFor(oldToolEntered.promise);
    await operate("session", "abort", null);
    await oldRun;
    const switching = operate("session", "switch", { path: target.getSessionFile() });
    await waitFor(entered.promise);
    assert.equal(session.isIdle, false);
    assert.throws(() => session.operationContext, /尚未就绪/);
    assert.throws(() => access.acquire([target.getSessionFile()]), /正在打开或修改/);
    oldToolRelease.resolve();
    await waitFor(oldToolFinished.promise);
    assert.equal(
      calls.filter(call => call.marker === "hold-original")[0].scope.workspaceId,
      "library-a"
    );
    release.resolve();
    await switching;
    await prompt("target-write");
    const native = session.sessionManager
      .getEntries()
      .find(entry => entry.type === "custom" && entry.customType === "assembly-native-proof");
    assert(native?.type === "custom");
    assert.equal(native.data.result.library, "library-b");
    assert.equal(native.data.sessionId, target.getSessionId());
    assert.equal(native.data.cwd, b);
    assert(native.data.prompt.includes("assembly:library-b:"));
    assert.equal(native.data.nativePid, oldPid.pid);
    const written = readFileSync(join(b, "actual-writes.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse);
    assert.deepEqual(
      written.map(value => value.marker),
      ["target-write"]
    );
    const seed = target.getEntries().find(entry => entry.type === "message");
    await operate("history", "fork", { entryId: seed.id, position: "at" });
    await prompt("fork-write");
    const forkScope = session.operationContext;
    assert.notEqual(forkScope.sessionId, target.getSessionId());
    assert.equal(forkScope.workspaceId, "library-b");
    const lastCall = calls.at(-1);
    assert.equal(lastCall.scope.sessionId, forkScope.sessionId);
    assert.equal(lastCall.execution.sessionId, forkScope.sessionId);
    assert.notEqual(lastCall.token, calls.find(call => call.marker === "target-write").token);
    await assert.rejects(
      operate("session", "switch", { path: failedTarget.getSessionFile() }),
      /controlled target assembly failure/
    );
    assert.equal(session.isIdle, false);
    report.checks = {
      targetAssemblyCompletesBeforeNativeReady: true,
      targetFileLeaseHeldDuringPreparation: true,
      oldCanceledHandlerCannotWriteThroughNewBinding: true,
      actualNativeToolUsesNewHostExecutor: true,
      realNativeContextAndSystemPromptMatchTarget: true,
      nativeForkGetsIndependentAssembly: true,
      assemblyFailureDoesNotFallBackToPreviousTools: true,
    };
    await session.dispose();
    assert.equal(session.hasExited, true);
    assert.deepEqual([...disposed].sort(), prepared.map(value => value.token).sort());
    report.checks.resourcesRetainedUntilConfirmedExitAndAllReleased = true;
    report.prepared = prepared;
    report.calls = calls;
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.errors.push(error.stack ?? String(error));
  } finally {
    release.resolve();
    oldToolRelease.resolve();
    try {
      await session?.dispose();
    } catch (error) {
      report.errors.push(error.stack ?? String(error));
    }
    if (processHandle && !session?.hasExited) {
      try {
        await processHandle.terminate();
      } catch (error) {
        report.errors.push(error.stack ?? String(error));
      }
    }
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    report.finishedAt = new Date().toISOString();
    if (report.errors.length) report.status = "failed";
    report.diagnostics = diagnostics;
    if (report.status === "passed" && !report.errors.length) {
      try {
        assert(resolve(root).startsWith(resolve(tmpdir()) + sep), "Cleanup escaped temporary root");
        rmSync(root, { recursive: true, force: true });
      } catch (error) {
        report.errors.push(error.stack ?? String(error));
        report.status = "failed";
      }
    }
    save();
    console.log(JSON.stringify(report, null, 2));
  }
  return report.status === "passed" && !report.errors.length ? 0 : 1;
}

async function verifyElectron() {
  const runId = randomUUID();
  const env = { ...process.env, TAU_SESSION_ASSEMBLY_RUN_ID: runId };
  delete env.ELECTRON_RUN_AS_NODE;
  const require = createRequire(join(desktop, "package.json"));
  const code = await new Promise((resolve, reject) => {
    const child = spawn(
      require("electron"),
      [fileURLToPath(import.meta.url), ...process.argv.slice(2)],
      { cwd: desktop, env, stdio: "inherit", windowsHide: true }
    );
    child.once("error", reject);
    child.once("exit", resolve);
  });
  const report = JSON.parse(
    readFileSync(join(desktop, "output/agent-session-assembly-electron/report.json"), "utf8")
  );
  assert.equal(report.runId, runId);
  assert.equal(report.mode, "electron");
  assert.equal(report.status, "passed");
  assert.deepEqual(report.errors, []);
  assert.equal(code, 0);
}

if (!electronMode && process.argv.includes("--electron")) await verifyElectron();
else if (electronMode) {
  const { app } = await import("electron");
  const profile = mkdtempSync(join(tmpdir(), "tau-session-assembly-electron-"));
  app.setPath("userData", profile);
  app.on("window-all-closed", () => {});
  void app
    .whenReady()
    .then(verify)
    .then(
      code => app.exit(code),
      error => {
        console.error(error);
        app.exit(1);
      }
    );
} else process.exitCode = await verify();
