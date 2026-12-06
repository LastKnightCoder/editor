import { VideoHostFailure } from "../../../shared/video-host-failure";
import type {
  JsonValue,
  VideoInstance,
  VideoPlaybackSource,
  VideoProviderDefinition,
  ResolvedVideo,
  VideoList,
  VideoRef,
  VideoCaptions,
} from "@tau/plugins";
import { copyJson } from "@tau/plugins/host";
import { MediaProviderRegistry } from "./media-provider-registry";
import type { VideoRendererRequest, VideoRendererResults } from "../../../shared/video-renderer";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const optionalText = (value: unknown) => (typeof value === "string" && value ? value : undefined);

const LIST_LIMIT = 500;

/** 列表只是附加能力：结构不合法时整个丢弃，单个视频照常可用。 */
function validateList(value: unknown): VideoList | undefined {
  if (!isRecord(value) || typeof value.title !== "string" || typeof value.label !== "string")
    return undefined;
  if (!Array.isArray(value.items)) return undefined;
  const items = Array.from(value.items.slice(0, LIST_LIMIT), item => {
    if (!isRecord(item) || typeof item.title !== "string" || typeof item.url !== "string")
      return null;
    const cover = optionalText(item.cover);
    const duration =
      typeof item.duration === "number" && Number.isFinite(item.duration) && item.duration > 0
        ? item.duration
        : undefined;
    return {
      title: item.title,
      url: item.url,
      ...(cover ? { cover } : {}),
      ...(duration !== undefined ? { duration } : {}),
    };
  });
  if (!items.length || items.some(item => item === null)) return undefined;
  const current = Number.isInteger(value.current) ? (value.current as number) : -1;
  return {
    title: value.title,
    label: value.label,
    items: items as VideoList["items"],
    ...(current >= 0 && current < items.length ? { current } : {}),
  };
}

/** 逐字段归一插件结果：可选字段允许缺省或为 undefined，引用须为纯 JSON。 */
function validateResolved(value: ResolvedVideo): ResolvedVideo {
  if (!isRecord(value) || typeof value.title !== "string") throw new VideoHostFailure("resolved");
  if (!Array.isArray(value.variants) || value.variants.length === 0)
    throw new VideoHostFailure("variants");
  const variants = value.variants.map(variant => {
    if (!isRecord(variant) || typeof variant.label !== "string" || !isRecord(variant.ref))
      throw new VideoHostFailure("variant");
    const hint = optionalText(variant.hint);
    return {
      label: variant.label,
      ...(hint ? { hint } : {}),
      ref: copyJson(variant.ref as JsonValue) as VideoRef,
    };
  });
  const cover = optionalText(value.cover);
  const index = Number.isInteger(value.defaultVariant) ? value.defaultVariant : undefined;
  const list = validateList(value.list);
  return {
    title: value.title,
    ...(cover ? { cover } : {}),
    ...(list ? { list } : {}),
    variants,
    ...(index !== undefined && index >= 0 && index < variants.length
      ? { defaultVariant: index }
      : {}),
  };
}

const isStream = (value: unknown): value is { url: string; headers?: Record<string, string> } =>
  isRecord(value) && typeof value.url === "string";

const stream = (value: { url: string; headers?: Record<string, string> }) => ({
  url: value.url,
  ...(isRecord(value.headers)
    ? {
        headers: Object.fromEntries(
          Object.entries(value.headers).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string"
          )
        ),
      }
    : {}),
});

const isHttpStream = (
  value: unknown
): value is { url: string; headers?: Record<string, string> } => {
  if (!isStream(value)) return false;
  try {
    const { protocol } = new URL(value.url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

const optionalExpiresAt = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

function validatePlayback(value: VideoPlaybackSource): VideoPlaybackSource {
  if (isRecord(value) && value.kind === "file" && isStream(value.stream))
    return { kind: "file", stream: stream(value.stream) };
  if (isRecord(value) && value.kind === "split" && isStream(value.video) && isStream(value.audio))
    return {
      kind: "split",
      video: stream(value.video),
      audio: stream(value.audio),
    };
  if (isRecord(value) && value.kind === "extract" && typeof value.url === "string") {
    const videoFormat = optionalText(value.videoFormat);
    const audioFormat = optionalText(value.audioFormat);
    const proxy = optionalText(value.proxy);
    return {
      kind: "extract",
      url: value.url,
      ...(videoFormat ? { videoFormat } : {}),
      ...(audioFormat ? { audioFormat } : {}),
      ...(proxy ? { proxy } : {}),
    };
  }
  if (isRecord(value) && value.kind === "stream" && isHttpStream(value.stream)) {
    const mimeType = optionalText(value.mimeType);
    const expiresAt = optionalExpiresAt(value.expiresAt);
    return {
      kind: "stream",
      stream: stream(value.stream),
      ...(mimeType ? { mimeType } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    };
  }
  if (isRecord(value) && value.kind === "hls" && isHttpStream(value.stream)) {
    const expiresAt = optionalExpiresAt(value.expiresAt);
    return {
      kind: "hls",
      stream: stream(value.stream),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    };
  }
  throw new VideoHostFailure("playback");
}

function validateCaptions(value: VideoCaptions | null): VideoCaptions | null {
  if (value === null) return null;
  if (!isRecord(value) || !Array.isArray(value.segments)) throw new VideoHostFailure("captions");
  const segments = value.segments
    .map(segment => {
      if (
        !isRecord(segment) ||
        typeof segment.text !== "string" ||
        typeof segment.start !== "number" ||
        typeof segment.end !== "number" ||
        !Number.isFinite(segment.start) ||
        !Number.isFinite(segment.end) ||
        segment.start < 0 ||
        segment.end <= segment.start
      )
        throw new VideoHostFailure("captionTime");
      return {
        text: segment.text.trim(),
        start: segment.start,
        end: segment.end,
      };
    })
    .filter(segment => segment.text)
    .sort((a, b) => a.start - b.start);
  if (!segments.length) return null;
  const language = optionalText(value.language);
  return { ...(language ? { language } : {}), segments };
}

/** 视频提供方只在主窗口渲染进程执行，每次调用按当前插件配置创建实例。 */
export class RendererVideoRegistry extends MediaProviderRegistry<
  VideoProviderDefinition,
  VideoInstance
> {
  constructor(private readonly readConfig: (pluginId: string) => JsonValue) {
    super("视频");
  }

  protected create(pluginId: string, definition: VideoProviderDefinition) {
    return definition.create(copyJson(this.readConfig(pluginId) ?? {}));
  }

  async execute<K extends VideoRendererRequest["kind"]>(
    request: Extract<VideoRendererRequest, { kind: K }>,
    signal?: AbortSignal
  ): Promise<VideoRendererResults[K]>;
  async execute(request: VideoRendererRequest, signal?: AbortSignal): Promise<unknown> {
    switch (request.kind) {
      case "match":
        return this.match(request.url, request.pluginId);
      case "resolve":
        return validateResolved(
          await this.run(request.pluginId, signal, (instance, scoped) =>
            instance.resolve(request.url, scoped)
          )
        );
      case "cacheKey": {
        const key = await this.run(request.pluginId, signal, instance =>
          instance.cacheKey(copyJson(request.ref) as VideoRef)
        );
        if (typeof key !== "string" || !key) throw new VideoHostFailure("cacheKey");
        return key;
      }
      case "playback":
        return validatePlayback(
          await this.run(request.pluginId, signal, (instance, scoped) =>
            instance.getPlayback(copyJson(request.ref) as VideoRef, scoped)
          )
        );
      case "captions":
        return validateCaptions(
          await this.run(
            request.pluginId,
            signal,
            (instance, scoped) =>
              instance.getCaptions?.(copyJson(request.ref) as VideoRef, scoped) ?? null
          )
        );
    }
  }
}
