import type { Disposable, JsonValue } from "./contract";

/**
 * 插件私有的音频引用，宿主原样写入文档；必须可长期保存，不放会过期的直链。
 * 宿主在元数据中占用 type / title / cover 三个键，引用不得使用。
 */
export type AudioRef = { readonly [key: string]: JsonValue };

export interface ResolvedAudio {
  title: string;
  cover?: string;
  /** 节目名、作者等来源说明，显示在添加预览里。 */
  author?: string;
  ref: AudioRef;
}

/** 播放源：宿主直接交给播放器的地址，不附加请求头。 */
export interface AudioPlayback {
  url: string;
}

export interface AudioInstance {
  /** 同步识别链接是否属于本提供方，不发网络请求。 */
  matches(url: string): boolean;
  resolve(url: string, signal: AbortSignal): Promise<ResolvedAudio>;
  /** 每次播放前调用，可返回临时直链。 */
  getPlayback(ref: AudioRef, signal: AbortSignal): Promise<AudioPlayback>;
}

export interface AudioProviderDefinition {
  id: string;
  name: string;
  /** 同步创建实例，不发网络请求。 */
  create(): AudioInstance;
}

export interface PluginAudio {
  register(definition: AudioProviderDefinition): Disposable;
}
