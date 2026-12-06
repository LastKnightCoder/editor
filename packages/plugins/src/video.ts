import type { Disposable, JsonValue } from "./contract";

/**
 * 插件私有的视频引用，宿主原样写入文档与数据库；必须可长期保存，不放会过期的直链。
 * 宿主在元数据中占用 type / title / thumbnail 三个键，引用不得使用。
 */
export type VideoRef = { readonly [key: string]: JsonValue };

export interface VideoStream {
  url: string;
  /** 宿主请求时附带的请求头（如 Referer、Cookie），不写入文档或缓存索引；流式会话仅发往播放源同源地址。 */
  headers?: Record<string, string>;
}

/** 播放源描述：插件只说明流在哪里，下载、合并、缓存与播放由宿主完成。 */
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
  /** 渐进式公网 HTTP(S) Range 流：宿主经本机流式代理透传 Range 与同源请求头，直接在线播放不落盘。 */
  | {
      kind: "stream";
      stream: VideoStream;
      /** 可选容器/MIME 提示，如 "video/mp4"、"video/webm"。 */
      mimeType?: string;
      /** 可选签名过期时间戳（Unix 毫秒）；到期或上游鉴权失败时宿主静默刷新。 */
      expiresAt?: number;
    }
  /** 公网 HTTP(S) HLS 流（.m3u8）：宿主改写清单并代理分片，同源请求注入 headers，播放器按需加载 hls.js。 */
  | {
      kind: "hls";
      stream: VideoStream;
      /** 可选签名过期时间戳（Unix 毫秒）；到期或上游鉴权失败时宿主静默刷新。 */
      expiresAt?: number;
    };

export interface VideoVariant {
  label: string;
  hint?: string;
  ref: VideoRef;
}

export interface VideoListItem {
  title: string;
  cover?: string;
  /** 时长（秒），仅用于列表展示。 */
  duration?: number;
  /** 宿主批量添加时逐个交给 resolve 的地址。 */
  url: string;
}

/** 链接所属或指向的一组视频（合集、分 P 等），用户可从中勾选多个一次添加。 */
export interface VideoList {
  title: string;
  /** 列表种类的界面叫法，如「合集」「分 P」。 */
  label: string;
  items: readonly VideoListItem[];
  /** 链接正好是其中一项时给出下标；省略表示链接指向列表本身，宿主直接让用户勾选。 */
  current?: number;
}

export interface ResolvedVideo {
  title: string;
  cover?: string;
  /** 可选清晰度等变体，至少一项；用户选中项的 ref 被保存。 */
  variants: readonly VideoVariant[];
  defaultVariant?: number;
  /** 可选；链接属于或指向一组视频时给出，宿主据此提供批量添加。 */
  list?: VideoList;
}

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

export interface VideoInstance {
  /** 同步识别链接是否属于本提供方，不发网络请求。 */
  matches(url: string): boolean;
  resolve(url: string, signal: AbortSignal): Promise<ResolvedVideo>;
  /** 稳定的缓存身份（应包含清晰度）；已缓存时宿主不再调用 getPlayback。 */
  cacheKey(ref: VideoRef): string;
  getPlayback(ref: VideoRef, signal: AbortSignal): Promise<VideoPlaybackSource>;
  /** 读取平台字幕；无字幕返回 null。不提供此能力时可省略，用户仍可手动转录。 */
  getCaptions?(ref: VideoRef, signal: AbortSignal): Promise<VideoCaptions | null>;
}

export interface VideoProviderDefinition {
  id: string;
  name: string;
  /** 按当前插件配置同步创建实例，不发网络请求。 */
  create(config: JsonValue): VideoInstance;
}

export interface PluginVideo {
  register(definition: VideoProviderDefinition): Disposable;
}
