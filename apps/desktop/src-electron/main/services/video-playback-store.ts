import type { VideoDiagnosticMessage, VideoPlaybackSample } from "@tau/shared/media-diagnostics";
import {
  assessVideoPlayback,
  type VideoDiagnosticsSnapshot,
  type VideoEnvironment,
  type VideoNativeEvidence,
  type VideoSessionSnapshot,
  type VideoSourceProbe,
} from "../../../shared/video-playback-diagnostics";
import type { PerfContext, PerfSource } from "../../../shared/perf-diagnostics";

const keyOf = (windowId: number, playbackId: string, generation: number) =>
  `${windowId}:${playbackId}:${generation}`;
interface Entry {
  value: VideoSessionSnapshot;
  localPath?: string;
  probePending?: Promise<void>;
  noticed?: boolean;
}
interface Options {
  now?: () => number;
  environment: () => VideoEnvironment;
  probe: (path: string | undefined) => Promise<VideoSourceProbe>;
  anomaly: (session: VideoSessionSnapshot) => void;
  changed?: () => void;
}

/** 播放身份、换源代次与原生关联均在此核对，路径只存在本机私有条目中。 */
export class VideoPlaybackStore {
  private entries = new Map<string, Entry>();
  private dropped = 0;
  private omittedSessions = 0;
  unboundPlayers = 0;
  drop() {
    this.dropped++;
  }
  constructor(private options: Options) {}
  isActive(windowId: number, marker: string) {
    const entry = this.entries.get(`${windowId}:${marker}`);
    return !!entry && entry.value.endedAt === undefined;
  }
  private get now() {
    return this.options.now ?? Date.now;
  }

  receive(message: VideoDiagnosticMessage, source: PerfSource, context: PerfContext) {
    const windowId = source.webContentsId;
    if (windowId === undefined) return;
    const key = keyOf(windowId, message.playbackId, message.generation);
    let entry = this.entries.get(key);
    if (message.event === "start") {
      if (
        [...this.entries.values()].some(
          row =>
            row.value.source.webContentsId === windowId &&
            row.value.playbackId === message.playbackId &&
            row.value.generation >= message.generation
        )
      )
        return;
      for (const row of this.entries.values())
        if (
          row.value.source.webContentsId === windowId &&
          row.value.playbackId === message.playbackId
        )
          row.value.endedAt ??= this.now();
      if ([...this.entries.values()].filter(row => row.value.endedAt === undefined).length >= 8) {
        this.dropped++;
        return;
      }
      entry = {
        localPath: message.localPath,
        value: {
          playbackId: message.playbackId,
          generation: message.generation,
          startedAt: this.now(),
          sourceKind: message.sourceKind ?? "other",
          source: { ...source },
          context: { ...context },
          environment: structuredClone(this.options.environment()),
          probe: { status: "pending" },
          native: { status: "pending", decoders: [], errors: [] },
          samples: [],
          frameStall: false,
          omittedSamples: 0,
          assessment: {
            category: "no-anomaly-observed",
            confidence: "unknown",
            evidence: [],
            gaps: [],
          },
        },
      };
      this.entries.set(key, entry);
      while (this.entries.size > 16) {
        const oldest =
          [...this.entries].find(([, row]) => row.value.endedAt !== undefined) ??
          this.entries.entries().next().value;
        if (!oldest) break;
        this.entries.delete(oldest[0]);
        this.omittedSessions++;
      }
    }
    if (!entry || entry.value.endedAt !== undefined) return;
    if (
      [...this.entries.values()].some(
        row =>
          row.value.source.webContentsId === windowId &&
          row.value.playbackId === message.playbackId &&
          row.value.generation > message.generation
      )
    )
      return;
    const last = entry.value.samples.at(-1)?.value;
    if (last && message.sample.observedMs < last.observedMs) {
      this.dropped++;
      return;
    }
    entry.value.samples.push({
      at: this.now(),
      event: message.event,
      value: { ...message.sample },
    });
    if (entry.value.samples.length > 64) {
      entry.value.samples.shift();
      entry.value.omittedSamples++;
    }
    entry.value.frameStall = stalled(entry.value);
    if (message.event === "dispose") {
      entry.value.endedAt = this.now();
    }
    this.evaluate(entry);
  }

  native(windowId: number, marker: string, native: VideoNativeEvidence) {
    const entry = this.entries.get(`${windowId}:${marker}`);
    if (!entry || entry.value.endedAt !== undefined) return false;
    const processErrors = entry.value.native.errors.filter(error =>
      ["GpuProcessExited", "RendererProcessExited"].includes(error.type)
    );
    entry.value.native = structuredClone({
      ...native,
      errors: [...native.errors, ...processErrors].slice(-8),
    });
    this.evaluate(entry);
    return true;
  }
  status(windowId: number, status: VideoNativeEvidence["status"], reason?: string) {
    for (const entry of this.entries.values())
      if (entry.value.endedAt === undefined && entry.value.source.webContentsId === windowId) {
        entry.value.native.status = status;
        entry.value.native.reason = reason;
        this.evaluate(entry);
      }
  }
  failure(windowId: number, type: "GpuProcessExited" | "RendererProcessExited") {
    for (const entry of this.entries.values())
      if (entry.value.source.webContentsId === windowId && entry.value.endedAt === undefined) {
        entry.value.native.errors.push({ at: this.now(), kind: "unknown", type, hardware: false });
        entry.value.native.errors = entry.value.native.errors.slice(-8);
        this.evaluate(entry);
      }
  }
  closeWindow(windowId: number) {
    for (const entry of this.entries.values())
      if (entry.value.source.webContentsId === windowId && entry.value.endedAt === undefined) {
        entry.value.endedAt = this.now();
      }
  }
  private evaluate(entry: Entry) {
    const previousCategory = entry.value.assessment.category;
    entry.value.assessment = assessVideoPlayback(entry.value);
    const error = entry.value.samples.at(-1)?.value.errorCode;
    const processFailed =
      ["GpuProcessExited", "RendererProcessExited"].includes(
        entry.value.native.errors.at(-1)?.type ?? ""
      ) && entry.value.assessment.category === "insufficient-evidence";
    const failing =
      processFailed ||
      entry.value.frameStall ||
      (error !== undefined && error > 1) ||
      [
        "unsupported-video-config",
        "hardware-decoder-failure",
        "decode-failure",
        "source-failure",
        "presentation-suspected",
      ].includes(entry.value.assessment.category);
    if (!failing) entry.noticed = false;
    if (failing && !entry.noticed) {
      entry.noticed = true;
      entry.value.captureReason = "anomaly";
      entry.value.environment = structuredClone(this.options.environment());
      this.finding(entry);
      this.options.anomaly(structuredClone(entry.value));
      void this.probe(entry);
    } else if (
      failing &&
      entry.value.assessment.category === "presentation-suspected" &&
      previousCategory !== "presentation-suspected"
    ) {
      this.options.anomaly(structuredClone(entry.value));
    }
    if (entry.value.captureReason === "anomaly") this.finding(entry);
    this.options.changed?.();
  }
  private finding(entry: Entry) {
    entry.value.findings ??= [];
    const previous = entry.value.findings.at(-1);
    if (previous?.assessment.category === entry.value.assessment.category)
      previous.assessment = structuredClone(entry.value.assessment);
    else {
      entry.value.findings.push({
        at: this.now(),
        assessment: structuredClone(entry.value.assessment),
      });
      entry.value.findings = entry.value.findings.slice(-4);
    }
  }
  private probe(entry: Entry): Promise<void> {
    if (entry.probePending) return entry.probePending;
    if (entry.value.probe.status === "available") return Promise.resolve();
    entry.value.probe = { status: "pending" };
    entry.probePending = this.options
      .probe(entry.localPath)
      .then(
        result => {
          entry.value.probe = result;
          entry.value.frameStall = stalled(entry.value);
          entry.value.assessment = assessVideoPlayback(entry.value);
          if (entry.value.captureReason === "anomaly") this.finding(entry);
          this.options.changed?.();
        },
        () => {
          entry.value.probe = { status: "failed", reason: "probe-failed" };
          entry.value.assessment = assessVideoPlayback(entry.value);
          if (entry.value.captureReason === "anomaly") this.finding(entry);
          this.options.changed?.();
        }
      )
      .finally(() => {
        entry.probePending = undefined;
      });
    return entry.probePending;
  }
  feedback(windowId?: number) {
    for (const entry of this.entries.values())
      if (
        entry.value.endedAt === undefined &&
        (windowId === undefined || entry.value.source.webContentsId === windowId)
      ) {
        if (!entry.value.captureReason) {
          entry.value.captureReason = "feedback";
          entry.value.environment = structuredClone(this.options.environment());
        }
        void this.probe(entry);
      }
  }
  async settleProbes() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([...this.entries.values()].map(entry => entry.probePending)),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, 1000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  snapshot(): VideoDiagnosticsSnapshot {
    return mergeVideoSnapshots({
      schemaVersion: 1,
      sessions: structuredClone([...this.entries.values()].map(entry => entry.value)),
      collector: {
        dropped: this.dropped,
        unboundPlayers: this.unboundPlayers,
        omittedSessions: this.omittedSessions,
      },
    });
  }
}

function eligible(sample: VideoPlaybackSample) {
  return (
    !sample.paused &&
    !sample.seeking &&
    !sample.ended &&
    !sample.waiting &&
    sample.visible &&
    sample.readyState >= 2 &&
    sample.bufferedAhead >= 1 &&
    sample.frameCallback
  );
}
export function stalled(session: Pick<VideoSessionSnapshot, "samples" | "probe">): boolean {
  if (session.probe.videoTracks?.some(track => track.fps !== undefined && track.fps < 1))
    return false;
  let first: VideoPlaybackSample | undefined;
  let previous: VideoPlaybackSample | undefined;
  for (const { value, event } of session.samples) {
    const gap = previous ? value.observedMs - previous.observedMs : 0;
    if (
      !eligible(value) ||
      ["visibility", "seeking", "seeked", "waiting", "emptied", "pause"].includes(event) ||
      gap > 5000 ||
      (previous &&
        (value.currentTime < previous.currentTime ||
          value.currentTime - previous.currentTime >
            (gap / 1000) * Math.max(1, value.playbackRate) + 1))
    ) {
      first = undefined;
      previous = value;
      continue;
    }
    if (!first || value.presentedFrames !== first.presentedFrames) first = value;
    previous = value;
  }
  return (
    !!first &&
    !!previous &&
    previous.observedMs - first.observedMs >= 8000 &&
    previous.currentTime - first.currentTime >= 2
  );
}

export function mergeVideoSnapshots(
  ...snapshots: Array<VideoDiagnosticsSnapshot | undefined>
): VideoDiagnosticsSnapshot {
  const sessions = new Map<string, VideoSessionSnapshot>();
  const collector = { dropped: 0, unboundPlayers: 0, omittedSessions: 0 };
  for (const snapshot of snapshots) {
    if (!snapshot) continue;
    for (const row of snapshot.sessions) sessions.set(`${row.playbackId}:${row.generation}`, row);
    for (const key of ["dropped", "unboundPlayers", "omittedSessions"] as const)
      collector[key] += snapshot.collector[key];
  }
  const rows = [...sessions.values()].sort((a, b) => b.startedAt - a.startedAt);
  collector.omittedSessions += Math.max(0, rows.length - 16);
  const value: VideoDiagnosticsSnapshot = {
    schemaVersion: 1,
    sessions: structuredClone(rows.slice(0, 16)),
    collector,
  };
  let bytes = Buffer.byteLength(JSON.stringify(value));
  while (bytes > 256 * 1024 && value.sessions.length) {
    const largest = [...value.sessions].sort((a, b) => b.samples.length - a.samples.length)[0];
    if (largest.samples.length > 2) {
      const average = Buffer.byteLength(JSON.stringify(largest.samples)) / largest.samples.length;
      const remove = Math.min(
        largest.samples.length - 2,
        Math.max(1, Math.ceil((bytes - 256 * 1024) / average))
      );
      largest.samples.splice(0, remove);
      largest.omittedSamples += remove;
    } else {
      value.sessions.pop();
      value.collector.omittedSessions++;
    }
    bytes = Buffer.byteLength(JSON.stringify(value));
  }
  return value;
}

/** 异步文件探测可以补全已结束片段，但不能带入窗口之外的新播放采样。 */
export function completeVideoProbes(
  frozen: VideoDiagnosticsSnapshot,
  current: VideoDiagnosticsSnapshot,
  at: number
): VideoDiagnosticsSnapshot | undefined {
  let changed = false;
  const value = structuredClone(frozen);
  for (const session of value.sessions) {
    if (session.probe.status !== "pending") continue;
    const live = current.sessions.find(
      row => row.playbackId === session.playbackId && row.generation === session.generation
    );
    if (!live || live.probe.status === "pending") continue;
    session.probe = structuredClone(live.probe);
    session.frameStall = stalled(session);
    session.assessment = assessVideoPlayback(session);
    session.findings = [
      ...(session.findings ?? []),
      { at, assessment: structuredClone(session.assessment) },
    ].slice(-4);
    changed = true;
  }
  return changed ? value : undefined;
}
