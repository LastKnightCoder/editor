import type { VideoHostResponse } from "./video-host-failure";
import type { MediaProgressSemantic } from "./media-progress";
import type { ResolvedVideo, VideoPlaybackSource, VideoRef, VideoCaptions } from "@tau/plugins";

/** 在线视频提供方请求：主窗口渲染宿主按当前设置创建插件实例后执行。 */
export type VideoRendererRequest =
  /** 返回识别该链接的提供方 ID；指定 pluginId 时只检查该提供方。 */
  | { kind: "match"; url: string; pluginId?: string }
  | { kind: "resolve"; pluginId: string; url: string }
  | { kind: "cacheKey"; pluginId: string; ref: VideoRef }
  | { kind: "playback"; pluginId: string; ref: VideoRef }
  | { kind: "captions"; pluginId: string; ref: VideoRef };

export interface VideoRendererResults {
  match: string | null;
  resolve: ResolvedVideo;
  cacheKey: string;
  playback: VideoPlaybackSource;
  captions: VideoCaptions | null;
}

export interface VideoProviderInfo {
  id: string;
  name: string;
}

/** ready 为 false 时主窗口插件尚未完成首次激活，缺少提供方不代表未安装。 */
export interface VideoProvidersState {
  ready: boolean;
  providers: VideoProviderInfo[];
}

export interface VideoRendererMessage {
  requestId: string;
  hostSession: string;
  request: VideoRendererRequest;
}

export interface VideoRendererReply {
  requestId: string;
  hostSession: string;
  response: VideoHostResponse<unknown>;
}

/** 在线视频缓存进度，音视频分流下载时分别给出两路字节数。 */
export interface OnlineVideoCacheProgress extends MediaProgressSemantic {
  requestId: string;
  stage: "downloading" | "merging" | "completed";
  message?: string;
  percent?: number;
  downloaded?: number;
  total?: number;
  videoDownloaded?: number;
  videoTotal?: number;
  audioDownloaded?: number;
  audioTotal?: number;
}

export interface OnlineVideoCacheResult {
  localPath: string;
  fileSize: number;
  cached: boolean;
}

/** 播放取源结果：已缓存或下载型源返回本地路径，流式源返回本机代理地址与会话 ID。 */
export type OnlineVideoPlaybackResult =
  | { mode: "local"; localPath: string; fileSize: number; cached: boolean }
  | { mode: "stream" | "hls"; url: string; sessionId: string };

/** 转录/索引等需要本地媒体的结果：缓存型给视频文件，流式源按需仅提取音频文件。 */
export type OnlineVideoMediaResult = {
  localPath: string;
  mediaKind: "video" | "audio";
} & ({ temporary?: false } | { temporary: true; temporaryId: string });

/** 远程公开视频直链流式会话结果。 */
export interface RemoteVideoStreamResult {
  mode: "stream" | "hls";
  url: string;
  sessionId: string;
}
