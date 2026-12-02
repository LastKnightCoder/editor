import type { AudioRef, JsonValue } from "@tau/plugins";

/** 宿主在音频元数据中占用的键，其余字段属于提供方插件的引用。 */
const RESERVED_KEYS = new Set(["type", "title", "cover"]);

/** 在线音频元数据：type 为提供方插件 ID，引用字段由插件解释。 */
export interface OnlineAudioMetaInfo {
  type: string;
  title?: string;
  cover?: string;
  [key: string]: unknown;
}

export const isOnlineAudioMeta = (meta: unknown): meta is OnlineAudioMetaInfo =>
  !!meta &&
  typeof meta === "object" &&
  typeof (meta as { type?: unknown }).type === "string" &&
  !!(meta as { type: string }).type;

export function onlineAudioRef(meta: Record<string, unknown>): AudioRef {
  const ref: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(meta))
    if (!RESERVED_KEYS.has(key) && value !== undefined) ref[key] = value as JsonValue;
  return ref;
}

export function buildOnlineAudioMeta(
  providerId: string,
  ref: AudioRef,
  title?: string,
  cover?: string
): OnlineAudioMetaInfo {
  return {
    ...onlineAudioRef(ref),
    type: providerId,
    ...(title ? { title } : {}),
    ...(cover ? { cover } : {}),
  };
}
