import type { JsonValue } from "@tau/plugins";
import useSettingStore from "@/stores/useSettingStore";
import { RendererVideoRegistry } from "./video-registry";
import { RendererAudioRegistry } from "./audio-registry";
import { connectMediaRenderer } from "./media-bridge";

export const rendererVideoRegistry = new RendererVideoRegistry(
  pluginId =>
    (useSettingStore.getState().setting.onlineVideo?.configurations?.[pluginId] ?? {}) as JsonValue
);

export const rendererAudioRegistry = new RendererAudioRegistry(pluginId => {
  const setting = useSettingStore.getState().setting;
  // 同时提供视频与音频的插件若只注册了视频设置（如登录态、代理），音频侧自动复用
  return (setting.onlineAudio?.configurations?.[pluginId] ??
    setting.onlineVideo?.configurations?.[pluginId] ??
    {}) as JsonValue;
});

export const connectVideoRenderer = () => connectMediaRenderer("video", rendererVideoRegistry);
export const connectAudioRenderer = () => connectMediaRenderer("audio", rendererAudioRegistry);
