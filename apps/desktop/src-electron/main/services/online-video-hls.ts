import { videoStreamUrl } from "./online-video-stream-request";

const PLAYLIST_ATTRIBUTE_TAGS = new Set([
  "#EXT-X-MEDIA",
  "#EXT-X-I-FRAME-STREAM-INF",
  "#EXT-X-RENDITION-REPORT",
]);

export function isHlsVideoUrl(value: string): boolean {
  try {
    return /\.m3u8$/i.test(new URL(value).pathname);
  } catch {
    return false;
  }
}

/** 清单内的资源身份不含签名 URL，刷新后仍沿用已经交给播放器的本机地址。 */
export function rewriteHlsPlaylist(
  content: string,
  baseUrl: string,
  register: (resolvedUrl: string, playlist: boolean, key: string) => string
): string {
  let variant: string | undefined;
  let sequence = 0;
  let attributeIndex = 0;
  return content
    .split(/\r?\n/)
    .map(line => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        const tagName = trimmed.split(":", 1)[0].toUpperCase();
        if (tagName === "#EXT-X-MEDIA-SEQUENCE") sequence = Number(trimmed.split(":")[1]) || 0;
        if (tagName === "#EXT-X-STREAM-INF") variant = trimmed;
        return line.replace(/\bURI="([^"]+)"/g, (_match, rawUri: string) => {
          const resolved = videoStreamUrl(rawUri, baseUrl).href;
          const playlist = PLAYLIST_ATTRIBUTE_TAGS.has(tagName) || isHlsVideoUrl(resolved);
          const attributes = trimmed.replace(/\bURI="[^"]*"/g, "URI");
          const key = playlist
            ? `${tagName}:${attributes}`
            : `${tagName}:${sequence}:${attributeIndex++}`;
          return `URI="${register(resolved, playlist, key)}"`;
        });
      }
      const resolved = videoStreamUrl(trimmed, baseUrl).href;
      const playlist = variant !== undefined || isHlsVideoUrl(resolved);
      const key = variant ?? `segment:${sequence++}`;
      variant = undefined;
      return register(resolved, playlist, key);
    })
    .join("\n");
}
