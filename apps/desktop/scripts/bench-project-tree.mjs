import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

if (process.env.TAU_PROJECT_TREE_STRESS !== "1")
  throw new Error("使用 TAU_PROJECT_TREE_STRESS=1 显式运行隔离压力基准");
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const fixture = join(root, "e2e/project-tree-benchmark");
const output = join(root, "output/project-tree-performance");
const outDir = join(output, "native-renderer");
const sizesArg = process.argv.find(value => value.startsWith("--sizes="));
const sizes = sizesArg ? sizesArg.slice(8).split(",").map(Number) : [500, 5000, 10000];
if (sizes.some(size => !Number.isInteger(size) || size < 3 || size > 20000))
  throw new Error("目录规模须在 3–20000 之间");
const results = [];
let server;
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
await mkdir(output, { recursive: true });
function runElectron(profile, url, size) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(require("electron"), [profile], {
      env: {
        ...env,
        TAU_PROJECT_TREE_URL: url,
        TAU_PROJECT_TREE_SIZE: String(size),
        TAU_PROJECT_TREE_PROFILE: profile,
      },
      windowsHide: true,
      stdio: "pipe",
    });
    let diagnostics = "";
    const remember = chunk => {
      diagnostics = (diagnostics + chunk).slice(-16000);
    };
    child.stdout.on("data", remember);
    child.stderr.on("data", remember);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`原生目录基准超时：${diagnostics}`));
    }, 120000);
    child.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", code => {
      clearTimeout(timer);
      resolveRun({ code, diagnostics });
    });
  });
}
try {
  if (!process.argv.includes("--skip-build")) {
    await build({
      root,
      configLoader: "runner",
      mode: "whiteboard-benchmark",
      logLevel: "error",
      resolve: {
        alias: [{ find: "@/page/PageProvider", replacement: join(fixture, "navigation.ts") }],
      },
      build: {
        outDir,
        emptyOutDir: false,
        rolldownOptions: { input: join(fixture, "index.html") },
      },
    });
  }
  server = await preview({
    root,
    configFile: false,
    logLevel: "error",
    build: { outDir },
    preview: { host: "127.0.0.1", port: 0, open: false },
  });
  const base = server.resolvedUrls.local[0];
  for (const size of sizes) {
    const profile = await mkdtemp(join(tmpdir(), "tau-project-tree-benchmark-"));
    try {
      await copyFile(join(fixture, "main.cjs"), join(profile, "index.js"));
      await copyFile(join(fixture, "preload.cjs"), join(profile, "preload.cjs"));
      await writeFile(
        join(profile, "package.json"),
        JSON.stringify({ name: "tau-project-tree-benchmark", main: "index.js" })
      );
      const url = `${base}e2e/project-tree-benchmark/index.html?size=${size}`;
      const processResult = await runElectron(profile, url, size);
      let capture;
      try {
        capture = JSON.parse(await readFile(join(profile, "result.json"), "utf8"));
      } catch {
        const startup = await readFile(join(profile, "startup.json"), "utf8").catch(
          () => "未进入基准主进程脚本"
        );
        throw new Error(
          `原生窗口未留下结果，退出码 ${processResult.code}：${startup}\n${processResult.diagnostics}`
        );
      }
      assert.equal(capture.status, "complete", JSON.stringify(capture.result));
      assert.equal(processResult.code, 0, processResult.diagnostics);
      const result = capture.result;
      assert.ok(result.maxMounted < result.initialMounted * 3, "挂载规模超出视口预算");
      assert.ok(result.cacheAtBottom < result.initialMounted * 3, "正文缓存随滚动累积");
      assert.ok(result.collapsedCacheSize <= 1, "折叠后仍保留整支正文");
      results.push({ size, ...result });
      await writeFile(
        join(output, "native-tree-stress.json"),
        JSON.stringify(
          {
            runtime: process.version,
            electron: require("electron/package.json").version,
            transport:
              "isolated Electron IPC fixtures; production renderer; offscreen 60Hz viewport",
            results,
          },
          null,
          2
        )
      );
      console.log(
        JSON.stringify({
          size,
          mounted: result.initialMounted,
          p95Ms: result.p95Ms,
          bodyCache: result.cacheAtBottom,
        })
      );
    } finally {
      for (const name of ["startup.json", "renderer.log", "loaded.json", "result.json"]) {
        const contents = await readFile(join(profile, name)).catch(() => undefined);
        if (contents) await writeFile(join(output, `native-${size}-${name}`), contents);
      }
      if (resolve(profile).startsWith(resolve(tmpdir()) + sep))
        await rm(profile, { recursive: true, force: true, maxRetries: 2 });
    }
  }
} finally {
  if (server) await new Promise(resolveClose => server.httpServer.close(resolveClose));
}
