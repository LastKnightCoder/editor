import { useEffect } from "react";

const HLS_URL_RE = /\.m3u8(?:$|[?#])/i;
const LOCAL_STREAM_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/video-stream\//i;

export const isHlsSource = (src: string | undefined): boolean =>
  typeof src === "string" && HLS_URL_RE.test(src);

export const isStreamingMediaUrl = (src: string | undefined): boolean =>
  typeof src === "string" && (HLS_URL_RE.test(src) || LOCAL_STREAM_RE.test(src));

/**
 * 为 HLS（.m3u8）视频按需加载 hls.js 并挂载到 <video> 元素；
 * 仅在播放 .m3u8 时触发动态导入，普通 MP4/WebM 零开销。
 */
export function useHlsSource(
  video: HTMLVideoElement | null,
  src: string | undefined,
  enabled: boolean
): void {
  useEffect(() => {
    if (!enabled || !video || !src) return;
    let cancelled = false;
    let hlsInstance: { destroy(): void } | null = null;
    let usedNative = false;

    void (async () => {
      try {
        const { default: Hls } = await import("hls.js");
        if (cancelled) return;
        if (Hls.isSupported()) {
          const hls = new Hls({ enableWorker: true });
          hlsInstance = hls;
          let recoveredMedia = false;
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal || cancelled) return;
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredMedia) {
              recoveredMedia = true;
              hls.recoverMediaError();
              return;
            }
            hls.destroy();
            hlsInstance = null;
            video.dispatchEvent(new Event("error"));
          });
          hls.attachMedia(video);
          hls.loadSource(src);
        } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
          usedNative = true;
          video.src = src;
        }
      } catch (error) {
        if (!cancelled) {
          console.error("[VideoPlayer] 加载 HLS 播放器失败", error);
          video.dispatchEvent(new Event("error"));
        }
      }
    })();

    return () => {
      cancelled = true;
      if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
      }
      if (usedNative) {
        video.removeAttribute("src");
        video.load();
      }
    };
  }, [video, src, enabled]);
}
