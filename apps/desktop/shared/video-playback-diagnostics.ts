import type {
  VideoDiagnosticEvent,
  VideoDiagnosticMessage,
  VideoPlaybackSample,
} from "@tau/shared/media-diagnostics";
import type { PerfContext, PerfSource } from "./perf-diagnostics";

export interface VideoTrackInfo {
  codec: string;
  profile?: string;
  pixelFormat?: string;
  bitDepth?: number;
  width?: number;
  height?: number;
  fps?: number;
}
export interface VideoSourceProbe {
  status: "pending" | "available" | "unavailable" | "failed";
  reason?: string;
  videoTracks?: VideoTrackInfo[];
  audioTracks?: number;
}
export interface VideoNativeError {
  at: number;
  kind: "unsupported" | "source" | "decode" | "render" | "device" | "unknown";
  type: string;
  code?: number;
  symbol?: string;
  hardware: boolean;
  causes?: Array<{ type: string; code?: number; hresult?: number }>;
}
export interface VideoNativeEvidence {
  status: "pending" | "available" | "unbound" | "unavailable";
  reason?: string;
  videoTracks?: VideoTrackInfo[];
  rejectedVideoTrack?: boolean;
  rejectedTrack?: VideoTrackInfo;
  decoders: Array<{ at: number; name: string; platform?: boolean }>;
  errors: VideoNativeError[];
}
export interface VideoAssessment {
  category:
    | "unsupported-video-config"
    | "hardware-decoder-failure"
    | "decode-failure"
    | "presentation-suspected"
    | "source-failure"
    | "insufficient-evidence"
    | "no-anomaly-observed";
  confidence: "confirmed" | "suspected" | "unknown";
  evidence: string[];
  gaps: string[];
}
export interface VideoEnvironment {
  buildId?: string;
  appVersion: string;
  electronVersion: string;
  chromeVersion?: string;
  platform: string;
  osRelease: string;
  arch: string;
  hardwareAcceleration: boolean;
  graphics?: {
    status: string;
    renderer?: string;
    backend?: string;
    devices?: Array<{
      vendorId?: number;
      deviceId?: number;
      device?: string;
      driverVersion?: string;
    }>;
  };
}
export interface VideoSessionSnapshot {
  playbackId: string;
  generation: number;
  startedAt: number;
  endedAt?: number;
  sourceKind: NonNullable<VideoDiagnosticMessage["sourceKind"]>;
  source: PerfSource;
  context: PerfContext;
  environment: VideoEnvironment;
  probe: VideoSourceProbe;
  native: VideoNativeEvidence;
  samples: Array<{ at: number; event: VideoDiagnosticEvent; value: VideoPlaybackSample }>;
  frameStall: boolean;
  captureReason?: "anomaly" | "feedback";
  assessment: VideoAssessment;
  findings?: Array<{ at: number; assessment: VideoAssessment }>;
  omittedSamples: number;
}
export interface VideoDiagnosticsSnapshot {
  schemaVersion: 1;
  sessions: VideoSessionSnapshot[];
  collector: { dropped: number; unboundPlayers: number; omittedSessions: number };
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function parseVideoDiagnosticMessage(value: unknown): VideoDiagnosticMessage | undefined {
  if (
    !object(value) ||
    typeof value.playbackId !== "string" ||
    !/^[a-f0-9-]{36}$/.test(value.playbackId) ||
    !Number.isSafeInteger(value.generation) ||
    Number(value.generation) < 1 ||
    Number(value.generation) > 1_000_000 ||
    !object(value.sample)
  )
    return;
  const events: VideoDiagnosticEvent[] = [
    "start",
    "sample",
    "loadedmetadata",
    "loadeddata",
    "playing",
    "pause",
    "waiting",
    "stalled",
    "seeking",
    "seeked",
    "ended",
    "error",
    "emptied",
    "visibility",
    "dispose",
  ];
  if (!events.includes(value.event as VideoDiagnosticEvent)) return;
  const sample: Partial<VideoPlaybackSample> = {};
  for (const key of [
    "observedMs",
    "currentTime",
    "playbackRate",
    "readyState",
    "networkState",
    "width",
    "height",
    "displayWidth",
    "displayHeight",
    "bufferedAhead",
  ] as const) {
    const input = value.sample[key];
    if (typeof input !== "number" || !Number.isFinite(input) || input < 0 || input > 1e12) return;
    sample[key] = input;
  }
  for (const key of [
    "paused",
    "seeking",
    "ended",
    "waiting",
    "visible",
    "frameCallback",
    "pictureInPicture",
  ] as const) {
    if (typeof value.sample[key] !== "boolean") return;
    sample[key] = value.sample[key];
  }
  for (const key of [
    "errorCode",
    "totalFrames",
    "droppedFrames",
    "decodedFrames",
    "presentedFrames",
    "lastFrameMs",
  ] as const) {
    const input = value.sample[key];
    if (typeof input === "number" && Number.isFinite(input) && input >= 0 && input <= 1e12)
      sample[key] = input;
  }
  const kinds = ["local", "remote", "blob", "stream", "other"] as const;
  return {
    playbackId: value.playbackId,
    generation: Number(value.generation),
    event: value.event as VideoDiagnosticEvent,
    sourceKind: kinds.includes(value.sourceKind as (typeof kinds)[number])
      ? (value.sourceKind as (typeof kinds)[number])
      : undefined,
    localPath:
      value.event === "start" &&
      typeof value.localPath === "string" &&
      value.localPath.length <= 4096 &&
      !value.localPath.includes("\0")
        ? value.localPath
        : undefined,
    // 必填字段已经在边界逐项验证，额外字段不会进入诊断记录。
    sample: sample as VideoPlaybackSample,
  };
}

export function assessVideoPlayback(
  session: Pick<VideoSessionSnapshot, "samples" | "native" | "probe" | "frameStall">
): VideoAssessment {
  const latest = session.samples.at(-1)?.value;
  const gaps: string[] = [];
  if (session.probe.status !== "available")
    gaps.push(`source-probe:${session.probe.reason ?? session.probe.status}`);
  if (session.native.status !== "available")
    gaps.push(`native:${session.native.reason ?? session.native.status}`);
  if (!latest?.frameCallback) gaps.push("frame-callback-unavailable");
  const result = (
    category: VideoAssessment["category"],
    confidence: VideoAssessment["confidence"],
    evidence: string[]
  ): VideoAssessment => ({ category, confidence, evidence, gaps });
  const hasFrames = (latest?.presentedFrames ?? 0) > 0;
  const fatal = session.native.errors.at(-1);
  const lastFrame = latest?.lastFrameMs;
  const lastRow = session.samples.at(-1);
  const frameAt =
    lastFrame === undefined || !lastRow
      ? undefined
      : lastRow.at - lastRow.value.observedMs + lastFrame;
  const activeError =
    fatal && (!hasFrames || latest?.errorCode || frameAt === undefined || fatal.at >= frameAt);
  if (activeError && fatal.kind === "source")
    return result("source-failure", "confirmed", [fatal.type, fatal.symbol ?? String(fatal.code)]);
  if (latest?.errorCode === 2)
    return result("source-failure", "suspected", ["media-error-network"]);
  const trackKnown =
    (session.probe.videoTracks?.length ??
      session.native.videoTracks?.length ??
      (session.native.rejectedTrack ? 1 : 0)) > 0;
  const rejectedOnlyVideo =
    !hasFrames &&
    latest?.readyState !== undefined &&
    latest.readyState >= 1 &&
    latest.width === 0 &&
    latest.height === 0 &&
    !session.native.decoders.length &&
    !session.native.videoTracks?.length &&
    session.native.rejectedVideoTrack;
  if (trackKnown && (rejectedOnlyVideo || (activeError && fatal.kind === "unsupported")))
    return result("unsupported-video-config", "confirmed", [
      "source-has-video-track",
      "native-rejected-video-config",
    ]);
  if (activeError && fatal.hardware && ["decode", "device"].includes(fatal.kind))
    return result("hardware-decoder-failure", "confirmed", [
      fatal.type,
      fatal.symbol ?? String(fatal.code),
    ]);
  if (activeError && fatal.kind === "render")
    return result("presentation-suspected", "suspected", [fatal.type]);
  if ((activeError && fatal.kind === "decode") || latest?.errorCode === 3)
    return result("decode-failure", "confirmed", [fatal?.type ?? "media-error-decode"]);
  if (session.frameStall) {
    const first = session.samples.find(
      row =>
        row.value.observedMs >= (latest?.observedMs ?? 0) - 8000 &&
        row.value.presentedFrames === latest?.presentedFrames &&
        row.value.decodedFrames !== undefined
    )?.value.decodedFrames;
    if (first !== undefined && (latest?.decodedFrames ?? first) > first)
      return result("presentation-suspected", "suspected", [
        "decoded-frames-progress",
        "submitted-frames-stalled",
      ]);
    return result("insufficient-evidence", "unknown", [
      "playback-clock-progress",
      "submitted-frames-stalled",
    ]);
  }
  if (latest?.errorCode || activeError)
    return result("insufficient-evidence", "unknown", [
      fatal?.type ?? `media-error-${latest?.errorCode}`,
    ]);
  return result(
    "no-anomaly-observed",
    "unknown",
    hasFrames ? ["frames-submitted"] : ["no-failure-observed"]
  );
}
