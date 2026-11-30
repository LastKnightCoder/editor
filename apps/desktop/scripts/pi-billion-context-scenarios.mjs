import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const text = message =>
  message.content
    ?.filter(c => c.type === "text")
    .map(c => c.text)
    .join("\n") ?? "";
const results = run =>
  run
    .entries()
    .filter(e => e.message?.role === "toolResult")
    .map(e => e.message);

export async function exercisePiEcosystem({ report, installed, start, stage, save, profile }) {
  const only = process.argv
    .find(arg => arg.startsWith("--only="))
    ?.slice(7)
    .split(",");
  async function scenario(name, work) {
    if (only && !only.includes(name)) return;
    stage(name);
    const result = { name, status: "running", startedAt: new Date().toISOString() };
    report.scenarios.push(result);
    save();
    try {
      assert(installed.get("billion-context")?.result.loaded, "Original package failed to load");
      result.evidence = await work();
      result.status = "passed";
      installed.get("billion-context").result.functional = true;
    } catch (error) {
      Object.assign(result, { status: "failed", error: error.message, stack: error.stack });
    }
    result.finishedAt = new Date().toISOString();
    save();
  }
  async function call(
    run,
    name,
    prompt,
    check = m => !m.isError && m.details?.outcome !== "failure"
  ) {
    const offset = results(run).length;
    await run.prompt(prompt);
    const calls = results(run)
      .slice(offset)
      .filter(m => m.toolName === name);
    assert(calls.length > 0, "Real model did not call " + name);
    assert(
      calls.some(check),
      "Original tool contract failed: " + name + ": " + calls.map(text).join("\n")
    );
    return calls.find(check);
  }
  const begin = options => start(["billion-context"], options);

  await scenario("automatic-nudge-with-documented-test-threshold", async () => {
    const config = {
      autoUpdate: false,
      compress: { modelContextLimit: 24000, maxContextLimit: "50%", minPressureBenefitTokens: 0 },
    };
    let configPath;
    const run = await begin({
      label: "bili-auto",
      env: { BILI_CONFIG_FILE: join(profile, "bili-auto-config.json") },
      setup: ({ cwd }) => {
        configPath = join(profile, "bili-auto-config.json");
        writeFileSync(configPath, JSON.stringify(config));
        writeFileSync(
          join(cwd, "auto-ledger.txt"),
          Array.from(
            { length: 150 },
            (_, i) =>
              `${i} AUTONUDGE中文 ${createHash("sha256")
                .update("auto" + i)
                .digest("hex")} verified original test record`
          ).join("\n")
        );
      },
    });
    try {
      await run.session.setActiveTools(["read", "compress", "acp_status"]);
      await run.prompt(
        "Read auto-ledger.txt in one call with offset 1 and limit 160. After consuming it, follow any active context-maintenance nudge from the extension, then briefly report readiness. Do not modify any files."
      );
      const folded = results(run).filter(
        m => m.toolName === "compress" && m.details?.outcome === "applied"
      );
      assert(folded.length > 0, "No automatic compress followed the extension nudge");
      const status = await call(
        run,
        "acp_status",
        'Call acp_status once with scope "compressed" and report briefly.'
      );
      assert(/\bb\d+\b/.test(text(status)), "Automatic compression did not create a block");
      assert.equal(run.faults.length, 0);
      return {
        config,
        configPath,
        compressions: folded,
        status: text(status),
        transcript: run.label + ".session.jsonl",
        thresholdNote:
          "Explicit documented 24000 window / 50% soft threshold for bounded verification; not the default window or threshold",
      };
    } finally {
      await run.close();
    }
  });

  await scenario("native-model-status-and-commands", async () => {
    const run = await begin({ label: "bili-status" });
    try {
      await run.prompt("Reply exactly BILI_MODEL_OK. Do not use any tools.");
      const status = await call(
        run,
        "acp_status",
        "Call acp_status exactly once and report the context status briefly."
      );
      assert(/storage: sqlite/i.test(text(status)), "No working SQLite storage");
      await run.prompt("/acp");
      await run.prompt("/acp-cache");
      const commands = run
        .entries()
        .filter(e => ["bili-acp-status", "bili-acp-cache"].includes(e.customType));
      assert(commands.some(e => e.customType === "bili-acp-status" && /inline/.test(e.content)));
      assert(commands.some(e => e.customType === "bili-acp-cache" && /requests/.test(e.content)));
      assert.equal(run.faults.length, 0);
      return {
        tools: run.session.getActiveToolNames(),
        status: text(status),
        commands,
        transcript: run.label + ".session.jsonl",
      };
    } finally {
      await run.close();
    }
  });

  await scenario("compress-search-reopen-decompress-original", async () => {
    const marker = "BILI_LEDGER_中文_" + report.runId.slice(0, 8);
    const hashes = Array.from({ length: 180 }, (_, i) =>
      createHash("sha256")
        .update("bili-original-" + i)
        .digest("hex")
    );
    const fixture =
      hashes
        .map(
          (hash, i) =>
            `${String(i).padStart(3, "0")} | ${marker} | exact-record=${hash} | 状态=已核对; 保留原始记录用于恢复。`
        )
        .join("\n") + "\n";
    const run = await begin({
      label: "bili-fold",
      biliKey: "fold-persistence",
      setup: ({ cwd }) => writeFileSync(join(cwd, "ledger.txt"), fixture),
    });
    try {
      await run.session.setActiveTools([
        "read",
        "compress",
        "decompress",
        "search_context",
        "acp_status",
        "acp_cache",
      ]);
      await call(
        run,
        "read",
        'Call read exactly once with {"path":"ledger.txt","offset":1,"limit":181}. Acknowledge the record count briefly, and stop. Do not split the read into pages or compress until asked.',
        m => hashes.every(hash => text(m).includes(hash))
      );
      const before = await call(
        run,
        "acp_status",
        'Call acp_status once with scope "uncompressed", view "messages", tool "read", limit 10. Report its result briefly.'
      );
      const folded = await call(
        run,
        "compress",
        `The ledger has now been fully consumed. Compress ONLY the read result for ledger.txt into one concise summary, topic ${marker}. Use its exact live ref from the ACP tags or the previous status, not the user instructions. Preserve the record count and marker, do not repeat individual hashes. Use the original compress tool content string format. Call compress once then stop.`,
        m => !m.isError && m.details?.outcome === "applied"
      );
      const blockId = text(folded).match(/\bb\d+\b/)?.[0];
      assert(blockId, "Compression receipt did not identify a block");
      const compressed = await call(
        run,
        "acp_status",
        'Call acp_status once with scope "compressed" and report the active block briefly.'
      );
      assert(text(compressed).includes(blockId), "Compressed block absent from live status");
      const found = await call(
        run,
        "search_context",
        `Call search_context once with query "${marker}". Repeat its block ID.`,
        m => text(m).includes(blockId)
      );
      const sessionFile = run.session.sessionFile;
      const sessionId = run.session.sessionId;
      await run.close();
      const reopened = await begin({
        label: "bili-fold-reopened",
        biliKey: "fold-persistence",
        cwd: run.cwd,
        agentDir: run.agentDir,
        sessionFile,
      });
      try {
        assert.equal(reopened.session.sessionId, sessionId);
        const restored = await call(
          reopened,
          "acp_status",
          'Call acp_status once with scope "compressed". Do not compress or decompress yet.',
          m => text(m).includes(blockId)
        );
        const exportFile = join(run.cwd, "restored-ledger.txt");
        const decompressed = await call(
          reopened,
          "decompress",
          `Call decompress exactly once with blockId "${blockId}", full true, and toFile "${exportFile}". Do not read or regenerate the original ledger.txt. Stop after the tool result.`
        );
        assert(existsSync(exportFile), "Original decompress did not export a file");
        const original = readFileSync(exportFile, "utf8");
        assert(original.includes(marker), "Export omitted original Unicode marker");
        assert(
          hashes.every(hash => original.includes(hash)),
          "Decompressed export lost original ledger records"
        );
        await reopened.prompt("/acp-cache");
        assert.equal(run.faults.length + reopened.faults.length, 0);
        return {
          marker,
          fixtureBytes: Buffer.byteLength(fixture),
          originalRecordsVerified: hashes.length,
          blockId,
          before: text(before),
          compression: folded,
          compressed: text(compressed),
          search: text(found),
          persistedStatus: text(restored),
          decompression: text(decompressed),
          exportFile,
          sessions: [run.label, reopened.label].map(s => s + ".session.jsonl"),
          dataDirectory: join(profile, "bili", report.runId, "fold-persistence"),
        };
      } finally {
        await reopened.close();
      }
    } finally {
      await run.close();
    }
  });

  await scenario("two-concurrent-containers-context-isolation", async () => {
    const runs = [];
    const markers = [
      "BILIALPHA" + report.runId.replaceAll("-", ""),
      "BILIBETA" + report.runId.replaceAll("-", ""),
    ];
    try {
      for (let i = 0; i < 2; i++)
        runs.push(
          await begin({
            label: "bili-isolation-" + i,
            biliKey: "shared-context-isolation",
            setup: ({ cwd }) =>
              writeFileSync(
                join(cwd, "isolation.txt"),
                Array.from(
                  { length: 90 },
                  (_, n) =>
                    `${n} ${markers[i]} ${createHash("sha256")
                      .update(markers[i] + n)
                      .digest("hex")} 中文隔离夹具`
                ).join("\n")
              ),
          })
        );
      const evidence = await Promise.all(
        runs.map(async (run, i) => {
          await run.session.setActiveTools(["read", "compress", "search_context", "acp_status"]);
          await call(
            run,
            "read",
            'Call read exactly once with {"path":"isolation.txt","offset":1,"limit":100}. Then acknowledge and stop. Do not compress yet.',
            m => text(m).includes(markers[i])
          );
          await call(
            run,
            "compress",
            `The read result for isolation.txt is consumed. Compress ONLY that single read result into one summary with topic and exact marker ${markers[i]}. Use its actual ACP ref, retain the count 90 and marker, omit individual hashes. Call compress once then stop.`,
            m => !m.isError && m.details?.outcome === "applied"
          );
          const status = await call(
            run,
            "acp_status",
            'Call acp_status once with scope "compressed". Report briefly.'
          );
          const found = await call(
            run,
            "search_context",
            `Call search_context with query "${markers[i]}" once, then stop.`,
            m => /Found [1-9]/.test(text(m))
          );
          const foreign = await call(
            run,
            "search_context",
            `Call search_context with query "${markers[1 - i]}" once, then stop.`
          );
          assert(
            /no.*(match|found|result|block)/i.test(text(foreign)),
            "Foreign compressed block appeared in search: " + text(foreign)
          );
          return {
            sessionId: run.session.sessionId,
            status: text(status),
            ownSearch: text(found),
            foreignSearch: text(foreign),
            transcript: run.label + ".session.jsonl",
          };
        })
      );
      assert.notEqual(runs[0].session.sessionId, runs[1].session.sessionId);
      assert.equal(runs.flatMap(run => run.faults).length, 0);
      const sessionFiles = runs.map(run => run.session.sessionFile);
      await Promise.all(runs.map(run => run.close()));
      for (let i = 0; i < runs.length; i++) {
        const reopened = await begin({
          label: "bili-isolation-reopened-" + i,
          biliKey: "shared-context-isolation",
          cwd: runs[i].cwd,
          agentDir: runs[i].agentDir,
          sessionFile: sessionFiles[i],
        });
        try {
          const found = await call(
            reopened,
            "search_context",
            `Call search_context exactly once with query "${markers[i]}". Do not read any files.`,
            m => /Found [1-9]/.test(text(m))
          );
          evidence[i].persistedSearch = text(found);
          evidence[i].reopenedTranscript = reopened.label + ".session.jsonl";
          assert.equal(reopened.faults.length, 0);
        } finally {
          await reopened.close();
        }
      }
      return {
        concurrentContainers: 2,
        sharedDataDirectory: join(profile, "bili", report.runId, "shared-context-isolation"),
        sessions: evidence,
      };
    } finally {
      await Promise.all(runs.map(run => run.close()));
    }
  });

  await scenario("two-concurrent-containers-shared-default-storage", async () => {
    const runs = [];
    try {
      for (let i = 0; i < 2; i++)
        runs.push(await begin({ label: "bili-shared-" + i, biliKey: "shared-default-storage" }));
      const statuses = await Promise.all(
        runs.map(async run => {
          await run.prompt("Reply BILI_SHARED_OK without calling any tools.");
          const status = await call(
            run,
            "acp_status",
            "Call acp_status exactly once with the empty object {}. Omit scope and view so the default overview includes storage status. Report briefly."
          );
          assert(
            /storage: sqlite/i.test(text(status)),
            "Shared profile lost SQLite support: " + text(status)
          );
          return {
            sessionId: run.session.sessionId,
            status: text(status),
            transcript: run.label + ".session.jsonl",
          };
        })
      );
      assert.equal(runs.flatMap(run => run.faults).length, 0);
      return {
        concurrentContainers: runs.length,
        sharedDataDirectory: join(profile, "bili", report.runId, "shared-default-storage"),
        sessions: statuses,
      };
    } finally {
      await Promise.all(runs.map(run => run.close()));
    }
  });
}
