export interface VideoController {
  captureVideoFrame: () => Promise<string | null>;
  getCurrentTime: () => number;
  seekTo: (time: number) => void;
  pause: () => void;
  play: () => void;
  togglePlay: () => void;
}

/** 时间戳类扩展只需要的播放能力；音频没有画面，截帧返回 null */
export type MediaController = Pick<
  VideoController,
  "captureVideoFrame" | "getCurrentTime" | "seekTo" | "pause" | "play"
>;

export class VideoController implements VideoController {
  constructor(
    private getVideoElement: () => HTMLVideoElement | null,
    private uploadResource?: (file: File) => Promise<string | null>
  ) {}

  getCurrentTime = () => {
    return this.getVideoElement()?.currentTime || 0;
  };

  seekTo = (time: number) => {
    const video = this.getVideoElement();
    if (video) {
      video.currentTime = time;
    }
  };

  captureVideoFrame = async () => {
    const video = this.getVideoElement();
    if (!video) {
      console.warn("Video element not found");
      return null;
    }

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // 跨域视频会污染 canvas，先取一个像素探测，污染后导不出图
    try {
      ctx.getImageData(0, 0, 1, 1);
    } catch {
      console.warn("Cannot capture video frame: video source has CORS restrictions");
      return null;
    }

    return new Promise<string | null>(resolve => {
      canvas.toBlob(async blob => {
        if (!blob || !this.uploadResource) {
          resolve(null);
          return;
        }

        const file = new File([blob], `screenshot-${Date.now()}.png`, {
          type: "image/png",
        });
        const url = await this.uploadResource(file);
        resolve(url);
      }, "image/png");
    });
  };

  pause = () => {
    const video = this.getVideoElement();
    if (video) {
      video.pause();
    }
  };

  play = () => {
    const video = this.getVideoElement();
    if (video) {
      void video.play().catch(() => undefined);
    }
  };

  togglePlay = () => {
    const video = this.getVideoElement();
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  };
}
