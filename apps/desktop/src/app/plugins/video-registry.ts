import { VideoHostFailure } from "../../../shared/video-host-failure";
import type {
  JsonValue,
  SelectedVideoItem,
  VideoCaptions,
  VideoInstance,
  VideoPickerSelection,
  VideoPlaybackSource,
  VideoProviderDefinition,
  VideoRef,
} from "@tau/plugins";
import { copyJson } from "@tau/plugins/host";
import { MediaProviderRegistry } from "./media-provider-registry";
import type { VideoRendererRequest, VideoRendererResults } from "../../../shared/video-renderer";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const optionalText = (value: unknown) => (typeof value === "string" && value ? value : undefined);

const SELECTION_LIMIT = 500;

function validateSelectedItem(item: unknown): SelectedVideoItem {
  if (!isRecord(item) || typeof item.title !== "string" || !isRecord(item.ref))
    throw new VideoHostFailure("resolved");
  const cover = optionalText(item.cover);
  const url = optionalText(item.url);
  return {
    title: item.title.trim(),
    ...(cover ? { cover } : {}),
    ...(url ? { url } : {}),
    ref: copyJson(item.ref as JsonValue) as VideoRef,
  };
}

/** 校验并深拷贝插件选片器提交的视频列表；单选入口只取第一项。 */
export function validateVideoPickerSelection(
  value: unknown,
  multiple: boolean
): VideoPickerSelection {
  if (!isRecord(value) || !Array.isArray(value.items) || value.items.length === 0)
    throw new VideoHostFailure("resolved");
  const rawItems = multiple ? value.items.slice(0, SELECTION_LIMIT) : value.items.slice(0, 1);
  const items = rawItems.map(validateSelectedItem);
  const groupTitle = optionalText(value.groupTitle)?.trim() || undefined;
  return {
    items,
    ...(groupTitle ? { groupTitle } : {}),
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

export function validateCaptions(value: VideoCaptions | null): VideoCaptions | null {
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
      case "resolveUrl":
        return validateSelectedItem(
          await this.run(request.pluginId, signal, (instance, scoped) => {
            if (!instance.resolveUrl) throw new VideoHostFailure("resolved");
            return instance.resolveUrl(request.url, scoped);
          })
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
