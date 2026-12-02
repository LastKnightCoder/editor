import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { parseArgs, promisify } from "node:util";
import { createRequire } from "node:module";
import { spawn, execFile } from "node:child_process";

const desktop = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(desktop, "package.json"));
const { build } = require("esbuild");
const electron = require("electron");
const { values } = parseArgs({
  options: {
    "source-data": { type: "string" },
    ffmpeg: { type: "string" },
    audio: { type: "string" },
    keep: { type: "boolean", default: false },
  },
});
assert(
  values["source-data"] && values.ffmpeg,
  "请提供 --source-data <本机模型数据目录> --ffmpeg <现有 ffmpeg 路径>"
);
const sourceData = await fs.realpath(values["source-data"]);
const ffmpeg = await fs.realpath(values.ffmpeg);
const output = path.join(desktop, "output/model-storage");
await fs.mkdir(output, { recursive: true });
const work = await fs.mkdtemp(path.join(output, "verification-"));
let audio;
if (values.audio) audio = await fs.realpath(values.audio);
else {
  assert.equal(process.platform, "win32", "请通过 --audio 提供一段有口播的录音");
  audio = path.join(work, "口播录音.wav");
  const script = `Add-Type -AssemblyName System.Speech
$speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()
$speaker.SetOutputToWaveFile($env:TAU_MODEL_STORAGE_AUDIO)
$speaker.Speak('这是模型目录迁移测试，迁移之后仍然可以正常转录。')
$speaker.Dispose()`;
  await promisify(execFile)(
    path.join(
      process.env.SystemRoot || "C:\\Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe"
    ),
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    { windowsHide: true, env: { ...process.env, TAU_MODEL_STORAGE_AUDIO: audio } }
  );
}
const temporaryRoot = await fs.realpath(os.tmpdir());
const crossTarget = await fs.mkdtemp(path.join(temporaryRoot, "tau-model-storage-real-"));
const optionsFile = path.join(work, "options.json");
await fs.writeFile(optionsFile, JSON.stringify({ sourceData, ffmpeg, audio, crossTarget }));
const raw = {
  name: "raw-text",
  setup(build) {
    build.onResolve({ filter: /\?raw$/ }, args => ({
      path: path.resolve(args.resolveDir, args.path.slice(0, -4)),
      namespace: "raw",
    }));
    build.onLoad({ filter: /.*/, namespace: "raw" }, async args => ({
      contents: await fs.readFile(args.path, "utf8"),
      loader: "text",
    }));
  },
};
const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  tsconfig: path.join(desktop, "tsconfig.json"),
  external: [
    "electron",
    "node-llama-cpp",
    "electron-log",
    "fluent-ffmpeg",
    "https-proxy-agent",
    "7zip-min",
  ],
  plugins: [raw],
  logLevel: "warning",
};
await build({
  ...common,
  entryPoints: [path.join(desktop, "scripts/model-storage/runner.ts")],
  outfile: path.join(work, "runner.cjs"),
});
await build({
  ...common,
  entryPoints: [path.join(desktop, "src-electron/main/workers/local-inference.worker.ts")],
  outfile: path.join(work, "local-inference-worker.js"),
});
const bootstrap = path.join(desktop, "scripts/model-storage/bootstrap.cjs");

async function run(scenario, profile, expected = 0) {
  await fs.mkdir(profile, { recursive: true });
  console.log(`[model-storage] ${scenario}`);
  const logfile = path.join(work, scenario + ".log");
  const startedAt = performance.now();
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [bootstrap, scenario, profile, optionsFile], {
    cwd: desktop,
    windowsHide: true,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let tail = "";
  let writing = Promise.resolve();
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", chunk => {
      const message = chunk.toString();
      tail = (tail + message).slice(-12000);
      writing = writing.then(() => fs.appendFile(logfile, chunk));
      if (stream === child.stdout)
        for (const line of message.split(/\r?\n/))
          if (line.startsWith("[model-storage]")) console.log(line);
    });
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  await writing;
  assert.equal(code, expected, `${scenario} 未通过，日志：${logfile}\n${tail}`);
  return { scenario, code, milliseconds: performance.now() - startedAt };
}

const results = [];
try {
  results.push(await run("real-models", path.join(work, "profile")));
  for (const phase of ["copying", "published", "switching", "cleaning"]) {
    const profile = path.join(work, "crash-" + phase);
    results.push(await run("crash-" + phase, profile, 79));
    results.push(await run("recover", profile));
  }
  const real = JSON.parse(await fs.readFile(path.join(work, "profile/result.json"), "utf8"));
  await fs.writeFile(
    path.join(work, "results.json"),
    JSON.stringify({ success: true, results, real }, null, 2)
  );
  console.log(`[model-storage] 全部实测通过：${path.join(work, "results.json")}`);
  if (!values.keep) {
    for (const entry of await fs.readdir(work, { withFileTypes: true })) {
      if (!entry.isDirectory() || !(entry.name === "profile" || entry.name.startsWith("crash-")))
        continue;
      const target = path.resolve(work, entry.name);
      assert(target.startsWith(work + path.sep) && !target.startsWith(sourceData + path.sep));
      await fs.rm(target, { recursive: true, force: true });
    }
  }
} finally {
  assert(path.dirname(crossTarget) === (await fs.realpath(os.tmpdir())));
  assert(path.basename(crossTarget).startsWith("tau-model-storage-real-"));
  await fs.rm(crossTarget, { recursive: true, force: true });
}
