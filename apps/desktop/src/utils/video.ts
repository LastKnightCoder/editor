const HTTP_REMOTE_REGEX = /^https?:\/\//i;
const LOCALHOST_REGEX = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::|\/|$)/i;
const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "mkv", "avi", "flv", "wmv", "m4v", "ts"];

export const isHlsVideoUrl = (src: string | null | undefined): boolean => {
  if (!src || !HTTP_REMOTE_REGEX.test(src)) return false;
  try {
    return new URL(src).pathname.toLowerCase().endsWith(".m3u8");
  } catch {
    return src.split("?")[0].toLowerCase().endsWith(".m3u8");
  }
};

export const shouldUseLocalVideoCache = (
  src: string | null | undefined,
  autoCacheRemote: boolean
) => {
  if (!src) {
    return true;
  }

  if (!HTTP_REMOTE_REGEX.test(src)) {
    return true;
  }

  if (LOCALHOST_REGEX.test(src)) {
    return true;
  }

  if (isHlsVideoUrl(src)) {
    return false;
  }

  return autoCacheRemote;
};

const getExtensionFromSource = (src: string) => {
  try {
    const url = new URL(src);
    const pathname = url.pathname.toLowerCase();
    return pathname.split(".").pop() || "";
  } catch {
    const cleaned = src.split("?")[0].toLowerCase();
    const parts = cleaned.split(".");
    return parts.length > 1 ? parts.pop() || "" : "";
  }
};

export const isLikelyVideoSource = (src: string) => {
  const extension = getExtensionFromSource(src);
  if (!extension) {
    return false;
  }
  return VIDEO_EXTENSIONS.includes(extension);
};
