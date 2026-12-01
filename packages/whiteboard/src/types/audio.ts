import { CommonElement } from "../plugins/CommonPlugin";

export interface AudioElement extends CommonElement {
  src: string;
  duration?: number; // Audio duration in seconds
  title?: string; // Optional display title
  isFromTTS?: boolean; // Whether generated from text-to-speech
  ttsText?: string; // Original text for TTS-generated audio
  /** 音频插件提供的音频：type 为宿主音频提供方 ID，其余字段由提供方解释，白板只透传；此时 src 是来源页面链接。 */
  metaInfo?: OnlineAudioMeta;
}

export interface OnlineAudioMeta {
  type: string;
  title?: string;
  [key: string]: unknown;
}
