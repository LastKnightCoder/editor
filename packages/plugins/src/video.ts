import type { ComponentType } from "react";
import type { Disposable, JsonValue, PluginContext } from "./contract";
import type { PluginIcon } from "./icons";

/**
 * 插件私有的视频引用，宿主原样写入文档与数据库；必须可长期保存，不放会过期的直链。
 * 宿主在元数据中占用 type / title / thumbnail 三个键，引用不得使用。
 */
export type VideoRef = { readonly [key: string]: JsonValue };

export interface VideoStream {
  url: string;
  /** 宿主下载或流式代理时附带的请求头（如 Referer、Cookie），不写入文档或缓存索引。 */
  headers?: Record<string, string>;
}

/** 播放源描述：插件只说明流在哪里，下载、合并、缓存与流式播放由宿主完成。 */
export type VideoPlaybackSource =
  | { kind: "file"; stream: VideoStream }
  | { kind: "split"; video: VideoStream; audio: VideoStream }
  | {
      kind: "extract";
      /** 交给宿主视频解析服务的页面地址。 */
      url: string;
      videoFormat?: string;
      audioFormat?: string;
      proxy?: string;
    }
  /** 渐进式 HTTP Range 流：宿主经本机流式代理透传 Range 与请求头，直接在线播放不落盘。 */
  | {
      kind: "stream";
      stream: VideoStream;
      /** 可选容器/MIME 提示，如 "video/mp4"、"video/webm"。 */
      mimeType?: string;
      /** 可选签名过期时间戳（Unix 毫秒）；到期或上游鉴权失败时宿主静默刷新。 */
      expiresAt?: number;
    }
  /** HLS 流（.m3u8）：宿主经本机代理改写清单与分片并注入请求头，播放器按需加载 hls.js 播放。 */
  | {
      kind: "hls";
      stream: VideoStream;
      /** 可选签名过期时间戳（Unix 毫秒）；到期或上游鉴权失败时宿主静默刷新。 */
      expiresAt?: number;
    };

export interface VideoCaptionSegment {
  text: string;
  /** 相对于视频起点的毫秒时间戳。 */
  start: number;
  end: number;
}

export interface VideoCaptions {
  language?: string;
  segments: readonly VideoCaptionSegment[];
}

/** 选片器交回给宿主的单个视频；宿主据此写入项目树 / 媒体库 / 编辑器 / 白板 / Notebook。 */
export interface SelectedVideoItem {
  title: string;
  cover?: string;
  /** 可选原页面链接（供原链接记录与回退展示；纯私有网盘文件可省略）。 */
  url?: string;
  /** 插件私有的可持久化引用（不得包含会过期的直链）。 */
  ref: VideoRef;
}

/** 选片器确认提交的完整结果。 */
export interface VideoPickerSelection {
  /** 至少一项；当 multiple 为 false 时只允许提交一项。 */
  items: readonly SelectedVideoItem[];
  /** 可选分组标题（如合集名、分 P 标题、文件夹名；项目树批量添加时作为父文档标题）。 */
  groupTitle?: string;
}

export type VideoPickerSize = "md" | "lg";

/**
 * 宿主传给插件选片组件的上下文。
 * 选片方式（粘贴链接、合集多选、目录浏览、搜索、原地扫码登录等）完全由插件自主决定。
 */
export interface VideoPickerProps {
  readonly context: PluginContext;
  /** 当前已保存的本插件视频配置（如账号凭据、代理地址）。 */
  readonly config: JsonValue;
  /** 允许插件在选片界面内原地完成登录或配置更新并持久化。 */
  readonly saveConfig?: (next: JsonValue) => Promise<void>;
  /** 跳转到「设置 › 插件 › 本插件设置」。 */
  openSettings(): void;
  /** 当前入口是否允许多选（项目树 / 媒体库 / 编辑器 / Notebook 为 true，白板为 false）。 */
  readonly multiple: boolean;
  /** 若调用入口已有预填链接（如媒体库远程链接输入框），顺带传入作为初始值。 */
  readonly initialUrl?: string;
  /** 是否嵌在外部弹窗页签中（如 Notebook 添加资料页签），供插件决定是否渲染取消按钮。 */
  readonly embedded?: boolean;
  /** 锁定外层弹窗防误关（如正在批量解析或扫码登录中）。 */
  setLocked?(locked: boolean): void;
  /** 提交选定视频交由宿主写入；宿主写入失败时 reject，插件保留当前状态。 */
  onConfirm(selection: VideoPickerSelection): void | Promise<void>;
  onCancel(): void;
}

/** 播放与字幕实例（纯数据，跨窗口共享）。 */
export interface VideoInstance {
  /** 稳定的缓存身份（应包含清晰度）；已缓存时宿主不再调用 getPlayback。 */
  cacheKey(ref: VideoRef): string;
  getPlayback(ref: VideoRef, signal: AbortSignal): Promise<VideoPlaybackSource>;
  /** 读取平台字幕；无字幕返回 null。不提供此能力时可省略，用户仍可手动转录。 */
  getCaptions?(ref: VideoRef, signal: AbortSignal): Promise<VideoCaptions | null>;
  /** 可选：供浏览器扩展等无界面场景同步识别网页链接是否属于本提供方，不发网络请求。 */
  matches?(url: string): boolean;
  /** 可选：供浏览器扩展等无界面场景按链接解析默认清晰度的单个视频。 */
  resolveUrl?(url: string, signal: AbortSignal): Promise<SelectedVideoItem>;
}

export interface VideoProviderDefinition {
  id: string;
  name: string;
  /** 可选菜单图标；省略时宿主使用默认视频图标。 */
  icon?: PluginIcon;
  /** 选片组件：宿主在各视频入口列出本来源，点击后挂载此组件并接收 onConfirm 结果。 */
  picker: ComponentType<VideoPickerProps>;
  /** 可选弹窗外框宽度偏好（默认 "md"；目录浏览 / 列表型可用 "lg"）。 */
  pickerSize?: VideoPickerSize;
  /** 按当前插件配置同步创建播放与字幕实例，不发网络请求。 */
  create(config: JsonValue): VideoInstance;
}

export interface PluginVideo {
  register(definition: VideoProviderDefinition): Disposable;
}
