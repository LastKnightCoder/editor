import { VideoHostFailure } from "../../../shared/video-host-failure";
import type {
  AudioInstance,
  AudioPickerSelection,
  AudioPlayback,
  AudioProviderDefinition,
  AudioRef,
  JsonValue,
  SelectedAudioItem,
} from "@tau/plugins";
import { copyJson } from "@tau/plugins/host";
import { MediaProviderRegistry } from "./media-provider-registry";
import { validateCaptions } from "./video-registry";
import { validateAudioExtractSource } from "../../../shared/audio-extract";
import type { AudioRendererRequest, AudioRendererResults } from "../../../shared/audio-renderer";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const optionalText = (value: unknown) => (typeof value === "string" && value ? value : undefined);

const optionalExpiresAt = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

const SELECTION_LIMIT = 500;

function validateSelectedItem(item: unknown): SelectedAudioItem {
  if (!isRecord(item) || typeof item.title !== "string" || !isRecord(item.ref))
    throw new VideoHostFailure("audioResolved");
  const cover = optionalText(item.cover);
  const author = optionalText(item.author);
  const url = optionalText(item.url);
  return {
    title: item.title.trim(),
    ...(cover ? { cover } : {}),
    ...(author ? { author } : {}),
    ...(url ? { url } : {}),
    ref: copyJson(item.ref as JsonValue) as AudioRef,
  };
}

/** 校验并深拷贝插件选音器提交的音频列表；单选入口只取第一项。 */
export function validateAudioPickerSelection(
  value: unknown,
  multiple: boolean
): AudioPickerSelection {
  if (!isRecord(value) || !Array.isArray(value.items) || value.items.length === 0)
    throw new VideoHostFailure("audioResolved");
  const rawItems = multiple ? value.items.slice(0, SELECTION_LIMIT) : value.items.slice(0, 1);
  const items = rawItems.map(validateSelectedItem);
  const groupTitle = optionalText(value.groupTitle)?.trim() || undefined;
  return {
    items,
    ...(groupTitle ? { groupTitle } : {}),
  };
}

function validatePlayback(value: AudioPlayback): AudioPlayback {
  if (!isRecord(value) || typeof value.url !== "string") throw new VideoHostFailure("playback");
  try {
    if (!/^https?:$/.test(new URL(value.url).protocol)) throw new Error();
  } catch {
    throw new VideoHostFailure("playback");
  }
  if (value.kind === "extract") {
    return validateAudioExtractSource(value);
  }
  if (value.kind !== undefined && value.kind !== "stream") throw new VideoHostFailure("playback");
  const headers = isRecord(value.headers)
    ? Object.fromEntries(
        Object.entries(value.headers).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
      )
    : undefined;
  const mimeType = optionalText(value.mimeType);
  const expiresAt = optionalExpiresAt(value.expiresAt);
  return {
    ...(value.kind === "stream" ? { kind: "stream" as const } : {}),
    url: value.url,
    ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}

/** 音频提供方只在主窗口渲染进程执行，每次调用按当前配置新建实例。 */
export class RendererAudioRegistry extends MediaProviderRegistry<
  AudioProviderDefinition,
  AudioInstance
> {
  constructor(private readonly readConfig: (pluginId: string) => JsonValue) {
    super("音频");
  }

  protected create(pluginId: string, definition: AudioProviderDefinition) {
    return definition.create(copyJson(this.readConfig(pluginId) ?? {}));
  }

  async execute<K extends AudioRendererRequest["kind"]>(
    request: Extract<AudioRendererRequest, { kind: K }>,
    signal?: AbortSignal
  ): Promise<AudioRendererResults[K]>;
  async execute(request: AudioRendererRequest, signal?: AbortSignal): Promise<unknown> {
    switch (request.kind) {
      case "match":
        return this.match(request.url, request.pluginId);
      case "resolveUrl":
        return validateSelectedItem(
          await this.run(request.pluginId, signal, (instance, scoped) => {
            if (!instance.resolveUrl) throw new VideoHostFailure("audioResolved");
            return instance.resolveUrl(request.url, scoped);
          })
        );
      case "playback":
        return validatePlayback(
          await this.run(request.pluginId, signal, (instance, scoped) =>
            instance.getPlayback(copyJson(request.ref) as AudioRef, scoped)
          )
        );
      case "captions":
        return validateCaptions(
          await this.run(
            request.pluginId,
            signal,
            (instance, scoped) =>
              instance.getCaptions?.(copyJson(request.ref) as AudioRef, scoped) ?? null
          )
        );
    }
  }
}
