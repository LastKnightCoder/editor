import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

if (process.env.TAU_PERF_BENCH !== "1") {
  console.log("运行 pnpm --filter desktop bench:perf-diagnostics 启用独立基准。");
  process.exit(0);
}

const temporary = await mkdtemp(path.join(os.tmpdir(), "tau-perf-bench-"));
try {
  const outfile = path.join(temporary, "recorder.mjs");
  await build({
    stdin: {
      contents: `export { PerfDiagnostics } from "./src-electron/main/services/perf-diagnostics";
        export { InputPerformance } from "./src/utils/input-performance";`,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      loader: "ts",
    },
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { PerfDiagnostics, InputPerformance } = await import(pathToFileURL(outfile).href);
  for (const [name, count, stepMs] of [
    ["normal", 1200, 100],
    ["burst", 20000, 1],
  ]) {
    let now = 0;
    const recorder = new PerfDiagnostics("benchmark", { now: () => now });
    const started = performance.now();
    for (let i = 0; i < count; i++) {
      now += stepMs;
      recorder.record(
        {
          t: now,
          kind: "stage",
          label: "content.snapshot",
          ms: 1,
          operationId: `bench-${i}`,
          context: { pageKey: "projects", contentId: 1 },
          values: { inputCount: 100 },
        },
        { pid: 1, type: "renderer", windowId: 1 }
      );
    }
    const elapsedMs = performance.now() - started;
    const snapshotStarted = performance.now();
    const snapshot = recorder.snapshot();
    console.log(
      JSON.stringify({
        name,
        count,
        elapsedMs: +elapsedMs.toFixed(2),
        microsecondsPerEvent: +((elapsedMs * 1000) / count).toFixed(2),
        snapshotMs: +(performance.now() - snapshotStarted).toFixed(2),
        retainedBytes: snapshot.collector.bytes,
        retainedEvents: snapshot.events.length,
        dropped: snapshot.collector.dropped,
      })
    );
  }
  let now = 0;
  const recorder = new PerfDiagnostics("editor-input", { now: () => now });
  const source = { pid: 2, type: "renderer", windowId: 1 };
  const inputs = new InputPerformance(event => recorder.record(event, source), 0);
  const started = performance.now();
  const count = 2400;
  for (let i = 0; i < count; i++) {
    now = i * 50;
    const sample = inputs.capture(
      now,
      { editorId: "benchmark", contentId: 1, blockCount: 1000, visible: true, focused: true },
      "keyboard"
    );
    inputs.alias(sample, now + 1);
    for (const [name, stamp] of [
      ["keydown", now],
      ["keypress", now + 1],
    ])
      inputs.observe({
        name,
        startTime: stamp,
        duration: i % 30 === 0 ? 120 : 24,
        processingStart: stamp + 1,
        processingEnd: stamp + 8,
        interactionId: i + 1,
      });
    if (i % 5 === 0) inputs.flush(now, i % 100 === 0);
  }
  now += 500;
  inputs.flush(now, true);
  const elapsedMs = performance.now() - started;
  const snapshot = recorder.snapshot();
  console.log(
    JSON.stringify({
      name: "editor-input-20hz",
      count,
      elapsedMs: +elapsedMs.toFixed(2),
      microsecondsPerInput: +((elapsedMs * 1000) / count).toFixed(2),
      retainedBytes: snapshot.collector.bytes,
      dropped: snapshot.collector.dropped,
      inputs: snapshot.summary.inputs,
    })
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
