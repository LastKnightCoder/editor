// @vitest-environment node
import { expect, it, vi } from "vitest";
import {
  assessVideoPlayback,
  parseVideoDiagnosticMessage,
  type VideoNativeEvidence,
  type VideoSessionSnapshot,
} from "../../../../shared/video-playback-diagnostics";
import {
  VideoPlaybackStore,
  stalled,
  mergeVideoSnapshots,
  completeVideoProbes,
} from "../video-playback-store";
import { applyNativeMediaEvent } from "../video-native-events";
import { parseVideoSourceMetadata } from "../video-source-probe";
import type { VideoDiagnosticMessage, VideoPlaybackSample } from "@tau/shared/media-diagnostics";

vi.mock("../../utils/FfmpegService", () => ({
  default: { installedBinary: async () => undefined },
}));
const playbackId = "11111111-1111-4111-8111-111111111111";
const environment = () => ({
  appVersion: "test",
  electronVersion: "43.1.1",
  platform: "test",
  osRelease: "test",
  arch: "test",
  hardwareAcceleration: true,
});
const sample = (ms = 0, extra: Partial<VideoPlaybackSample> = {}): VideoPlaybackSample => ({
  observedMs: ms,
  currentTime: ms / 1000,
  playbackRate: 1,
  readyState: 4,
  networkState: 1,
  paused: false,
  seeking: false,
  waiting: false,
  ended: false,
  visible: true,
  width: 1280,
  height: 720,
  displayWidth: 640,
  displayHeight: 360,
  bufferedAhead: 30,
  frameCallback: true,
  presentedFrames: 0,
  pictureInPicture: false,
  ...extra,
});
const native = (): VideoNativeEvidence => ({ status: "available", decoders: [], errors: [] });
const session = (extra: Partial<VideoSessionSnapshot> = {}): VideoSessionSnapshot => ({
  playbackId,
  generation: 1,
  startedAt: 0,
  sourceKind: "local",
  source: { pid: 1, type: "renderer", webContentsId: 1 },
  context: {},
  environment: environment(),
  probe: { status: "available", videoTracks: [{ codec: "h264" }] },
  native: native(),
  samples: [{ at: 0, event: "start", value: sample() }],
  frameStall: false,
  omittedSamples: 0,
  assessment: { category: "no-anomaly-observed", confidence: "unknown", evidence: [], gaps: [] },
  ...extra,
});
const message = (
  generation: number,
  ms = 0,
  event: VideoDiagnosticMessage["event"] = "sample"
): VideoDiagnosticMessage => ({ playbackId, generation, event, sample: sample(ms) });

it("编码被跳过时依靠源轨道证据归类，不能把解码器候选失败误报成播放失败", () => {
  const evidence = native();
  applyNativeMediaEvent(
    evidence,
    "Media.playerMessagesLogged",
    {
      messages: [
        {
          level: "info",
          message:
            "Cannot select Dav1dVideoDecoder for video decoding. status=DecoderStatus::Codes::kUnsupportedCodec",
        },
      ],
    },
    0
  );
  expect(assessVideoPlayback(session({ native: evidence })).category).toBe("no-anomaly-observed");
  applyNativeMediaEvent(
    evidence,
    "Media.playerMessagesLogged",
    {
      messages: [
        {
          message:
            "Warning, FFmpegDemuxer failed to create a valid/supported video decoder configuration from muxed stream, config:codec: mpeg4, coded size: [160,90]",
        },
        { message: "FFmpegDemuxer: skipping invalid or unsupported video track" },
      ],
    },
    1
  );
  expect(
    assessVideoPlayback(
      session({
        native: evidence,
        samples: [{ at: 1, event: "loadedmetadata", value: sample(1, { width: 0, height: 0 }) }],
        probe: { status: "unavailable", reason: "ffmpeg-not-installed" },
      })
    )
  ).toMatchObject({ category: "unsupported-video-config", confidence: "confirmed" });
  evidence.videoTracks = [{ codec: "h264" }];
  evidence.decoders.push({ at: 2, name: "FFmpegVideoDecoder" });
  expect(assessVideoPlayback(session({ native: evidence })).category).toBe("no-anomaly-observed");
});

it("平台解码标志不能证明硬件故障，保留具体底层硬解错误才升级归类", () => {
  const evidence = native();
  evidence.decoders.push({ at: 0, name: "MojoVideoDecoder", platform: true });
  const value = session({
    native: evidence,
    samples: [{ at: 10, event: "error", value: sample(10, { errorCode: 3 }) }],
  });
  expect(assessVideoPlayback(value).category).toBe("decode-failure");
  applyNativeMediaEvent(
    evidence,
    "Media.playerErrorsRaised",
    {
      errors: [
        {
          errorType: "PipelineStatus",
          code: 3,
          cause: [
            {
              errorType: "D3D11Status",
              code: 7,
              data: { HRESULT: -2005270523, path: "C:/private/video.mp4" },
            },
          ],
        },
      ],
    },
    10
  );
  expect(assessVideoPlayback(value)).toMatchObject({
    category: "hardware-decoder-failure",
    confidence: "confirmed",
  });
  expect(JSON.stringify(evidence)).not.toContain("private");
});

it("只有时钟推进不能区分解码与呈现，已有解码输出却不提交帧时保留疑似呈现结论", () => {
  const value = session({ frameStall: true });
  expect(assessVideoPlayback(value)).toMatchObject({
    category: "insufficient-evidence",
    confidence: "unknown",
  });
  value.samples = [
    { at: 0, event: "start", value: sample(0, { decodedFrames: 1 }) },
    { at: 8000, event: "sample", value: sample(8000, { decodedFrames: 20 }) },
  ];
  expect(assessVideoPlayback(value)).toMatchObject({
    category: "presentation-suspected",
    confidence: "suspected",
  });
  value.samples = [
    { at: 0, event: "sample", value: sample(0, { decodedFrames: 0 }) },
    ...[10000, 12000, 14000, 16000, 18000].map(ms => ({
      at: ms,
      event: "sample" as const,
      value: sample(ms, { decodedFrames: 20, presentedFrames: 5 }),
    })),
  ];
  expect(assessVideoPlayback(value).category).toBe("insufficient-evidence");
});

it("拖动、隐藏、缓冲和采样空档必须切断连续无帧窗口", () => {
  const rows: VideoSessionSnapshot["samples"] = Array.from({ length: 6 }, (_, index) => ({
    at: index * 2000,
    event: "sample",
    value: sample(index * 2000),
  }));
  expect(stalled(session({ samples: rows }))).toBe(true);
  for (const state of [
    { seeking: true },
    { visible: false },
    { waiting: true },
    { bufferedAhead: 0 },
  ]) {
    const reset = structuredClone(rows);
    reset[3].value = sample(6000, state);
    expect(stalled(session({ samples: reset }))).toBe(false);
  }
  const gap = structuredClone(rows);
  gap[3].value = sample(12_000);
  expect(stalled(session({ samples: gap }))).toBe(false);
  expect(
    stalled(
      session({
        samples: rows,
        probe: { status: "available", videoTracks: [{ codec: "h264", fps: 0.1 }] },
      })
    )
  ).toBe(false);
});

it("换源后旧代次与旧原生回调不能污染新源，导出始终去掉本地路径", () => {
  let now = 1;
  const store = new VideoPlaybackStore({
    now: () => now++,
    environment,
    probe: async () => ({ status: "unavailable" }),
    anomaly: () => undefined,
  });
  const source = { pid: 2, type: "renderer", webContentsId: 3 };
  store.receive({ ...message(1, 0, "start"), localPath: "/private/video.mp4" }, source, {
    pageKey: "first",
  });
  store.receive(message(2, 0, "start"), source, { pageKey: "second" });
  store.receive({ ...message(1, 99), sample: sample(99, { width: 999 }) }, source, {});
  expect(store.native(3, `${playbackId}:1`, { ...native(), rejectedVideoTrack: true })).toBe(false);
  const snapshot = store.snapshot();
  expect(snapshot.sessions.find(row => row.generation === 2)).toMatchObject({
    context: { pageKey: "second" },
    samples: [{ value: { width: 1280 } }],
  });
  expect(JSON.stringify(snapshot)).not.toContain("private");
});

it("轨道探测识别真实 FFmpeg 流描述，忽略用户元数据与封面轨", () => {
  const value = parseVideoSourceMetadata(`Input #0, mov,mp4, from '/private/video.mp4':
  Metadata: title: Video: secret
  Stream #0:0(und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv), 1920x1080 [SAR 1:1 DAR 16:9], 25 fps, 25 tbr
  Stream #0:1: Audio: aac (LC), 48000 Hz, stereo
  Stream #0:2: Video: mjpeg, yuvj420p, 400x400 (attached pic)`);
  expect(value).toMatchObject({
    status: "available",
    audioTracks: 1,
    videoTracks: [
      {
        codec: "hevc",
        profile: "Main 10",
        pixelFormat: "yuv420p10le",
        bitDepth: 10,
        width: 1920,
        height: 1080,
        fps: 25,
      },
    ],
  });
  expect(JSON.stringify(value)).not.toContain("private");
  expect(
    parseVideoSourceMetadata("/private/file: Invalid data found when processing input").status
  ).toBe("failed");
});

it("协议边界拒绝无效观测并清除额外字段，裁剪后保留诊断与缺项", () => {
  const raw = {
    ...message(1, 0, "start"),
    privateUrl: "secret",
    sample: { ...sample(), privateText: "secret" },
  };
  expect(JSON.stringify(parseVideoDiagnosticMessage(raw))).not.toContain("secret");
  expect(
    parseVideoDiagnosticMessage({ ...raw, sample: { ...raw.sample, currentTime: Infinity } })
  ).toBeUndefined();
  const value = session({
    samples: Array.from({ length: 1400 }, (_, index) => ({
      at: index,
      event: "sample",
      value: sample(index),
    })),
  });
  value.assessment = {
    category: "insufficient-evidence",
    confidence: "unknown",
    evidence: ["submitted-frames-stalled"],
    gaps: ["native:debugger-busy"],
  };
  const packed = mergeVideoSnapshots({
    schemaVersion: 1,
    sessions: [value],
    collector: { dropped: 0, unboundPlayers: 0, omittedSessions: 0 },
  });
  expect(Buffer.byteLength(JSON.stringify(packed))).toBeLessThanOrEqual(256 * 1024);
  expect(packed.sessions[0].assessment).toEqual(value.assessment);
  expect(packed.sessions[0].omittedSamples).toBeGreaterThan(0);
});

it("恢复播放后保留原故障结论，同一视频的新故障仍能再次触发采证", () => {
  let now = 0;
  const failures: string[] = [];
  const store = new VideoPlaybackStore({
    now: () => now,
    environment,
    probe: async () => ({ status: "unavailable" }),
    anomaly: value => failures.push(value.assessment.category),
  });
  const source = { pid: 1, type: "renderer", webContentsId: 1 };
  store.receive(
    { ...message(1, 0, "start"), sample: sample(0, { presentedFrames: 1, lastFrameMs: 0 }) },
    source,
    {}
  );
  now = 100;
  store.failure(1, "GpuProcessExited");
  now = 2100;
  store.receive(
    { ...message(1, 2100), sample: sample(2100, { presentedFrames: 20, lastFrameMs: 2000 }) },
    source,
    {}
  );
  const restored = store.snapshot().sessions[0];
  expect(restored.assessment.category).toBe("no-anomaly-observed");
  expect(restored.findings?.map(row => row.assessment.category)).toContain("insufficient-evidence");
  now = 2500;
  store.failure(1, "GpuProcessExited");
  expect(failures).toEqual(["insufficient-evidence", "insufficient-evidence"]);
});

it("片段结束后探测完成只补原轨道，不能改写事发采样和硬件环境", () => {
  const frozen = session({
    samples: [{ at: 0, event: "loadedmetadata", value: sample(0, { width: 0, height: 0 }) }],
    probe: { status: "pending" },
    native: { ...native(), rejectedVideoTrack: true },
  });
  const live = session({
    probe: { status: "available", videoTracks: [{ codec: "mpeg4" }] },
    samples: [{ at: 99999, event: "sample", value: sample(99999, { width: 999 }) }],
    environment: { ...environment(), hardwareAcceleration: false },
  });
  const pack = (row: VideoSessionSnapshot) => ({
    schemaVersion: 1 as const,
    sessions: [row],
    collector: { dropped: 0, unboundPlayers: 0, omittedSessions: 0 },
  });
  const completed = completeVideoProbes(pack(frozen), pack(live), 30001);
  expect(completed?.sessions[0]).toMatchObject({
    assessment: { category: "unsupported-video-config" },
    environment: { hardwareAcceleration: true },
    samples: [{ at: 0, value: { width: 0 } }],
  });
  expect(frozen.probe.status).toBe("pending");
});

it("无帧故障后来取得解码进展证据时升级呈现采证，持续采样不重复升级", () => {
  let now = 0;
  const findings: string[] = [];
  const store = new VideoPlaybackStore({
    now: () => now,
    environment,
    probe: async () => ({ status: "unavailable" }),
    anomaly: value => findings.push(value.assessment.category),
  });
  const source = { pid: 1, type: "renderer", webContentsId: 1 };
  store.receive(message(1, 0, "start"), source, {});
  for (const ms of [2000, 4000, 6000, 8000]) {
    now = ms;
    store.receive(message(1, ms), source, {});
  }
  for (const [ms, decodedFrames] of [
    [10000, 1],
    [12000, 10],
    [14000, 20],
  ]) {
    now = ms;
    store.receive({ ...message(1, ms), sample: sample(ms, { decodedFrames }) }, source, {});
  }
  expect(findings).toEqual(["insufficient-evidence", "presentation-suspected"]);
});
