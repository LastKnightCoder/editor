import type { Descendant } from "slate";

export interface AudioElement {
  type: "audio";
  src: string;
  /** 播放卡标题，上传时默认取文件名 */
  title?: string;
  uploading?: boolean;
  /** 上传占位期间用于跨编辑定位的稳定标识 */
  uuid?: string;
  isFromGenerate?: boolean;
  audioText?: string;
  /** 音频插件提供的音频：type 为提供方插件 ID，其余字段由提供方解释，编辑器只透传 */
  metaInfo?: { type?: string } & Record<string, unknown>;
  children: Descendant[];
}
