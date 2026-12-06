import { VideoHostFailure } from "./video-host-failure";

export interface AudioExtractSource {
  kind: "extract";
  url: string;
  audioFormat?: string;
  proxy?: string;
}

/** 格式只作为单个 ID 使用，代理凭据只允许出现在代理地址中。 */
export function validateAudioExtractSource(value: {
  url: unknown;
  audioFormat?: unknown;
  proxy?: unknown;
}): AudioExtractSource {
  try {
    if (typeof value.url !== "string" || value.url.length > 16384) throw new Error();
    const url = new URL(value.url);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      !url.hostname.includes(".") ||
      url.hostname.includes(":") ||
      /^[\d.]+$/.test(url.hostname) ||
      /(?:^|\.)(localhost|local|internal|home|lan)\.?$/i.test(url.hostname)
    )
      throw new Error();
    url.hash = "";
    const audioFormat = value.audioFormat;
    if (
      audioFormat !== undefined &&
      (typeof audioFormat !== "string" || !/^[a-z\d][a-z\d_.-]{0,127}$/i.test(audioFormat))
    )
      throw new Error();
    let proxy: string | undefined;
    if (value.proxy !== undefined) {
      if (typeof value.proxy !== "string" || value.proxy.length > 2048) throw new Error();
      if (value.proxy.trim()) {
        const parsed = new URL(value.proxy.trim());
        if (
          !/^(https?|socks5h?):$/.test(parsed.protocol) ||
          !parsed.hostname ||
          (parsed.pathname && parsed.pathname !== "/") ||
          parsed.search ||
          parsed.hash
        )
          throw new Error();
        decodeURIComponent(parsed.username);
        decodeURIComponent(parsed.password);
        proxy = value.proxy.trim();
      }
    }
    return {
      kind: "extract",
      url: url.href,
      ...(audioFormat !== undefined ? { audioFormat } : {}),
      ...(proxy ? { proxy } : {}),
    };
  } catch {
    throw new VideoHostFailure("playback");
  }
}
