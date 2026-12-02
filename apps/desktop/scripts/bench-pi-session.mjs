import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.TAU_PERF_BENCH !== "1") {
  console.log("运行 pnpm --filter desktop bench:pi-session 启用独立会话基准。");
  process.exit(0);
}
const root = fileURLToPath(new URL("..", import.meta.url));
const label = process.argv.find(value => value.startsWith("--label="))?.slice(8) ?? "current";
if (!/^[\w-]+$/.test(label)) throw new Error("基准标签无效");
const baseline = process.argv.includes("--baseline");
const stress = process.argv.includes("--stress");
const diagnose = process.argv.includes("--diagnose");
const profile = process.argv.includes("--profile");
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const output = path.join(root, "output/pi-session-performance");
await mkdir(output, { recursive: true });
// 让独立 Electron 实例使用与应用相同的 Pi 依赖。
const temporary = await mkdtemp(path.join(output, ".runtime-"));
try {
  const entry = path.join(root, "src-electron/main/modules/agent-runtime/read-view.ts");
  await build({
    ...(baseline
      ? {
          stdin: {
            contents: execFileSync(
              "git",
              [
                "show",
                `${revision}:apps/desktop/src-electron/main/modules/agent-runtime/read-view.ts`,
              ],
              { cwd: root, encoding: "utf8" }
            ),
            resolveDir: path.dirname(entry),
            sourcefile: entry,
            loader: "ts",
          },
        }
      : { entryPoints: [entry] }),
    outfile: path.join(temporary, "read-view.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["@earendil-works/pi-coding-agent"],
  });
  await writeFile(
    path.join(temporary, "producer.cjs"),
    `
    const { performance } = require('node:perf_hooks');
    process.parentPort.on('message', ({ data }) => {
      let sequence = 0, timer;
      const event = { type: 'message_update', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(data.replyBytes) }] } };
      const emit = () => {
        process.parentPort.postMessage({ sequence: ++sequence, sentAt: performance.timeOrigin + performance.now(), event });
        if (sequence === data.count) clearInterval(timer);
      };
      if (data.intervalMs) timer = setInterval(emit, data.intervalMs);
      else for (let i = 0; i < data.count; i++) emit();
    });
    process.parentPort.postMessage({ ready: true });
  `
  );
  await writeFile(
    path.join(temporary, "main.cjs"),
    `
    const assert = require('node:assert/strict');
    const { app, utilityProcess } = require('electron');
    const { performance, monitorEventLoopDelay, PerformanceObserver } = require('node:perf_hooks');
    const { writeFile } = require('node:fs/promises');
    const path = require('node:path');
    app.setPath('userData', path.join(__dirname, 'profile'));
    app.on('window-all-closed', () => undefined);
    const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] ?? 0;
    const rounded = value => +value.toFixed(3);
    app.whenReady().then(async () => {
      const { PiSessionReadView } = await import('./read-view.mjs');
      const results = [];
      const historyEntries = ${stress ? 20000 : 128}, count = ${stress ? 3600 : 240}, replyBytes = ${stress ? 131072 : 4096};
      for (const historyMiB of ${JSON.stringify(stress ? [100] : [10, 100])}) for (const mode of ${JSON.stringify(stress ? ["stream"] : ["stream", "burst"])}) {
        const context = { workspaceId: 'benchmark', sessionId: 'benchmark-session', epoch: 'benchmark' };
        const header = { type: 'session', version: 3, id: context.sessionId, timestamp: '2026-12-02T00:00:00.000Z', cwd: __dirname };
        const entries = Array.from({ length: historyEntries }, (_, index) => ({
          type: 'message', id: 'entry-' + index, parentId: index ? 'entry-' + (index - 1) : null,
          timestamp: header.timestamp,
          message: { role: 'user', content: 'x'.repeat(historyMiB * 1024 * 1024 / historyEntries), timestamp: index },
        }));
        const checkpoint = { sequence: 0, context, phase: 'ready', sessionId: context.sessionId,
          sessionFile: path.join(__dirname, 'session.jsonl'), cwd: __dirname,
          isIdle: false, isStreaming: true, isCompacting: false, thinkingLevel: 'off', activeTools: [], revision: 'initial',
          history: { reset: true, header, baseSize: 0, baseId: null, entries, leafId: entries.at(-1).id } };
        const view = new PiSessionReadView();
        const initialStarted = performance.now();
        view.accept(checkpoint, context);
        const initialMs = performance.now() - initialStarted;
        const metadataStarted = performance.now();
        view.sessionManager.getSessionId(); view.sessionManager.getSessionFile();
        view.sessionManager.getCwd(); view.sessionManager.getLeafId();
        const metadataMs = performance.now() - metadataStarted;
        const delta = { ...checkpoint, history: { ...checkpoint.history, reset: false, baseSize: entries.length, baseId: entries.at(-1).id, entries: [] } };
        const durations = [], latencies = [];
        const producer = utilityProcess.fork(path.join(__dirname, 'producer.cjs'));
        await new Promise((resolve, reject) => {
          producer.once('message', resolve);
          producer.once('exit', code => reject(new Error('事件生产进程提前退出：' + code)));
        });
        const histogram = monitorEventLoopDelay({ resolution: 1 });
        let inspector;
        const inspect = (method, params = {}) => new Promise((resolve, reject) =>
          inspector.post(method, params, (error, result) => error ? reject(error) : resolve(result)));
        if (${profile}) {
          inspector = new (require('node:inspector').Session)();
          inspector.connect();
          await inspect('Profiler.enable');
          await inspect('Profiler.setSamplingInterval', { interval: 1000 });
          await inspect('Profiler.start');
        }
        histogram.enable();
        await new Promise(resolve => setTimeout(resolve, 20));
        const started = performance.now();
        const diagnostics = { gc: [], stalls: [] };
        let heartbeat, gcObserver, lastSequence = 0;
        if (${diagnose}) {
          gcObserver = new PerformanceObserver(list => {
            for (const entry of list.getEntries()) if (entry.duration >= 1)
              diagnostics.gc.push({ atMs: rounded(entry.startTime - started), durationMs: rounded(entry.duration), kind: entry.detail.kind });
          });
          gcObserver.observe({ entryTypes: ['gc'] });
          let last = performance.now(), cpu = process.cpuUsage();
          heartbeat = setInterval(() => {
            const now = performance.now(), nextCpu = process.cpuUsage();
            if (now - last > 20) diagnostics.stalls.push({ atMs: rounded(now - started), gapMs: rounded(now - last),
              cpuMs: rounded((nextCpu.user - cpu.user + nextCpu.system - cpu.system) / 1000), lastSequence,
              heapMiB: rounded(process.memoryUsage().heapUsed / 1024 / 1024) });
            last = now; cpu = nextCpu;
          }, 10);
        }
        await new Promise((resolve, reject) => {
          producer.on('message', packet => {
            try {
              const eventStarted = performance.now();
              assert(view.accept({ ...delta, sequence: packet.sequence }, context));
              view.acceptEvent(packet.event, context);
              view.status;
              view.sessionManager.getSessionId(); view.sessionManager.getSessionFile();
              view.sessionManager.getCwd(); view.sessionManager.getLeafId();
              durations.push(performance.now() - eventStarted);
              latencies.push(performance.timeOrigin + performance.now() - packet.sentAt);
              lastSequence = packet.sequence;
              if (packet.sequence === count) resolve();
            } catch (error) { reject(error); }
          });
          producer.postMessage({ count, replyBytes, intervalMs: mode === 'stream' ? 8 : 0 });
        });
        const elapsedMs = performance.now() - started;
        await new Promise(resolve => setTimeout(resolve, 20));
        histogram.disable();
        clearInterval(heartbeat);
        gcObserver?.disconnect();
        if (inspector) {
          const captured = await inspect('Profiler.stop');
          inspector.disconnect();
          await writeFile(${JSON.stringify(path.join(output, `${label}.cpuprofile`))}, JSON.stringify(captured.profile));
        }
        producer.kill();
        const appended = { ...entries.at(-1), id: 'appended', parentId: entries.at(-1).id, message: { role: 'user', content: 'new', timestamp: 240 } };
        const appendStarted = performance.now();
        view.accept({ ...delta, sequence: count + 1, history: { ...delta.history, entries: [appended], leafId: appended.id } }, context);
        const appendMs = performance.now() - appendStarted;
        assert.equal(view.sessionManager.getLeafId(), appended.id);
        const result = { historyMiB, historyEntries, replyBytes, mode, count, initialMs: rounded(initialMs), metadataMs: rounded(metadataMs),
          elapsedMs: rounded(elapsedMs), eventP95Ms: rounded(percentile(durations, .95)), eventMaxMs: rounded(Math.max(...durations)),
          deliveryP95Ms: rounded(percentile(latencies, .95)), deliveryMaxMs: rounded(Math.max(...latencies)),
          eventLoopMaxMs: rounded(histogram.max / 1e6), appendMs: rounded(appendMs) };
        results.push({ ...result, ...(${diagnose} ? { diagnostics } : {}) });
        console.log(JSON.stringify(result));
      }
      const report = { label: ${JSON.stringify(label)}, revision: ${JSON.stringify(revision)}, baseline: ${baseline}, stress: ${stress},
        platform: process.platform, arch: process.arch, cpu: require('node:os').cpus()[0].model,
        electron: process.versions.electron, node: process.versions.node, results };
      report.responsiveness = {
        scope: 'Streaming events, delivery, metadata reads and append; initial history loading is measured separately',
        passed: results.every(result => result.eventMaxMs < 50 && result.eventLoopMaxMs < 50 &&
          result.deliveryMaxMs < 100 && result.metadataMs < 50 && result.appendMs < 50),
      };
      await writeFile(${JSON.stringify(path.join(output, `${label}.json`))}, JSON.stringify(report, null, 2));
      if (process.argv.includes('--assert-responsive')) for (const result of results) {
        assert(result.eventMaxMs < 50, '单次流事件阻塞超过 50ms');
        assert(result.eventLoopMaxMs < 50, '主进程事件循环阻塞超过 50ms');
        assert(result.deliveryMaxMs < 100, '流事件积压超过 100ms');
        assert(result.metadataMs < 50 && result.appendMs < 50, '历史访问或追加阻塞超过 50ms');
      }
      app.exit(0);
    }).catch(error => { console.error(error); app.exit(1); });
  `
  );
  const executable = createRequire(path.join(root, "package.json"))("electron");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve, reject) => {
    const child = spawn(executable, [path.join(temporary, "main.cjs"), ...process.argv.slice(2)], {
      env,
      stdio: "inherit",
    });
    const timeout = setTimeout(() => child.kill(), 120_000);
    child.once("error", error => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", code => {
      clearTimeout(timeout);
      code === 0 ? resolve() : reject(new Error(`会话基准失败：${code}`));
    });
  });
} finally {
  await rm(temporary, { recursive: true, force: true });
}
