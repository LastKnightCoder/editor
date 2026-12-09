export const VIDEO_DIAGNOSTICS_CHANNEL = "perf-monitor:video";
export const VIDEO_DIAGNOSTICS_FLUSH = "perf-monitor:video-flush";
export const VIDEO_DIAGNOSTICS_ATTRIBUTE = "data-tau-playback";

export type VideoDiagnosticEvent =
  | "start"
  | "sample"
  | "loadedmetadata"
  | "loadeddata"
  | "playing"
  | "pause"
  | "waiting"
  | "stalled"
  | "seeking"
  | "seeked"
  | "ended"
  | "error"
  | "emptied"
  | "visibility"
  | "dispose";

export interface VideoPlaybackSample {
  observedMs: number;
  currentTime: number;
  playbackRate: number;
  readyState: number;
  networkState: number;
  paused: boolean;
  seeking: boolean;
  ended: boolean;
  waiting: boolean;
  visible: boolean;
  width: number;
  height: number;
  displayWidth: number;
  displayHeight: number;
  bufferedAhead: number;
  errorCode?: number;
  totalFrames?: number;
  droppedFrames?: number;
  decodedFrames?: number;
  presentedFrames?: number;
  frameCallback: boolean;
  lastFrameMs?: number;
  pictureInPicture: boolean;
}

export interface VideoDiagnosticMessage {
  playbackId: string;
  generation: number;
  event: VideoDiagnosticEvent;
  sourceKind?: "local" | "remote" | "blob" | "stream" | "other";
  /** 只在本机传给宿主探测，禁止写入导出记录。 */
  localPath?: string;
  sample: VideoPlaybackSample;
}

export type VideoDiagnosticSink = (message: VideoDiagnosticMessage) => void;
let sink: VideoDiagnosticSink | undefined;
const active = new Set<() => void>();

/** 公共播放器只产出事实；宿主决定传输与留档。 */
export function configureVideoDiagnostics(next: VideoDiagnosticSink) {
  sink = next;
  return () => {
    if (sink === next) sink = undefined;
  };
}

export function flushVideoDiagnostics() {
  for (const flush of active) flush();
}

const identities = new WeakMap<HTMLVideoElement, { id: string; generation: number }>();

export function observeVideoPlayback(
  video: HTMLVideoElement,
  source?: string,
  localPath?: string
): () => void {
  if (!sink || !source) return () => undefined;
  const report = sink;
  const identity = identities.get(video) ?? { id: crypto.randomUUID(), generation: 0 };
  identities.set(video, identity);
  const generation = ++identity.generation;
  const marker = `${identity.id}:${generation}`;
  video.setAttribute(VIDEO_DIAGNOSTICS_ATTRIBUTE, marker);
  let disposed = false;
  let reportedFailure = false;
  let waiting = false;
  let frameRequest: number | undefined;
  let presentedFrames: number | undefined;
  let lastFrameMs: number | undefined;
  let intersecting = true;
  const frameCallback = typeof video.requestVideoFrameCallback === "function";
  const started = performance.now();
  const elapsed = () => performance.now() - started;
  const armFrame = () => {
    if (!frameCallback || frameRequest !== undefined || video.paused || video.seeking || disposed)
      return;
    frameRequest = video.requestVideoFrameCallback((_now, metadata) => {
      if (disposed) return;
      frameRequest = undefined;
      presentedFrames = metadata.presentedFrames;
      lastFrameMs = elapsed();
    });
  };
  const cancelFrame = () => {
    if (frameRequest !== undefined) video.cancelVideoFrameCallback(frameRequest);
    frameRequest = undefined;
  };
  const emit = (event: VideoDiagnosticEvent) => {
    if (disposed) return;
    try {
      const rect = video.getBoundingClientRect();
      const style = getComputedStyle(video);
      let bufferedAhead = 0;
      for (let index = 0; index < video.buffered.length; index++)
        if (
          video.buffered.start(index) <= video.currentTime &&
          video.buffered.end(index) >= video.currentTime
        )
          bufferedAhead = video.buffered.end(index) - video.currentTime;
      const quality = video.getVideoPlaybackQuality?.();
      const decoded = Reflect.get(video, "webkitDecodedFrameCount");
      const pip = document.pictureInPictureElement === video;
      report({
        playbackId: identity.id,
        generation,
        event,
        ...(event === "start"
          ? ({
              localPath,
              sourceKind: localPath
                ? "local"
                : /^blob:/.test(source)
                  ? "blob"
                  : /\.m3u8(?:[?#]|$)/i.test(source)
                    ? "stream"
                    : /^https?:/.test(source)
                      ? "remote"
                      : "other",
            } as const)
          : {}),
        sample: {
          observedMs: elapsed(),
          currentTime: video.currentTime,
          playbackRate: video.playbackRate,
          readyState: video.readyState,
          networkState: video.networkState,
          paused: video.paused,
          seeking: video.seeking,
          ended: video.ended,
          waiting,
          visible:
            pip ||
            (!document.hidden &&
              intersecting &&
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== "none" &&
              style.visibility !== "hidden" &&
              Number(style.opacity) > 0),
          width: video.videoWidth,
          height: video.videoHeight,
          displayWidth: rect.width,
          displayHeight: rect.height,
          bufferedAhead,
          errorCode: video.error?.code,
          totalFrames: quality?.totalVideoFrames,
          droppedFrames: quality?.droppedVideoFrames,
          decodedFrames: typeof decoded === "number" ? decoded : undefined,
          presentedFrames,
          frameCallback,
          lastFrameMs,
          pictureInPicture: pip,
        },
      });
    } catch {
      if (!reportedFailure) console.warn("[video-diagnostics] 播放观测不可用");
      reportedFailure = true;
    }
    armFrame();
  };
  const events: VideoDiagnosticEvent[] = [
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
  ];
  const listener = (event: Event) => {
    const kind = event.type as VideoDiagnosticEvent;
    if (kind === "waiting") waiting = true;
    if (["playing", "seeked", "loadeddata"].includes(kind)) waiting = false;
    if (["pause", "seeking", "emptied", "ended"].includes(kind)) cancelFrame();
    emit(kind);
  };
  for (const event of events) video.addEventListener(event, listener);
  const visibility = () => {
    cancelFrame();
    emit("visibility");
  };
  document.addEventListener("visibilitychange", visibility);
  const observer =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(rows => {
          intersecting = rows[0]?.isIntersecting ?? false;
          visibility();
        })
      : undefined;
  observer?.observe(video);
  const flush = () => emit("sample");
  active.add(flush);
  const timer = setInterval(() => {
    if (!video.paused) flush();
  }, 2000);
  emit("start");
  return () => {
    emit("dispose");
    disposed = true;
    cancelFrame();
    active.delete(flush);
    clearInterval(timer);
    observer?.disconnect();
    document.removeEventListener("visibilitychange", visibility);
    for (const event of events) video.removeEventListener(event, listener);
    if (video.getAttribute(VIDEO_DIAGNOSTICS_ATTRIBUTE) === marker)
      video.removeAttribute(VIDEO_DIAGNOSTICS_ATTRIBUTE);
  };
}
