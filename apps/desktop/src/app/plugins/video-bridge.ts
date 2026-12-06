import type { JsonValue } from "@tau/plugins";
import useSettingStore from "@/stores/useSettingStore";
import { RendererVideoRegistry } from "./video-registry";
import { RendererAudioRegistry } from "./audio-registry";
import { connectMediaRenderer } from "./media-bridge";

export const rendererVideoRegistry = new RendererVideoRegistry(
  pluginId =>
    (useSettingStore.getState().setting.onlineVideo?.configurations?.[pluginId] ?? {}) as JsonValue
);

export const rendererAudioRegistry = new RendererAudioRegistry(
  pluginId =>
    (useSettingStore.getState().setting.onlineAudio?.configurations?.[pluginId] ?? {}) as JsonValue
);

export const connectVideoRenderer = () => connectMediaRenderer("video", rendererVideoRegistry);
export const connectAudioRenderer = () => connectMediaRenderer("audio", rendererAudioRegistry);
