import type { ComponentType } from "react";
import type { Disposable, JsonValue, PluginContext } from "./contract";
import type { PluginIcon } from "./icons";
import type { VideoCaptions } from "./video";

/**
 * 插件私有的音频引用，宿主原样写入文档与数据库；必须可长期保存，不放会过期的直链。
 * 宿主在元数据中占用 type / title / cover 三个键，引用不得使用。
 */
export type AudioRef = { readonly [key: string]: JsonValue };

/** 选音器交回给宿主的单条音频；宿主据此写入项目树 / 媒体库 / 编辑器 / 白板。 */
export interface SelectedAudioItem {
  title: string;
  cover?: string;
  /** 可选节目名、作者等来源说明。 */
  author?: string;
  /** 可选原页面链接（供原链接记录与回退展示；纯私有网盘文件可省略）。 */
  url?: string;
  /** 插件私有的可持久化引用（不得包含会过期的直链）。 */
  ref: AudioRef;
}

/** 选音器确认提交的完整结果。 */
export interface AudioPickerSelection {
  /** 至少一项；当 multiple 为 false 时只允许提交一项。 */
  items: readonly SelectedAudioItem[];
  /** 可选分组标题（如播客节目名、专辑名、文件夹名；项目树批量添加时作为父文档标题）。 */
  groupTitle?: string;
}

export type AudioPickerSize = "md" | "lg";

/**
 * 宿主传给插件选音组件的上下文。
 * 选音方式（粘贴链接、专辑多选、目录浏览、搜索、原地登录等）完全由插件自主决定。
 */
export interface AudioPickerProps {
  readonly context: PluginContext;
  /** 当前已保存的本插件音频配置（如账号凭据、代理地址）。 */
  readonly config: JsonValue;
  /** 允许插件在选音界面内原地完成登录或配置更新并持久化。 */
  readonly saveConfig?: (next: JsonValue) => Promise<void>;
  /** 跳转到「设置 › 插件 › 本插件设置」。 */
  openSettings(): void;
  /** 当前入口是否允许多选（项目树 / 媒体库 / 编辑器为 true，白板为 false）。 */
  readonly multiple: boolean;
  /** 若调用入口已有预填链接（如媒体库远程链接输入框），顺带传入作为初始值。 */
  readonly initialUrl?: string;
  /** 是否嵌在外部弹窗页签中，供插件决定是否渲染取消按钮。 */
  readonly embedded?: boolean;
  /** 锁定外层弹窗防误关（如正在批量解析或登录中）。 */
  setLocked?(locked: boolean): void;
  /** 提交选定音频交由宿主写入；宿主写入失败时 reject，插件保留当前状态。 */
  onConfirm(selection: AudioPickerSelection): void | Promise<void>;
  onCancel(): void;
}

/** 播放源：支持普通直链、附带请求头或签名过期时间的流式代理，以及交给宿主解析下载的 extract 源。 */
export interface AudioPlayback {
  kind?: "stream" | "extract";
  url: string;
  /** stream 源的请求头，不写入文档或缓存索引。 */
  headers?: Record<string, string>;
  /** stream 源的 MIME 类型提示，如 "audio/mpeg"、"audio/mp4"。 */
  mimeType?: string;
  /** stream 源的签名过期时间（Unix 毫秒），到期或鉴权失败时宿主刷新。 */
  expiresAt?: number;
  /** extract 源的单个音频格式 ID，不接受格式选择表达式。 */
  audioFormat?: string;
  /** extract 源的 HTTP(S) 或 SOCKS5 代理地址。 */
  proxy?: string;
}

/** 播放与字幕实例（纯数据，跨窗口共享）。 */
export interface AudioInstance {
  /** 每次播放或缓存前调用，可返回临时直链/代理流或 extract 描述。 */
  getPlayback(ref: AudioRef, signal: AbortSignal): Promise<AudioPlayback>;
  /** 读取平台字幕；无字幕返回 null。不提供此能力时可省略，用户仍可手动转录。 */
  getCaptions?(ref: AudioRef, signal: AbortSignal): Promise<VideoCaptions | null>;
  /** 可选：供无界面场景同步识别网页链接是否属于本提供方，不发网络请求。 */
  matches?(url: string): boolean;
  /** 可选：供无界面场景按链接解析单条音频。 */
  resolveUrl?(url: string, signal: AbortSignal): Promise<SelectedAudioItem>;
}

export interface AudioProviderDefinition {
  id: string;
  name: string;
  /** 可选菜单图标；省略时宿主使用默认音频图标。 */
  icon?: PluginIcon;
  /** 选音组件：宿主在各音频入口列出本来源，点击后挂载此组件并接收 onConfirm 结果。 */
  picker: ComponentType<AudioPickerProps>;
  /** 可选弹窗外框宽度偏好（默认 "md"；目录浏览 / 列表型可用 "lg"）。 */
  pickerSize?: AudioPickerSize;
  /** 按当前插件配置同步创建播放实例，不发网络请求。 */
  create(config: JsonValue): AudioInstance;
}

export interface PluginAudio {
  register(definition: AudioProviderDefinition): Disposable;
}
