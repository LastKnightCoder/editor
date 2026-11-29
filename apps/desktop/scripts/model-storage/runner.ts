import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { app } from "electron";
import { ModelStorage, modelStorage } from "../../src-electron/main/services/model-storage";
import { storedModels } from "../../src-electron/main/services/model-storage-catalog";
import {
  recognizedModels,
  collectModelFiles,
} from "../../src-electron/main/services/model-storage-migration";
import localInference from "../../src-electron/main/modules/local-inference";
import { LocalTranscriptionService } from "../../src-electron/main/services/local-transcription";
import FfmpegService from "../../src-electron/main/utils/FfmpegService";
import PathUtil from "../../src-electron/main/utils/PathUtil";
import type { ModelStorageKind } from "../../src/commands/contracts/model-storage";

const execute = promisify(execFile);
const log = (value: unknown) =>
  console.log("[model-storage]", typeof value === "string" ? value : JSON.stringify(value));
async function hash(filename: string) {
  const value = createHash("sha256");
  for await (const chunk of createReadStream(filename)) value.update(chunk);
  return value.digest("hex");
}
const similarity = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0);
function assertVector(result: Awaited<ReturnType<typeof localInference.embedTexts>>) {
  assert.equal(result.dimensions, 1024);
  for (const vector of result.embeddings) {
    assert.equal(vector.length, 1024);
    assert.ok(vector.every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-5);
  }
}

export async function run(scenario: string, profile: string, optionsFile: string) {
  const options = JSON.parse(await fs.readFile(optionsFile, "utf8"));
  const reportFile = path.join(profile, "result.json");
  const vectorFile = "bge-m3/bge-m3-Q8_0.gguf";
  const vectorSource = path.join(profile, "embedding-models");
  const vectorTarget = path.join(profile, "迁移目标 中文 空格");
  if (scenario.startsWith("crash-") || scenario === "recover") {
    if (scenario !== "recover") {
      await fs.mkdir(path.join(vectorSource, "bge-m3"), { recursive: true });
      await fs.writeFile(path.join(vectorSource, vectorFile), Buffer.alloc(2 * 1024 * 1024, 7));
      await fs.mkdir(vectorTarget, { recursive: true });
      const phase = scenario.slice("crash-".length);
      if (phase === "published") {
        const rename = fs.rename.bind(fs);
        fs.rename = async (from, to) => {
          await rename(from, to);
          if (to === path.join(vectorTarget, "bge-m3")) app.exit(79);
        };
      }
      modelStorage.setHooks({
        progress: value => {
          if (value.phase === phase && (phase !== "copying" || value.copiedBytes > 0)) app.exit(79);
        },
      });
      await modelStorage.change({
        id: scenario,
        kind: "embedding",
        directory: vectorSource,
        target: vectorTarget,
        mode: "move",
      });
      throw new Error("未到达预期中断点：" + scenario);
    }
    const current = modelStorage.directory("embedding");
    const original = await fs.readFile(path.join(current, vectorFile));
    assert.ok(original.equals(Buffer.alloc(original.length, 7)));
    if (current === vectorSource) {
      await modelStorage.change({
        id: "retry",
        kind: "embedding",
        directory: current,
        target: vectorTarget,
        mode: "move",
      });
      assert.ok((await fs.readFile(path.join(vectorTarget, vectorFile))).equals(original));
      assert.equal(
        (await fs.readdir(vectorTarget)).filter(name => name.startsWith(".tau-model-move-")).length,
        0
      );
    } else assert.equal(current, vectorTarget);
    await fs.writeFile(
      reportFile,
      JSON.stringify({ scenario, recovered: true, directory: modelStorage.directory("embedding") })
    );
    return;
  }

  const records: Array<{ filename: string; sha256: string }> = [];
  const speechSource = path.join(profile, "models");
  log("正在复制真实模型到独立测试目录，原文件保持只读");
  for (const kind of ["transcription", "embedding"] as const) {
    const original = path.join(
      options.sourceData,
      kind === "embedding" ? "embedding-models" : "models"
    );
    const destination = kind === "embedding" ? vectorSource : speechSource;
    const names = await recognizedModels(original, storedModels(kind));
    assert.ok(names.length > 0, "没有找到真实模型：" + original);
    const manifests = await collectModelFiles(original, names);
    for (const model of manifests) {
      for (const file of model.files) {
        const filename = path.join(original, model.name, file.name);
        records.push({ filename, sha256: await hash(filename) });
      }
      await fs.cp(path.join(original, model.name), path.join(destination, model.name), {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    }
  }
  await fs.symlink(
    path.join(options.sourceData, "bin"),
    path.join(profile, "bin"),
    process.platform === "win32" ? "junction" : "dir"
  );
  const state = path.join(profile, "app-state");
  await fs.mkdir(state);
  await fs.writeFile(path.join(state, "setting.json"), '{"language":"zh-CN"}');
  PathUtil.getAppDir = () => state;
  // 固定解码器发现边界，实际解码与模型推理仍走生产代码，避免实测触发用户的工具自动更新。
  FfmpegService.ensureBinary = async () => options.ffmpeg;
  const audio = path.join(profile, "场景录音.wav");
  await execute(
    options.ffmpeg,
    [
      "-nostdin",
      "-y",
      "-v",
      "error",
      "-i",
      options.audio,
      "-t",
      "6",
      "-ar",
      "16000",
      "-ac",
      "1",
      audio,
    ],
    { windowsHide: true }
  );

  let phase = "";
  modelStorage.setHooks({
    beforeChange: async kind => {
      if (kind === "embedding") await localInference.unload();
    },
    progress: value => {
      if (value.phase !== phase) {
        phase = value.phase;
        log({ kind: value.kind, phase, totalBytes: value.totalBytes });
      }
    },
  });
  const texts = [
    "把本地模型迁移到另一块磁盘，继续检索我的笔记。",
    "A local embedding model can run without a network connection.",
  ];
  let realInferenceBatches = 0;
  const embed = () => {
    realInferenceBatches++;
    return localInference.embedTexts(texts, {
      modelName: "bge-m3",
      devicePolicy: "cpu",
      priority: "interactive",
    });
  };
  log("bge-m3：真实推理基线");
  const before = await embed();
  assertVector(before);

  const kind: ModelStorageKind = "embedding";
  const cross = options.crossTarget;
  const sourceDrive = path.parse(vectorSource).root.toLowerCase();
  const targetDrive = path.parse(cross).root.toLowerCase();
  if (process.platform === "win32")
    assert.notEqual(sourceDrive, targetDrive, "跨盘测试需要另一磁盘上的临时目录");
  log("bge-m3：跨盘迁移并释放已加载的文件");
  await modelStorage.change({
    id: "cross-volume",
    kind,
    directory: vectorSource,
    target: cross,
    mode: "move",
  });
  const health = await localInference.embeddingHealth({ modelName: "bge-m3", devicePolicy: "cpu" });
  assert.equal(health.success, true);
  assert.equal(health.health.model_path, path.join(cross, vectorFile));
  const after = await embed();
  assertVector(after);
  const similarities = before.embeddings.map((vector, i) =>
    similarity(vector, after.embeddings[i])
  );
  assert.ok(similarities.every(value => value > 0.9999));
  await assert.rejects(fs.stat(path.join(vectorSource, vectorFile)), { code: "ENOENT" });
  assert.equal(new ModelStorage(() => profile).directory(kind), cross);

  await fs.mkdir(vectorTarget);
  await modelStorage.change({
    id: "move-back",
    kind,
    directory: cross,
    target: vectorTarget,
    mode: "move",
  });
  realInferenceBatches++;
  const running = localInference.embedTexts(
    Array.from({ length: 8 }, (_, i) => texts[i % texts.length]),
    { modelName: "bge-m3", devicePolicy: "cpu" }
  );
  await assert.rejects(
    modelStorage.change({
      id: "busy-real",
      kind,
      directory: vectorTarget,
      target: cross,
      mode: "use",
    }),
    { code: "busy" }
  );
  assertVector(await running);

  log("bge-m3：并发真实推理与失败后恢复");
  const stress = await Promise.all(Array.from({ length: 8 }, () => embed()));
  for (const result of stress) assertVector(result);
  const empty = path.join(profile, "空目录");
  await fs.mkdir(empty);
  await modelStorage.change({
    id: "empty",
    kind,
    directory: vectorTarget,
    target: empty,
    mode: "use",
  });
  await assert.rejects(embed(), /模型不存在/);
  await modelStorage.change({
    id: "restore",
    kind,
    directory: empty,
    target: vectorTarget,
    mode: "use",
  });
  assertVector(await embed());
  await localInference.unload();

  log("Whisper：真实录音迁移前转录");
  const transcription = new LocalTranscriptionService();
  const settings = {
    engine: "whisper" as const,
    modelSize: "base" as const,
    language: "zh",
    outputLocale: "zh-CN",
    device: "cpu" as const,
  };
  const whisperBefore = await transcription.transcribe(audio, settings);
  assert.ok(whisperBefore.text.trim().length > 0, "真实录音未获得转录文本");
  log("Qwen：真实录音迁移前转录");
  const qwenSettings = {
    engine: "qwen" as const,
    qwenModel: "1.7B" as const,
    qwenDevice: "gpu" as const,
    language: "zh",
    output: "text" as const,
  };
  const qwenBefore = await transcription.transcribe(audio, qwenSettings);
  assert.ok(qwenBefore.text.trim().length > 0);
  const speechTarget = path.join(profile, "语音 模型目标");
  await fs.mkdir(speechTarget);
  log("Whisper / Qwen：迁移全部真实语音模型");
  await modelStorage.change({
    id: "speech",
    kind: "transcription",
    directory: speechSource,
    target: speechTarget,
    mode: "move",
  });
  const whisperAfter = await transcription.transcribe(audio, settings);
  assert.equal(whisperAfter.text, whisperBefore.text);
  const qwenAfter = await transcription.transcribe(audio, qwenSettings);
  assert.equal(qwenAfter.text, qwenBefore.text);
  const subtitles = await transcription.transcribe(audio, { ...qwenSettings, output: "subtitles" });
  assert.ok(subtitles.segments.length > 0, "迁移后的对齐模型未产出时间轴");
  assert.ok(
    subtitles.segments.every(segment => segment.start >= 0 && segment.end >= segment.start)
  );
  const restart = new ModelStorage(() => profile);
  assert.ok((await restart.snapshot("transcription")).models.includes("qwen3-forcedaligner-0.6b"));
  await assert.rejects(fs.stat(path.join(speechSource, "faster-whisper-base", "model.bin")), {
    code: "ENOENT",
  });

  log("检查用户原始模型内容保持不变");
  for (const record of records) assert.equal(await hash(record.filename), record.sha256);
  const report = {
    success: true,
    similarities,
    realInferenceBatches,
    concurrentBatches: stress.length,
    crossVolume: sourceDrive !== targetDrive,
    whisper: whisperAfter.text,
    qwen: qwenAfter.text,
    alignedSegments: subtitles.segments.length,
    originals: records,
    directoryAfterRestart: {
      embedding: restart.directory("embedding"),
      transcription: restart.directory("transcription"),
    },
  };
  await fs.writeFile(reportFile, JSON.stringify(report, null, 2));
  log({ success: true, similarities, alignedSegments: subtitles.segments.length });
}
