export type LocalMediaSource =
  | string
  | {
      localPath: string;
      mediaKind: "audio" | "video";
      release: () => Promise<void>;
    };

export const localMediaPath = (source: LocalMediaSource): string =>
  typeof source === "string" ? source : source.localPath;

export async function releaseLocalMedia(source: LocalMediaSource | null): Promise<void> {
  if (source && typeof source !== "string") {
    try {
      await source.release();
    } catch {
      console.warn("临时媒体清理失败");
    }
  }
}
