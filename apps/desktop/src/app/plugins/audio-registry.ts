import { VideoHostFailure } from "../../../shared/video-host-failure";
import type {
  AudioInstance,
  AudioPlayback,
  AudioProviderDefinition,
  AudioRef,
  JsonValue,
  ResolvedAudio,
} from "@tau/plugins";
import { copyJson } from "@tau/plugins/host";
import { MediaProviderRegistry } from "./media-provider-registry";
import type { AudioRendererRequest, AudioRendererResults } from "../../../shared/audio-renderer";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const optionalText = (value: unknown) => (typeof value === "string" && value ? value : undefined);

function validateResolved(value: ResolvedAudio): ResolvedAudio {
  if (!isRecord(value) || typeof value.title !== "string" || !isRecord(value.ref))
    throw new VideoHostFailure("audioResolved");
  const cover = optionalText(value.cover);
  const author = optionalText(value.author);
  return {
    title: value.title,
    ...(cover ? { cover } : {}),
    ...(author ? { author } : {}),
    ref: copyJson(value.ref as JsonValue) as AudioRef,
  };
}

function validatePlayback(value: AudioPlayback): AudioPlayback {
  if (!isRecord(value) || typeof value.url !== "string") throw new VideoHostFailure("playback");
  try {
    if (!/^https?:$/.test(new URL(value.url).protocol)) throw new Error();
  } catch {
    throw new VideoHostFailure("playback");
  }
  return { url: value.url };
}

/** 音频提供方只在主窗口渲染进程执行，每次调用新建实例。 */
export class RendererAudioRegistry extends MediaProviderRegistry<
  AudioProviderDefinition,
  AudioInstance
> {
  constructor() {
    super("音频");
  }

  protected create(_pluginId: string, definition: AudioProviderDefinition) {
    return definition.create();
  }

  async execute<K extends AudioRendererRequest["kind"]>(
    request: Extract<AudioRendererRequest, { kind: K }>,
    signal?: AbortSignal
  ): Promise<AudioRendererResults[K]>;
  async execute(request: AudioRendererRequest, signal?: AbortSignal): Promise<unknown> {
    switch (request.kind) {
      case "match":
        return this.match(request.url, request.pluginId);
      case "resolve":
        return validateResolved(
          await this.run(request.pluginId, signal, (instance, scoped) =>
            instance.resolve(request.url, scoped)
          )
        );
      case "playback":
        return validatePlayback(
          await this.run(request.pluginId, signal, (instance, scoped) =>
            instance.getPlayback(copyJson(request.ref) as AudioRef, scoped)
          )
        );
    }
  }
}
