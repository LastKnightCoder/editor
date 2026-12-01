const FRAME_WIDTH = 240;
const MEDIA_WAIT_MS = 10_000;

export async function captureSpeakerFrames(src: string, times: number[], signal: AbortSignal) {
  signal.throwIfAborted();
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";
  const waitFor = (event: string, start: () => void) =>
    new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        video.removeEventListener(event, done);
        video.removeEventListener("error", failed);
        signal.removeEventListener("abort", aborted);
      };
      const finish = (error?: unknown) => {
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const done = () => finish();
      const failed = () => finish(new Error("Video unavailable"));
      const aborted = () => finish(signal.reason);
      const timer = setTimeout(() => finish(new Error("Video frame timed out")), MEDIA_WAIT_MS);
      video.addEventListener(event, done, { once: true });
      video.addEventListener("error", failed, { once: true });
      signal.addEventListener("abort", aborted, { once: true });
      try {
        signal.throwIfAborted();
        start();
      } catch (error) {
        finish(error);
      }
    });
  try {
    await waitFor("loadeddata", () => {
      video.src = src;
    });
    const canvas = document.createElement("canvas");
    const frames: Array<{ time: number; url: string }> = [];
    for (const time of times) {
      signal.throwIfAborted();
      const target = Number.isFinite(video.duration)
        ? Math.max(0, Math.min(time / 1000, video.duration - 0.01))
        : time / 1000;
      if (Math.abs(video.currentTime - target) > 0.001)
        await waitFor("seeked", () => {
          video.currentTime = target;
        });
      signal.throwIfAborted();
      if (!video.videoWidth || !video.videoHeight) throw new Error("Video frame unavailable");
      canvas.width = FRAME_WIDTH;
      canvas.height = Math.round((FRAME_WIDTH * video.videoHeight) / video.videoWidth);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas unavailable");
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push({ time, url: canvas.toDataURL("image/jpeg", 0.8) });
    }
    return frames;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
}
