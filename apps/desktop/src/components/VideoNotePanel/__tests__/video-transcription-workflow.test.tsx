import { act, Activity, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmDialog, toast } from "@tau/ui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import useSettingStore from "@/stores/useSettingStore";
import type { VideoNote } from "@/types";
import { updateDatabaseConnection } from "@/services/command-context";
import type { LocalTranscriptionSelection } from "../../../../shared/local-transcription";
import type { TranscriptionResponse } from "@/commands/transcription";
import type { PiChatResult } from "@/services/piLLM";
import { useMediaNoteTranscription } from "@/components/MediaNote/useMediaNoteTranscription";
import { useVideoNoteTranscription } from "../useVideoNoteTranscription";
import { runSpeakerTask, speakerTaskKey } from "@/components/MediaNote/speakerTasks";
import * as notificationTransport from "@/services/notifications/notify";
import * as notificationTargets from "@/services/notifications/aiTaskTargets";
import { TranscriptionFailureDialog } from "@/features/notifications/TranscriptionFailureDialog";
import { useTranscriptionFailureStore } from "@/app/transcriptionFailureStore";
import type { TranscriptionProcessDiagnostics } from "../../../../shared/transcription-diagnostics";

const wire = vi.hoisted(() => ({
  models: vi.fn(),
  extract: vi.fn(),
  segment: vi.fn(),
  transcribe: vi.fn(),
  segmented: vi.fn(),
  cacheStatus: vi.fn(),
  download: vi.fn(),
  ensureOnline: vi.fn(),
  extractRemoteAudio: vi.fn(),
  releaseMedia: vi.fn(async () => undefined),
  save: vi.fn(),
  getRecord: vi.fn(),
  releaseAudio: vi.fn(async () => undefined),
  edit: vi.fn(),
  stream: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@/commands/model-downloader", () => ({ getModels: wire.models }));
vi.mock("@/commands/transcription", () => ({
  transcribeAudio: wire.transcribe,
  extractAudioFromVideo: wire.extract,
  shouldSegmentAudio: wire.segment,
  transcribeAudioSegmented: wire.segmented,
  releaseExtractedAudio: wire.releaseAudio,
}));
vi.mock("@/commands", () => ({
  updateVideoNoteTranscript: wire.save,
  getVideoNoteById: wire.getRecord,
  editVideoNoteTranscriptSegment: wire.edit,
}));
vi.mock("@/commands/remote-video-cache", () => ({
  getRemoteVideoCacheStatus: wire.cacheStatus,
  downloadRemoteVideoWithProgress: wire.download,
}));
vi.mock("@/commands/online-video-cache", () => ({
  ensureOnlineVideoMedia: wire.ensureOnline,
  extractRemoteVideoAudio: wire.extractRemoteAudio,
  releaseOnlineVideoMedia: wire.releaseMedia,
}));
vi.mock("@/hooks/useVideoProviders", () => ({ useVideoProviders: () => ({ providers: [] }) }));
vi.mock("@/services/piLLM", () => ({ piStreamText: wire.stream }));

const selection: LocalTranscriptionSelection = {
  engine: "whisper",
  currentModel: "faster-whisper-base",
  qwenModel: "1.7B",
  qwenDevice: "cpu",
  output: "subtitles",
  optimize: false,
  keepWords: true,
};
const result: TranscriptionResponse = {
  success: true,
  errorCode: "internal",
  data: {
    text: "source transcript",
    language: "en",
    duration: 2,
    processingTime: 1,
    segments: [{ text: "source transcript", start: 0, end: 2000 }],
    wordSegments: [{ text: "source transcript", start: 0, end: 2000 }],
  },
};
let connectionSequence = 0;
let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
let workflow: ReturnType<typeof useVideoNoteTranscription>;
const saved = vi.fn();
const subtitleImported = vi.fn();
const confirmed = vi.fn();
const note: VideoNote = {
  id: 7,
  createTime: 1,
  updateTime: 1,
  metaInfo: { type: "remote", url: "https://raw.example/video.mp4", title: "来源原名" },
};

function View({ current = note }: { current?: VideoNote }) {
  const [videoNote, setVideoNote] = useState(current);
  useEffect(() => setVideoNote(current), [current]);
  workflow = useVideoNoteTranscription({
    videoNote,
    onTranscriptSaved: patch => {
      saved(patch);
      setVideoNote(previous => ({ ...previous, ...patch }));
    },
    onSubtitleImported: subtitleImported,
  });
  const request = workflow.llmConfirm;
  return (
    <>
      <span>{workflow.progress}</span>
      <ConfirmDialog
        open={request !== null}
        title={request?.title ?? ""}
        description={request?.description ?? ""}
        confirmText="go-config"
        onConfirm={() => {
          confirmed(request);
          workflow.dismissLlmConfirm();
        }}
        onOpenChange={open => !open && workflow.dismissLlmConfirm()}
      />
    </>
  );
}
const render = async (
  props: { current?: VideoNote } = {},
  mode: "visible" | "hidden" = "visible"
) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Activity mode={mode}>
          <View {...props} />
        </Activity>
        <TranscriptionFailureDialog />
      </QueryClientProvider>
    )
  );
};

beforeEach(() => {
  useTranscriptionFailureStore.getState().close();
  vi.useFakeTimers();
  vi.clearAllMocks();
  wire.models.mockResolvedValue({
    success: true,
    data: [{ name: "faster-whisper-base", downloaded: true }],
  });
  wire.cacheStatus.mockResolvedValue({ cached: false });
  wire.download.mockResolvedValue({
    localPath: "/raw/video.mp4",
    fileSize: 12,
    cached: false,
    requestId: 11,
  });
  wire.extract.mockResolvedValue({ success: true, audioPath: "/raw/audio.wav" });
  wire.segment.mockResolvedValue({ success: true, shouldSegment: false });
  wire.transcribe.mockResolvedValue(result);
  wire.segmented.mockResolvedValue(result);
  wire.getRecord.mockResolvedValue(note);
  wire.save.mockImplementation(
    async (id, transcript, transcriptSegments, transcriptWordSegments) => ({
      ...note,
      id,
      transcript,
      transcriptSegments,
      transcriptWordSegments,
    })
  );
  updateDatabaseConnection({
    databaseName: useSettingStore.getState().setting.database.active,
    connectionId: `subtitle-test-${++connectionSequence}`,
  });
  useSettingStore.setState(state => ({
    setting: {
      ...state.setting,
      transcription: { ...state.setting.transcription, translateToInterfaceLanguage: true },
      llmProviders: [],
      llmUsageSettings: { ...state.setting.llmUsageSettings, transcriptionOptimization: null },
      misc: {
        ...state.setting.misc,
        transcription: { ...state.setting.misc.transcription, enableLongVideoSegmentation: true },
      },
    },
  }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  desktopLocaleSource.setLocale("zh-CN");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("转录完成通知可回到原笔记查看结果", async () => {
  const notify = vi.spyOn(notificationTransport, "appNotify").mockReturnValue("transcription");
  const open = vi.spyOn(notificationTargets, "openMediaNoteTarget").mockResolvedValue();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  await render();
  await act(async () => workflow.transcribe(selection));
  const notification = notify.mock.calls.find(([options]) => options.tone === "ok")?.[0];
  const view = notification?.actions?.find(action => action.reveal);
  if (!view?.onClick) throw new Error("转录结果缺少查看入口");
  await view.onClick();
  expect(open).toHaveBeenCalledWith(
    "video",
    note.id,
    useSettingStore.getState().setting.database.active
  );
});

it("转录失败通知在离开原笔记后仍可查看并复制本次诊断", async () => {
  const notify = vi.spyOn(notificationTransport, "appNotify").mockReturnValue("transcription");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const diagnostics: TranscriptionProcessDiagnostics = {
    id: "failure-from-child",
    timestamp: "2026-12-06T12:52:18.467Z",
    engine: "whisper",
    stage: "recognize",
    model: "base",
    device: "cuda",
    program: "faster-whisper-xxl.exe",
    platform: "win32",
    arch: "x64",
    exitCode: 1,
    signal: null,
    elapsedMs: 400,
    summary: ["RuntimeError: CUDA out of memory"],
  };
  wire.transcribe.mockResolvedValueOnce({ success: false, error: "process failed", diagnostics });
  await render();
  await act(async () => workflow.transcribe(selection));
  const notification = notify.mock.calls.find(([options]) => options.tone === "danger")?.[0];
  const details = notification?.actions?.find(action => action.reveal);
  if (!details?.onClick) throw new Error("转录失败缺少详情入口");
  await render({ current: { ...note, id: 9 } });
  await act(async () => details.onClick?.());
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  expect(dialog?.textContent).toContain(diagnostics.summary[0]);
  expect(dialog?.textContent).toContain(diagnostics.program);
  const copy = [...(dialog?.querySelectorAll("button") ?? [])].find(button =>
    button.textContent?.includes("复制诊断")
  );
  if (!copy) throw new Error("诊断信息缺少复制入口");
  await act(async () => copy.click());
  expect(JSON.parse(writeText.mock.calls[0][0].split("\n\n")[1])).toEqual(diagnostics);
});

it("下载与分段识别中换语保持同一任务和原语言参数，原服务进度不被猜译", async () => {
  let finishDownload!: (value: object) => void;
  let progress!: (value: { progress: number; message: string }) => void;
  wire.download.mockImplementation((_payload, report) => {
    progress = report;
    return new Promise(resolve => {
      finishDownload = resolve;
    });
  });
  let finishTranscription!: (value: TranscriptionResponse) => void;
  let reportTranscription!: (value: { message: string }) => void;
  wire.segment.mockResolvedValue({ success: true, shouldSegment: true, duration: 1200 });
  wire.segmented.mockImplementation((_audio, _options, run) => {
    reportTranscription = run.onProgress;
    return new Promise(resolve => {
      finishTranscription = resolve;
    });
  });
  await render();
  let pending!: Promise<void>;
  await act(async () => {
    pending = workflow.transcribe(selection);
  });
  const initial = workflow.progress;
  for (const locale of ["en-US", "zh-TW"] as const) {
    await act(async () => desktopLocaleSource.setLocale(locale));
    expect(workflow.progress).not.toBe(initial);
    expect(workflow.isTranscribing).toBe(true);
    expect(wire.models).toHaveBeenCalledTimes(1);
    expect(wire.download).toHaveBeenCalledTimes(1);
    expect(wire.extract).not.toHaveBeenCalled();
    expect(wire.save).not.toHaveBeenCalled();
  }
  const known = {
    progress: 31,
    message: "服务原进度：31%",
    code: "video.remote.downloading",
    params: { percent: 31 },
  };
  await act(async () => progress(known));
  expect(workflow.progress).not.toBe(known.message);
  const translated = workflow.progress;
  await act(async () => desktopLocaleSource.setLocale("en-US"));
  expect(workflow.progress).not.toBe(translated);
  expect(wire.download).toHaveBeenCalledTimes(1);
  await act(async () => progress({ progress: 31, message: "服务原进度：31%" }));
  await act(async () => desktopLocaleSource.setLocale("en-US"));
  expect(workflow.progress).toBe("服务原进度：31%");
  await act(async () => finishDownload({ localPath: "/raw/video.mp4" }));
  expect(wire.extract).toHaveBeenCalledWith("/raw/video.mp4");
  const options = wire.segmented.mock.calls[0][1];
  expect(options).toMatchObject({ language: "auto", engine: "whisper", wordTimestamps: true });
  await act(async () => reportTranscription({ message: "识别提供方原进度" }));
  await act(async () => desktopLocaleSource.setLocale("zh-TW"));
  expect(workflow.progress).toBe("识别提供方原进度");
  expect(wire.segmented).toHaveBeenCalledTimes(1);
  expect(wire.segmented.mock.calls[0][1]).toBe(options);
  await act(async () => {
    finishTranscription(result);
    await pending;
  });
  expect(wire.download).toHaveBeenCalledWith(
    { url: note.metaInfo.type === "remote" ? note.metaInfo.url : "" },
    expect.any(Function)
  );
  expect(wire.save).toHaveBeenCalledWith(
    note.id,
    result.data?.text,
    result.data?.segments,
    result.data?.wordSegments
  );
  expect(saved).toHaveBeenCalledTimes(1);
});

it("配置确认跨语言保持同一对象与确认目标，不重新校验或启动任务", async () => {
  await render();
  await act(async () => {
    void workflow.transcribe({ ...selection, optimize: true });
  });
  const request = workflow.llmConfirm;
  if (!request) throw new Error("missing config confirmation");
  const title = request.title;
  const button = [...document.querySelectorAll("button")].find(
    item => item.textContent === "go-config"
  );
  for (const locale of ["en-US", "zh-TW"] as const) {
    await act(async () => desktopLocaleSource.setLocale(locale));
    expect(workflow.llmConfirm).toBe(request);
    expect(request.title).not.toBe(title);
    expect(
      [...document.querySelectorAll("button")].find(item => item.textContent === "go-config")
    ).toBe(button);
    expect(wire.models).not.toHaveBeenCalled();
    expect(wire.download).not.toHaveBeenCalled();
    expect(wire.stream).not.toHaveBeenCalled();
    expect(confirmed).not.toHaveBeenCalled();
  }
  await act(async () => button?.click());
  expect(confirmed).toHaveBeenCalledWith(request);
  expect(workflow.llmConfirm).toBeNull();
});

it("缺少本地模型时换语保留原识别语言与选项草稿，不重新加载目录", async () => {
  wire.models.mockResolvedValue({
    success: true,
    data: [{ name: "faster-whisper-base", downloaded: false }],
  });
  await render();
  await act(async () => workflow.transcribe(selection));
  const request = workflow.optionsRequest;
  for (const locale of ["en-US", "zh-TW"] as const) {
    await act(async () => desktopLocaleSource.setLocale(locale));
    expect(workflow.optionsRequest).toBe(request);
    expect(request).toEqual({ initialSelection: selection });
    expect(wire.models).toHaveBeenCalledTimes(1);
    expect(wire.download).not.toHaveBeenCalled();
    expect(wire.extract).not.toHaveBeenCalled();
  }
});

function configureOptimization(translateToInterfaceLanguage = true) {
  const provider = {
    id: "raw-provider",
    name: "服务商原名",
    baseUrl: "https://raw.example",
    api: "openai-completions" as const,
    models: [{ id: "raw-model", name: "模型原名", reasoning: false, input: ["text"] }],
  };
  useSettingStore.setState(state => ({
    setting: {
      ...state.setting,
      llmProviders: [provider] as never,
      transcription: { ...state.setting.transcription, translateToInterfaceLanguage },
      llmUsageSettings: {
        ...state.setting.llmUsageSettings,
        transcriptionOptimization: { providerId: provider.id, modelId: provider.models[0].id },
      },
    },
  }));
}

it.each([
  ["zh-CN", true],
  ["zh-TW", true],
  ["en-US", true],
  ["zh-CN", false],
])(
  "AI断句在界面 %s、翻译开关 %s 下固定输出要求，换语不重开流且离页仍保存一次",
  async (outputLocale, translateToInterfaceLanguage) => {
    configureOptimization(translateToInterfaceLanguage);
    let complete!: (value: PiChatResult) => void;
    wire.stream.mockReturnValue({
      result: new Promise<PiChatResult>(resolve => {
        complete = resolve;
      }),
      cancel: wire.cancel,
    });
    let finishSave!: () => void;
    wire.save.mockImplementation(
      () =>
        new Promise<VideoNote>(resolve => {
          finishSave = () => resolve(note);
        })
    );
    desktopLocaleSource.setLocale(outputLocale);
    await render();
    await act(async () => {
      void workflow.transcribe({ ...selection, optimize: true });
    });
    const prompt = wire.stream.mock.calls[0][0];
    const instruction = translateToInterfaceLanguage
      ? `（${outputLocale}）`
      : "保留原文语言和书写形式";
    expect(prompt.messages[0].content[0].text).toContain(instruction);
    expect(prompt.messages[1].content[0].text).toContain(instruction);
    expect(prompt.messages[1].content[0].text).toContain("source transcript");
    expect(wire.transcribe.mock.calls[0][1].language).toBe("auto");
    for (const locale of ["en-US", "zh-TW"] as const) {
      await act(async () => {
        desktopLocaleSource.setLocale(locale);
        useSettingStore.setState(state => ({
          setting: {
            ...state.setting,
            transcription: {
              ...state.setting.transcription,
              translateToInterfaceLanguage: !translateToInterfaceLanguage,
            },
          },
        }));
      });
      expect(workflow.isOptimizing).toBe(true);
      expect(wire.stream).toHaveBeenCalledTimes(1);
      expect(wire.stream.mock.calls[0][0]).toBe(prompt);
      expect(wire.cancel).not.toHaveBeenCalled();
      expect(wire.save).not.toHaveBeenCalled();
    }
    await render({}, "hidden");
    await act(async () =>
      complete({
        ok: true,
        aborted: false,
        text: "00:00.000:原始优化句\n",
        reasoning: "",
        message: null,
      })
    );
    const saveArguments = wire.save.mock.calls[0];
    expect(saveArguments).toEqual([
      note.id,
      "原始优化句",
      [{ text: "原始优化句", start: 0, end: 2000 }],
      result.data?.wordSegments,
    ]);
    for (const locale of ["en-US", "zh-TW"] as const) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(wire.save).toHaveBeenCalledTimes(1);
      expect(wire.stream).toHaveBeenCalledTimes(1);
      expect(saved).not.toHaveBeenCalled();
    }
    await act(async () => finishSave());
    expect(saved).not.toHaveBeenCalled();
    await render();
    expect(saved).toHaveBeenCalledTimes(1);
  }
);

function makeSubtitleFile(content: string, name: string) {
  const bytes = new TextEncoder().encode(content);
  return {
    name,
    size: bytes.byteLength,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
}

const sampleSrt = [
  "1",
  "00:00:01,000 --> 00:00:03,500",
  "导入第一句",
  "",
  "2",
  "00:00:04,000 --> 00:00:06,200",
  "导入第二句",
].join("\n");

it("字幕导入作废同一条目的后台说话人任务", async () => {
  await render();
  let signal!: AbortSignal;
  let finish!: () => void;
  const key = speakerTaskKey(
    "video",
    useSettingStore.getState().setting.database.active,
    `subtitle-test-${connectionSequence}`,
    note.id
  );
  const task = runSpeakerTask(key, "preparing", async current => {
    signal = current;
    await new Promise<void>(resolve => {
      finish = resolve;
    });
  });
  try {
    await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "new.srt")));
    expect(signal.aborted).toBe(true);
    expect(workflow.pendingSubtitleImport).toBeNull();
    expect(saved).toHaveBeenCalledWith(
      expect.objectContaining({ transcript: "导入第一句 导入第二句" })
    );
  } finally {
    finish();
    await task;
  }
});

it("空态导入有效字幕文件直接落库并自动通知挂载，支持撤销还原", async () => {
  await render();
  await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "lec01.srt")));

  expect(workflow.pendingSubtitleImport).toBeNull();
  expect(wire.save).toHaveBeenCalledWith(
    note.id,
    "导入第一句 导入第二句",
    [
      { start: 1000, end: 3500, text: "导入第一句" },
      { start: 4000, end: 6200, text: "导入第二句" },
    ],
    undefined
  );
  expect(saved).toHaveBeenCalledWith({
    transcript: "导入第一句 导入第二句",
    transcriptSegments: [
      { start: 1000, end: 3500, text: "导入第一句" },
      { start: 4000, end: 6200, text: "导入第二句" },
    ],
    transcriptWordSegments: undefined,
  });
  expect(subtitleImported).toHaveBeenCalledTimes(1);

  await act(async () => workflow.undoSubtitleImport());
  expect(wire.save).toHaveBeenLastCalledWith(note.id, "", [], undefined);
});

it("已有转录时导入字幕先进入替换确认，取消不改动，确认替换后可撤销恢复旧数据", async () => {
  const existingNote: VideoNote = {
    ...note,
    transcript: "旧转录",
    transcriptSegments: [{ start: 0, end: 1500, text: "旧转录" }],
    transcriptWordSegments: [{ start: 0, end: 1500, text: "旧转录" }],
  };
  await render({ current: existingNote });

  await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "new.srt")));
  expect(workflow.pendingSubtitleImport?.mode).toBe("replace");
  expect(workflow.pendingSubtitleImport?.existingCount).toBe(1);
  expect(wire.save).not.toHaveBeenCalled();

  await act(async () => workflow.cancelSubtitleImport());
  expect(workflow.pendingSubtitleImport).toBeNull();
  expect(wire.save).not.toHaveBeenCalled();

  await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "new.srt")));
  await act(async () => workflow.confirmSubtitleImport());
  expect(workflow.pendingSubtitleImport).toBeNull();
  expect(wire.save).toHaveBeenCalledWith(
    existingNote.id,
    "导入第一句 导入第二句",
    [
      { start: 1000, end: 3500, text: "导入第一句" },
      { start: 4000, end: 6200, text: "导入第二句" },
    ],
    undefined
  );
  expect(subtitleImported).toHaveBeenCalledTimes(1);

  await act(async () => workflow.undoSubtitleImport());
  expect(wire.save).toHaveBeenLastCalledWith(
    existingNote.id,
    "旧转录",
    existingNote.transcriptSegments,
    existingNote.transcriptWordSegments
  );
});

it("转录进行中导入字幕先确认再中止 ASR，旧转录晚返回不会覆盖已导入字幕", async () => {
  let finishTranscription!: (value: TranscriptionResponse) => void;
  let capturedSignal: AbortSignal | undefined;
  wire.transcribe.mockImplementation((_audio, _options, run) => {
    capturedSignal = run.signal;
    return new Promise(resolve => {
      finishTranscription = resolve;
    });
  });

  await render();
  let running!: Promise<void>;
  await act(async () => {
    running = workflow.transcribe(selection);
  });
  expect(workflow.isTranscribing).toBe(true);
  expect(capturedSignal?.aborted).toBe(false);

  // 损坏文件不打断进行中的转录
  await act(async () => workflow.importSubtitleFile(makeSubtitleFile("无效文本", "broken.srt")));
  expect(workflow.pendingSubtitleImport).toBeNull();
  expect(workflow.isTranscribing).toBe(true);
  expect(capturedSignal?.aborted).toBe(false);

  // 有效字幕进入中断确认
  await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "fast.srt")));
  expect(workflow.pendingSubtitleImport?.mode).toBe("interrupt");
  expect(capturedSignal?.aborted).toBe(false);

  await act(async () => workflow.confirmSubtitleImport());
  expect(capturedSignal?.aborted).toBe(true);
  expect(workflow.isTranscribing).toBe(false);
  expect(wire.save).toHaveBeenCalledTimes(1);
  expect(subtitleImported).toHaveBeenCalledTimes(1);

  // 旧 ASR 晚返回也不得覆盖已导入字幕
  await act(async () => {
    finishTranscription(result);
    await running;
  });
  expect(wire.save).toHaveBeenCalledTimes(1);
  expect(saved).toHaveBeenCalledTimes(1);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

const slowSubtitle = (content = sampleSrt, name = "slow.srt") => {
  const read = deferred<ArrayBuffer>();
  const bytes = new TextEncoder().encode(content);
  const file = makeSubtitleFile(content, name);
  file.arrayBuffer = () => read.promise;
  return { file, finish: () => read.resolve(bytes.buffer) };
};

it("文件读取期间开始转录时仍须确认，取消不终止 ASR", async () => {
  const asr = deferred<TranscriptionResponse>();
  let signal: AbortSignal | undefined;
  wire.transcribe.mockImplementation((_audio, _options, run) => {
    signal = run.signal;
    return asr.promise;
  });
  const read = slowSubtitle();
  await render();
  let reading!: Promise<void>;
  let running!: Promise<void>;
  await act(async () => {
    reading = workflow.importSubtitleFile(read.file);
  });
  await act(async () => {
    running = workflow.transcribe(selection);
  });
  await act(async () => {
    read.finish();
    await reading;
  });
  expect(workflow.pendingSubtitleImport?.mode).toBe("interrupt");
  expect(signal?.aborted).toBe(false);
  expect(wire.save).not.toHaveBeenCalled();
  await act(async () => workflow.cancelSubtitleImport());
  expect(workflow.isTranscribing).toBe(true);
  await act(async () => {
    asr.resolve(result);
    await running;
  });
});

it("文件读取期间出现已有字幕时按最新内容要求替换确认", async () => {
  const read = slowSubtitle();
  await render();
  let reading!: Promise<void>;
  await act(async () => {
    reading = workflow.importSubtitleFile(read.file);
  });
  await render({
    current: {
      ...note,
      transcript: "平台字幕",
      transcriptSegments: [{ start: 0, end: 1000, text: "平台字幕" }],
    },
  });
  await act(async () => {
    read.finish();
    await reading;
  });
  expect(workflow.pendingSubtitleImport?.mode).toBe("replace");
  expect(workflow.pendingSubtitleImport?.existingCount).toBe(1);
  expect(wire.save).not.toHaveBeenCalled();
});

it("较早的文件读取晚返回时不覆盖较新的导入", async () => {
  const read = slowSubtitle(sampleSrt, "older.srt");
  await render();
  let reading!: Promise<void>;
  await act(async () => {
    reading = workflow.importSubtitleFile(read.file);
  });
  await act(async () =>
    workflow.importSubtitleFile(
      makeSubtitleFile(sampleSrt.replaceAll("导入", "新字幕"), "newer.srt")
    )
  );
  const writes = wire.save.mock.calls.length;
  await act(async () => {
    read.finish();
    await reading;
  });
  expect(workflow.pendingSubtitleImport).toBeNull();
  expect(wire.save).toHaveBeenCalledTimes(writes);
  expect(wire.save.mock.calls.at(-1)?.[1]).toContain("新字幕");
});

it("写库返回空结果时保留原转录并允许重试", async () => {
  const failure = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const existing = {
      ...note,
      transcript: "旧转录",
      transcriptSegments: [{ start: 0, end: 1000, text: "旧转录" }],
    };
    await render({ current: existing });
    wire.save.mockResolvedValueOnce(null);
    await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "new.srt")));
    await act(async () => workflow.confirmSubtitleImport());
    expect(saved).not.toHaveBeenCalled();
    expect(subtitleImported).not.toHaveBeenCalled();
    expect(workflow.pendingSubtitleImport?.fileName).toBe("new.srt");
    expect(workflow.isSavingSubtitle).toBe(false);
    await act(async () => workflow.confirmSubtitleImport());
    expect(workflow.pendingSubtitleImport).toBeNull();
    expect(subtitleImported).toHaveBeenCalledTimes(1);
  } finally {
    failure.mockRestore();
  }
});

it("连续导入使旧 Toast 撤销失效，最新导入撤销后仍可再次导入", async () => {
  const success = vi.spyOn(toast, "success");
  try {
    await render();
    await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "first.srt")));
    const firstAction = success.mock.calls.at(-1)?.[1]?.action;
    if (!firstAction || typeof firstAction === "function") throw new Error("missing undo action");
    await act(async () =>
      workflow.importSubtitleFile(
        makeSubtitleFile(sampleSrt.replaceAll("导入", "第二份"), "second.srt")
      )
    );
    await act(async () => workflow.confirmSubtitleImport());
    const writes = wire.save.mock.calls.length;
    await act(async () => firstAction.onClick());
    expect(wire.save).toHaveBeenCalledTimes(writes);
    await act(async () => workflow.undoSubtitleImport());
    expect(wire.save.mock.calls.at(-1)?.[1]).toBe("导入第一句 导入第二句");
    await act(async () => workflow.undoSubtitleImport());
    expect(wire.save).toHaveBeenCalledTimes(writes + 1);
    await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "third.srt")));
    expect(workflow.pendingSubtitleImport?.mode).toBe("replace");
  } finally {
    success.mockRestore();
  }
});

it("字幕编辑后旧撤销不能回滚用户的新内容", async () => {
  await render();
  await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "first.srt")));
  await render({
    current: {
      ...note,
      transcript: "用户修改",
      transcriptSegments: [{ start: 0, end: 1000, text: "用户修改" }],
    },
  });
  const writes = wire.save.mock.calls.length;
  await act(async () => workflow.undoSubtitleImport());
  expect(wire.save).toHaveBeenCalledTimes(writes);
});

it("确认提交期间重复确认、取消与转录入口不会打断保存", async () => {
  const write = deferred<VideoNote>();
  await render({ current: { ...note, transcript: "旧转录" } });
  await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "one.srt")));
  wire.save.mockReturnValueOnce(write.promise);
  let committing!: Promise<void>;
  await act(async () => {
    committing = workflow.confirmSubtitleImport();
    void workflow.transcribe(selection);
  });
  expect(wire.models).not.toHaveBeenCalled();
  expect(workflow.isSavingSubtitle).toBe(true);
  await act(async () => {
    void workflow.confirmSubtitleImport();
    workflow.cancelSubtitleImport();
  });
  expect(wire.save).toHaveBeenCalledTimes(1);
  expect(workflow.pendingSubtitleImport?.fileName).toBe("one.srt");
  await act(async () => {
    write.resolve(note);
    await committing;
  });
  expect(workflow.isSavingSubtitle).toBe(false);
  expect(workflow.pendingSubtitleImport).toBeNull();
});

it("旧视频保存完成不清理新视频的确认或触发挂载", async () => {
  const write = deferred<VideoNote>();
  wire.save.mockReturnValueOnce(write.promise);
  await render();
  let committing!: Promise<void>;
  await act(async () => {
    committing = workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "a.srt"));
  });
  await render({ current: { ...note, id: 8, transcript: "B old" } });
  await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "b.srt")));
  await act(async () => {
    write.resolve(note);
    await committing;
  });
  expect(workflow.pendingSubtitleImport?.fileName).toBe("b.srt");
  expect(saved).not.toHaveBeenCalled();
  expect(subtitleImported).not.toHaveBeenCalled();
});

it.each(["视频", "数据库", "连接"])("读取期间切换%s后丢弃旧文件", async kind => {
  const read = slowSubtitle();
  await render({ current: { ...note, transcript: "原字幕" } });
  let reading!: Promise<void>;
  await act(async () => {
    reading = workflow.importSubtitleFile(read.file);
  });
  const databaseName = useSettingStore.getState().setting.database.active;
  try {
    if (kind === "视频") await render({ current: { ...note, id: 8, transcript: "另一视频" } });
    else if (kind === "连接")
      await act(async () => updateDatabaseConnection({ databaseName, connectionId: "replaced" }));
    else
      await act(async () =>
        useSettingStore.setState(state => ({
          setting: {
            ...state.setting,
            database: { ...state.setting.database, active: "other-subtitle-test" },
          },
        }))
      );
    await act(async () => {
      read.finish();
      await reading;
    });
    expect(workflow.pendingSubtitleImport).toBeNull();
    expect(wire.save).not.toHaveBeenCalled();
  } finally {
    await act(async () =>
      useSettingStore.setState(state => ({
        setting: {
          ...state.setting,
          database: { ...state.setting.database, active: databaseName },
        },
      }))
    );
  }
});

it("中止下载阶段转录后旧下载进度不再更新状态", async () => {
  const download = deferred<{ localPath: string }>();
  let report!: (value: { progress: number; message: string }) => void;
  wire.download.mockImplementationOnce((_payload, onProgress) => {
    report = onProgress;
    return download.promise;
  });
  await render();
  let running!: Promise<void>;
  await act(async () => {
    running = workflow.transcribe(selection);
  });
  await act(async () => workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "fast.srt")));
  await act(async () => workflow.confirmSubtitleImport());
  expect(workflow.progress).toBe("");
  await act(async () => report({ progress: 80, message: "old progress" }));
  expect(workflow.progress).toBe("");
  await act(async () => {
    download.resolve({ localPath: "/old/video.mp4" });
    await running;
  });
  expect(wire.extract).not.toHaveBeenCalled();
});

it("多文件拖入不写库或中断正在进行的转录", async () => {
  const asr = deferred<TranscriptionResponse>();
  let signal: AbortSignal | undefined;
  wire.transcribe.mockImplementation((_audio, _options, run) => {
    signal = run.signal;
    return asr.promise;
  });
  await render();
  let running!: Promise<void>;
  await act(async () => {
    running = workflow.transcribe(selection);
  });
  await act(async () =>
    workflow.importSubtitleFiles([
      makeSubtitleFile(sampleSrt, "a.srt"),
      makeSubtitleFile(sampleSrt, "b.srt"),
    ])
  );
  expect(signal?.aborted).toBe(false);
  expect(workflow.isTranscribing).toBe(true);
  expect(workflow.pendingSubtitleImport).toBeNull();
  expect(wire.save).not.toHaveBeenCalled();
  await act(async () => {
    asr.resolve(result);
    await running;
  });
});

it("字幕导入取消 AI 断句，旧模型结果不再保存或重新进入优化状态", async () => {
  configureOptimization();
  const completion = deferred<PiChatResult>();
  wire.stream.mockReturnValue({ result: completion.promise, cancel: wire.cancel });
  await render();
  await act(async () => {
    void workflow.transcribe({ ...selection, optimize: true });
  });
  expect(workflow.isOptimizing).toBe(true);
  await act(async () =>
    workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "replacement.srt"))
  );
  expect(workflow.pendingSubtitleImport?.mode).toBe("interrupt");
  await act(async () => workflow.confirmSubtitleImport());
  expect(workflow.isOptimizing).toBe(false);
  expect(workflow.isTranscribing).toBe(false);
  expect(workflow.canOptimize).toBe(false);
  expect(wire.cancel).toHaveBeenCalledTimes(1);
  await act(async () =>
    completion.resolve({
      ok: true,
      aborted: false,
      text: "00:00.000:旧优化句\n",
      reasoning: "",
      message: null,
    })
  );
  expect(wire.save).toHaveBeenCalledTimes(1);
  expect(workflow.progress).toBe("");
});

it("撤销字幕导入恢复词级时间戳与原识别语言", async () => {
  await render();
  await act(async () => workflow.transcribe(selection));
  expect(workflow.detectedLanguage).toBe("en");
  expect(workflow.canOptimize).toBe(true);
  await act(async () =>
    workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "replacement.srt"))
  );
  await act(async () => workflow.confirmSubtitleImport());
  expect(workflow.detectedLanguage).toBeNull();
  expect(workflow.canOptimize).toBe(false);
  await act(async () => workflow.undoSubtitleImport());
  expect(workflow.detectedLanguage).toBe("en");
  expect(workflow.canOptimize).toBe(true);
  expect(wire.save.mock.calls.at(-1)?.[3]).toEqual(result.data?.wordSegments);
});

// 白板抽屉换视频时复用组件；任务的文件来源和写入身份必须来自同一次启动。
it("等待模型目录时切换视频仍转录原视频且不覆盖新页面", async () => {
  let resolveModels!: (value: unknown) => void;
  wire.models.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        resolveModels = resolve;
      })
  );
  await render({ current: { ...note, metaInfo: { type: "local", filePath: "/original.mp4" } } });
  let task!: Promise<void>;
  await act(async () => {
    task = workflow.transcribe(selection);
  });
  await render({ current: { ...note, id: 8, metaInfo: { type: "local", filePath: "/next.mp4" } } });
  await act(async () => {
    resolveModels({ success: true, data: [{ name: "faster-whisper-base", downloaded: true }] });
    await task;
  });
  expect(wire.extract).toHaveBeenCalledWith("/original.mp4");
  expect(wire.save.mock.calls[0][0]).toBe(note.id);
  expect(saved).not.toHaveBeenCalled();
});

it("流式音频在后台优化和异步说话人处理结束前保留，结束后释放且不重复提取", async () => {
  configureOptimization();
  const completion = deferred<PiChatResult>();
  wire.stream.mockReturnValue({ result: completion.promise, cancel: wire.cancel });
  const media = {
    localPath: "/temp/tau-stream-audio-test.mp3",
    mediaKind: "audio",
    temporary: true,
    temporaryId: "audio-lease",
  };
  wire.extractRemoteAudio.mockResolvedValueOnce(media);
  const refined = deferred<NonNullable<VideoNote["transcriptSegments"]>>();
  const refine = vi.fn(() => refined.promise);
  function TemporaryView() {
    workflow = useVideoNoteTranscription({
      videoNote: { ...note, metaInfo: { type: "remote", url: "https://cdn.test/a.m3u8" } },
      onTranscriptSaved: saved,
      refineSegments: refine,
    });
    return null;
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <TemporaryView />
      </QueryClientProvider>
    )
  );
  await act(async () => {
    void workflow.transcribe({ ...selection, optimize: true });
  });
  expect(wire.extract).not.toHaveBeenCalled();
  expect(wire.transcribe).toHaveBeenCalledWith(
    media.localPath,
    expect.anything(),
    expect.anything()
  );
  expect(wire.releaseMedia).not.toHaveBeenCalled();
  await act(async () =>
    completion.resolve({
      ok: true,
      aborted: false,
      text: "00:00.000:优化句\n",
      reasoning: "",
      message: null,
    })
  );
  expect(refine).toHaveBeenCalledWith(
    media.localPath,
    expect.anything(),
    expect.anything(),
    expect.anything()
  );
  expect(wire.releaseMedia).not.toHaveBeenCalled();
  await act(async () =>
    refined.resolve([{ text: "优化句", start: 0, end: 2000, speakerId: "S1" }])
  );
  expect(saved).toHaveBeenCalledWith(
    expect.objectContaining({
      transcriptSegments: [{ text: "优化句", start: 0, end: 2000, speakerId: "S1" }],
    })
  );
  expect(wire.releaseMedia).toHaveBeenCalledExactlyOnceWith(media);
});

it("流式 ASR 失败也释放临时音频且不写入转录", async () => {
  const media = {
    localPath: "/temp/audio.mp3",
    mediaKind: "audio",
    temporary: true,
    temporaryId: "failed-lease",
  };
  wire.extractRemoteAudio.mockResolvedValueOnce(media);
  wire.transcribe.mockResolvedValueOnce({ success: false, error: "ASR failed" });
  await render({
    current: { ...note, metaInfo: { type: "remote", url: "https://cdn.test/a.m3u8" } },
  });
  await act(async () => workflow.transcribe(selection));
  expect(wire.releaseMedia).toHaveBeenCalledExactlyOnceWith(media);
  expect(wire.save).not.toHaveBeenCalled();
});

function AudioView() {
  const [record, setRecord] = useState(note);
  workflow = useMediaNoteTranscription({
    media: "audio",
    record,
    getRecord: wire.getRecord,
    getLocalPath: async () => ({
      localPath: "/raw/audio.wav",
      mediaKind: "audio",
      release: async () => undefined,
    }),
    saveTranscript: wire.save,
    onTranscriptSaved: patch => {
      saved(patch);
      setRecord(previous => ({ ...previous, ...patch }));
    },
  });
  return null;
}
const closeView = () =>
  act(async () => root.render(<QueryClientProvider client={client}>{null}</QueryClientProvider>));
const renderAudio = () =>
  act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <AudioView />
      </QueryClientProvider>
    )
  );

// 用户返回后再进入时曾丢失忙态，重复启动的旧任务还会覆盖新转录。
it.each(["audio", "video"])("%s 识别中返回再进入接回进度，同一条目不会重复转录", async media => {
  const completion = deferred<TranscriptionResponse>();
  wire.transcribe.mockReturnValueOnce(completion.promise);
  const show = media === "audio" ? renderAudio : render;
  await show();
  let pending!: Promise<void>;
  await act(async () => {
    pending = workflow.transcribe(selection);
  });
  const run = wire.transcribe.mock.calls[0][2];
  await act(async () => run.onProgress({ message: "识别服务进度 45%", fraction: 0.45 }));
  const progress = workflow.progress;
  try {
    await closeView();
    expect(run.signal.aborted).toBe(false);
    await show();
    expect(workflow.isTranscribing).toBe(true);
    expect(workflow.progress).toBe(progress);
    await act(async () => workflow.transcribe(selection));
    expect(wire.transcribe).toHaveBeenCalledTimes(1);
    await act(async () => {
      completion.resolve(result);
      await pending;
    });
    expect(wire.save).toHaveBeenCalledTimes(1);
    expect(saved).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ transcript: result.data?.text })
    );
    expect(workflow.isTranscribing).toBe(false);
  } finally {
    await act(async () => {
      completion.resolve(result);
      await pending;
    });
  }
});

it("AI断句中重开笔记接回流式结果并可从新页面取消", async () => {
  configureOptimization();
  const completion = deferred<PiChatResult>();
  wire.stream.mockReturnValueOnce({ result: completion.promise, cancel: wire.cancel });
  await render();
  let pending!: Promise<void>;
  await act(async () => {
    pending = workflow.transcribe({ ...selection, optimize: true });
  });
  await act(async () =>
    wire.stream.mock.calls[0][1]({ text: "00:00.000:第一句\n00:01.000:第二句\n" })
  );
  const segments = workflow.streamingSegments;
  try {
    await closeView();
    await render();
    expect(workflow.isTranscribing).toBe(true);
    expect(workflow.isOptimizing).toBe(true);
    expect(workflow.streamingSegments).toEqual(segments);
    expect(segments.map(segment => segment.text)).toEqual(["第一句", "第二句"]);
    await act(async () => workflow.cancelOptimization());
    expect(wire.cancel).toHaveBeenCalledTimes(1);
    expect(workflow.isTranscribing).toBe(false);
    await act(async () => {
      completion.resolve({
        ok: true,
        aborted: false,
        text: "00:00.000:已取消结果\n",
        reasoning: "",
        message: null,
      });
      await pending;
    });
    expect(wire.save).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      completion.resolve({ ok: false, aborted: true, text: "", reasoning: "", message: null });
      await pending;
    });
  }
});

it("重开笔记后导入字幕会取消原识别，迟到结果不能覆盖新字幕", async () => {
  const completion = deferred<TranscriptionResponse>();
  wire.transcribe.mockReturnValueOnce(completion.promise);
  await render();
  let pending!: Promise<void>;
  await act(async () => {
    pending = workflow.transcribe(selection);
  });
  const signal = wire.transcribe.mock.calls[0][2].signal;
  try {
    await closeView();
    await render();
    await act(async () =>
      workflow.importSubtitleFile(makeSubtitleFile(sampleSrt, "replacement.srt"))
    );
    expect(workflow.pendingSubtitleImport?.mode).toBe("interrupt");
    await act(async () => workflow.confirmSubtitleImport());
    expect(signal.aborted).toBe(true);
    await act(async () => {
      completion.resolve(result);
      await pending;
    });
    expect(wire.save).toHaveBeenCalledTimes(1);
    expect(wire.save.mock.calls[0][1]).toBe("导入第一句 导入第二句");
  } finally {
    await act(async () => {
      completion.resolve(result);
      await pending;
    });
  }
});

it("离页期间完成的转录在重开时读取已保存结果", async () => {
  const completion = deferred<TranscriptionResponse>();
  wire.transcribe.mockReturnValueOnce(completion.promise);
  await render();
  let pending!: Promise<void>;
  await act(async () => {
    pending = workflow.transcribe(selection);
  });
  await closeView();
  await act(async () => {
    completion.resolve(result);
    await pending;
  });
  expect(wire.save).toHaveBeenCalledTimes(1);
  expect(saved).not.toHaveBeenCalled();
  wire.getRecord.mockResolvedValueOnce({
    ...note,
    transcript: result.data?.text,
    transcriptSegments: result.data?.segments,
  });
  await render();
  expect(workflow.isTranscribing).toBe(false);
  expect(saved).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ transcript: result.data?.text })
  );
});

it("同库连接换代后旧转录不能保存，新连接可以独立转录", async () => {
  const completion = deferred<TranscriptionResponse>();
  wire.transcribe.mockReturnValueOnce(completion.promise);
  await render();
  let pending!: Promise<void>;
  await act(async () => {
    pending = workflow.transcribe(selection);
  });
  const signal = wire.transcribe.mock.calls[0][2].signal;
  await act(async () =>
    updateDatabaseConnection({
      databaseName: useSettingStore.getState().setting.database.active,
      connectionId: "replacement-generation",
    })
  );
  expect(signal.aborted).toBe(true);
  await act(async () => workflow.transcribe(selection));
  expect(wire.save).toHaveBeenCalledTimes(1);
  await act(async () => {
    completion.resolve(result);
    await pending;
  });
  expect(wire.save).toHaveBeenCalledTimes(1);
  expect(workflow.isTranscribing).toBe(false);
});
