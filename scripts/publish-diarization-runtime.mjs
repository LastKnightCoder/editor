// 说话人分离运行包：从 sherpa-onnx 官方发布取分离程序与模型，按平台重新打包，发布到 dl.taunote.app 并固定客户端清单。
// 用法：pnpm publish:diarization-runtime [--platform darwin-arm64|darwin-x64|win32-x64] [--dry-run]
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { R2_PUBLIC_BASE_URL, createR2Client } from "./r2-client.mjs";

const work = fileURLToPath(
  new URL("../apps/desktop/release/diarization-runtime/", import.meta.url)
);
const manifestDir = fileURLToPath(
  new URL("../apps/desktop/src-electron/main/services/speaker-diarization/", import.meta.url)
);

const GH = "https://github.com/k2-fsa/sherpa-onnx/releases/download";
const SHERPA_VERSION = "2.0.3";
/** 运行包目录结构版本；改布局时加一，客户端据此判断是否兼容 */
const LAYOUT = 1;

const PROGRAMS = {
  "darwin-arm64": {
    url: `${GH}/v${SHERPA_VERSION}/sherpa-onnx-v${SHERPA_VERSION}-osx-arm64-shared.tar.bz2`,
    sha256: "14afb4ed15dc4f376c69be5a795039824e47f5ffcfc2488556f796ecaf420d07",
    bytes: 21914267,
    // 程序的 rpath 含 @loader_path/../lib，动态库放 lib/
    files: [
      [
        "bin/sherpa-onnx-offline-speaker-diarization",
        "bin/sherpa-onnx-offline-speaker-diarization",
      ],
      ["lib/libonnxruntime.dylib", "lib/libonnxruntime.dylib"],
    ],
  },
  "darwin-x64": {
    url: `${GH}/v${SHERPA_VERSION}/sherpa-onnx-v${SHERPA_VERSION}-osx-x64-shared.tar.bz2`,
    sha256: "8fdd4f2c4dcda061437f68b292ebee9f3be1f3ab0f533cbbd20be9730dae68f0",
    bytes: 24628586,
    files: [
      [
        "bin/sherpa-onnx-offline-speaker-diarization",
        "bin/sherpa-onnx-offline-speaker-diarization",
      ],
      ["lib/libonnxruntime.dylib", "lib/libonnxruntime.dylib"],
    ],
  },
  "win32-x64": {
    // MT 版静态链接 C 运行库，不需要用户装 VC++ 运行库；程序只导入 onnxruntime.dll
    url: `${GH}/v${SHERPA_VERSION}/sherpa-onnx-v${SHERPA_VERSION}-win-x64-shared-MT-Release.tar.bz2`,
    sha256: "1d2414ac8921f718ba3188782f80475f525a3d82eeb59cef75ceb9360fbf8182",
    bytes: 32180449,
    files: [
      [
        "bin/sherpa-onnx-offline-speaker-diarization.exe",
        "bin/sherpa-onnx-offline-speaker-diarization.exe",
      ],
      ["bin/onnxruntime.dll", "bin/onnxruntime.dll"],
      ["bin/onnxruntime_providers_shared.dll", "bin/onnxruntime_providers_shared.dll"],
    ],
  },
};

const SEGMENTATION = {
  url: `${GH}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`,
  sha256: "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
  bytes: 6958444,
  files: [
    ["model.int8.onnx", "models/segmentation.int8.onnx"],
    ["LICENSE", "licenses/pyannote-segmentation-3.0.txt"],
  ],
};

const EMBEDDING = {
  url: `${GH}/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx`,
  sha256: "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25",
  bytes: 28281139,
  target: "models/embedding.onnx",
};

const SHERPA_LICENSE = {
  url: `https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v${SHERPA_VERSION}/LICENSE`,
  sha256: "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
  target: "licenses/sherpa-onnx.txt",
};

/** 冒烟用的四人中文录音；只在与本机同平台的运行包上执行 */
const SMOKE_WAV = {
  url: `${GH}/speaker-segmentation-models/0-four-speakers-zh.wav`,
  sha256: "bedf036caed208386c67b4ef4b11f83d74dd0d420b102163a1c33cd09cde7010",
  bytes: 1819586,
};

const NOTICE = `本运行包用于 Tau 的「区分说话人」，内容取自以下上游发布，未作修改：
- sherpa-onnx v${SHERPA_VERSION} 说话人分离程序与 onnxruntime（Apache-2.0，licenses/sherpa-onnx.txt）
- pyannote segmentation-3.0 的 ONNX 转换版（MIT，licenses/pyannote-segmentation-3.0.txt）
- 3D-Speaker CAM++ 中文声纹模型（Apache-2.0，https://github.com/modelscope/3D-Speaker）
`;

async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** 下载到缓存目录；已有且摘要一致时直接复用 */
async function fetchPinned({ url, sha256, bytes }) {
  const target = join(work, "upstream", sha256);
  await mkdir(join(work, "upstream"), { recursive: true });
  if ((await sha256File(target).catch(() => "")) !== sha256)
    execFileSync("curl", ["--fail", "--location", "--retry", "3", "--output", target, url], {
      stdio: "inherit",
    });
  if ((await sha256File(target)) !== sha256 || (bytes && (await stat(target)).size !== bytes))
    throw new Error(`上游文件校验失败：${url}`);
  return target;
}

async function extract(archive, name) {
  const dir = join(work, "extract", name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  execFileSync("tar", ["-xjf", archive, "-C", dir]);
  const [top] = await readdir(dir);
  return join(dir, top);
}

async function place(from, root, target) {
  const to = join(root, target);
  await mkdir(join(to, ".."), { recursive: true });
  await copyFile(from, to);
}

const inputsSha256 = platform =>
  createHash("sha256")
    .update(
      JSON.stringify([
        LAYOUT,
        PROGRAMS[platform].sha256,
        SEGMENTATION.sha256,
        EMBEDDING.sha256,
        SHERPA_LICENSE.sha256,
        NOTICE,
      ])
    )
    .digest("hex");

const hostPlatform = `${process.platform}-${process.arch}`;
const executable = platform => PROGRAMS[platform].files[0][1];

async function build(platform) {
  const program = PROGRAMS[platform];
  const stage = join(work, "stage", platform);
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });

  const programDir = await extract(await fetchPinned(program), platform);
  for (const [from, to] of program.files) await place(join(programDir, from), stage, to);
  const segDir = await extract(await fetchPinned(SEGMENTATION), "segmentation");
  for (const [from, to] of SEGMENTATION.files) await place(join(segDir, from), stage, to);
  await place(await fetchPinned(EMBEDDING), stage, EMBEDDING.target);
  await place(await fetchPinned(SHERPA_LICENSE), stage, SHERPA_LICENSE.target);
  await writeFile(join(stage, "NOTICE.txt"), NOTICE);
  await writeFile(
    join(stage, "runtime.json"),
    JSON.stringify(
      {
        layout: LAYOUT,
        sherpaOnnx: SHERPA_VERSION,
        executable: executable(platform),
        segmentationModel: "models/segmentation.int8.onnx",
        embeddingModel: "models/embedding.onnx",
      },
      null,
      2
    ) + "\n"
  );
  if (!platform.startsWith("win32"))
    execFileSync("chmod", ["755", join(stage, executable(platform))]);

  if (platform === hostPlatform) await smoke(stage, platform);

  const tmp = join(work, `${platform}.tar.gz`);
  execFileSync("tar", ["-czf", tmp, "-C", stage, "."]);
  return tmp;
}

/** 用四人录音跑一次分离：至少分出两个说话人才算可用 */
async function smoke(stage, platform) {
  const wav = await fetchPinned(SMOKE_WAV);
  {
    const output = execFileSync(
      join(stage, executable(platform)),
      [
        "--clustering.cluster-threshold=0.5",
        `--segmentation.pyannote-model=${join(stage, "models/segmentation.int8.onnx")}`,
        `--embedding.model=${join(stage, "models/embedding.onnx")}`,
        wav,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    );
    const speakers = new Set(
      [...output.matchAll(/^\s*[\d.]+ -- [\d.]+ (speaker_\d+)\s*$/gm)].map(m => m[1])
    );
    if (speakers.size < 2) throw new Error(`冒烟失败：只分出 ${speakers.size} 个说话人`);
    console.log(`[${platform}] 冒烟通过：分出 ${speakers.size} 个说话人`);
  }
}

const manifestPath = platform => join(manifestDir, `bundle-${platform}.json`);

async function publish(platform, dryRun) {
  const inputs = inputsSha256(platform);
  const pinned = JSON.parse(await readFile(manifestPath(platform), "utf8").catch(() => "null"));
  if (pinned?.inputsSha256 === inputs && !dryRun) {
    const head = await fetch(pinned.url, { method: "HEAD" });
    if (head.ok) return console.log(`[${platform}] 已是最新：${pinned.url}`);
  }

  const tmp = await build(platform);
  const sha = await sha256File(tmp);
  const bytes = (await stat(tmp)).size;
  const key = `runtimes/speaker-diarization/${platform}/${sha}.tar.gz`;
  const url = `${R2_PUBLIC_BASE_URL}/${key}`;
  if (dryRun) return console.log(`[${platform}] 试跑完成，未上传：${tmp}（${bytes} 字节）`);

  const existing = await fetch(url + "?check=exists", { method: "HEAD" });
  if (existing.status === 404)
    await createR2Client().putFile(key, tmp, "public, max-age=31536000, immutable");
  else if (!existing.ok) throw new Error("检查 R2 公开文件失败 HTTP " + existing.status);
  const publicFile = await fetch(url);
  if (!publicFile.ok || !publicFile.body) throw new Error("公开下载失败 HTTP " + publicFile.status);
  const hash = createHash("sha256");
  for await (const chunk of publicFile.body) hash.update(chunk);
  if (hash.digest("hex") !== sha) throw new Error("公开下载未通过 SHA-256 校验，客户端清单未更新");

  await mkdir(manifestDir, { recursive: true });
  await writeFile(
    manifestPath(platform),
    JSON.stringify(
      { layout: LAYOUT, sherpaOnnx: SHERPA_VERSION, sha256: sha, bytes, inputsSha256: inputs, url },
      null,
      2
    ) + "\n"
  );
  console.log(`[${platform}] 已验证并固定客户端运行包 ${url}`);
}

async function main() {
  if (process.platform === "win32")
    throw new Error("请在 macOS 或 Linux 上运行：打包需要保留可执行权限");
  const i = process.argv.indexOf("--platform");
  const only = i > 0 ? process.argv[i + 1] : undefined;
  if (only && !PROGRAMS[only])
    throw new Error(`未知平台 ${only}，可选：${Object.keys(PROGRAMS).join(" / ")}`);
  const dryRun = process.argv.includes("--dry-run");
  for (const platform of only ? [only] : Object.keys(PROGRAMS)) await publish(platform, dryRun);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
