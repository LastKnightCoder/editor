import type { AudioPlayback, AudioRef, SelectedAudioItem, VideoCaptions } from "@tau/plugins";
import type { VideoProvidersState } from "./video-renderer";
import type { MediaPickerRequest } from "./media-picker";

/** 在线音频提供方请求：主窗口渲染宿主创建插件实例后执行。 */
export type AudioRendererRequest =
  | MediaPickerRequest
  /** 返回识别该链接的提供方 ID；指定 pluginId 时只检查该提供方。 */
  | { kind: "match"; url: string; pluginId?: string }
  | { kind: "resolveUrl"; pluginId: string; url: string }
  | { kind: "playback"; pluginId: string; ref: AudioRef }
  | { kind: "captions"; pluginId: string; ref: AudioRef };

export interface AudioRendererResults {
  picker: boolean;
  match: string | null;
  resolveUrl: SelectedAudioItem;
  playback: AudioPlayback;
  captions: VideoCaptions | null;
}

/** 与视频提供方同形：ready 为 false 时首次激活未完成。 */
export type AudioProvidersState = VideoProvidersState;
