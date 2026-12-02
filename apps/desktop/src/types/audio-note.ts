import type { OnlineAudioMetaInfo } from "./online-audio";
import type { TranscriptSegment, VideoNoteInsights } from "./video-note";

/** 电脑上的音频文件，只存路径不拷贝 */
export interface LocalAudioMetaInfo {
  type: "local";
  filePath: string;
}

/** 远程音频地址 */
export interface RemoteAudioMetaInfo {
  type: "remote";
  url: string;
}

/** 在 Tau 里录的音频，文件在资料库资源目录 */
export interface RecordingAudioMetaInfo {
  type: "recording";
  resourcePath: string;
}

/** 以上三种之外的 type 为音频插件 ID，见 OnlineAudioMetaInfo */
export type AudioMetaInfo =
  | LocalAudioMetaInfo
  | RemoteAudioMetaInfo
  | RecordingAudioMetaInfo
  | OnlineAudioMetaInfo;

export const isLocalAudioMeta = (meta: AudioMetaInfo): meta is LocalAudioMetaInfo =>
  meta.type === "local";
export const isRemoteAudioMeta = (meta: AudioMetaInfo): meta is RemoteAudioMetaInfo =>
  meta.type === "remote";
export const isRecordingAudioMeta = (meta: AudioMetaInfo): meta is RecordingAudioMetaInfo =>
  meta.type === "recording";

export interface AudioNote {
  id: number;
  createTime: number;
  updateTime: number;
  metaInfo: AudioMetaInfo;
  /** 首次解码或录音结束时写入 */
  durationMs?: number;
  transcript?: string;
  transcriptSegments?: TranscriptSegment[];
  transcriptWordSegments?: TranscriptSegment[];
  /** 说话人改过的名字，键为转录段上的说话人编号 */
  speakers: Record<string, string>;
  insights?: VideoNoteInsights;
}

export interface AudioNoteItem {
  id: number;
  audioNoteId: number;
  contentId: number;
  title: string;
  createTime: number;
  updateTime: number;
}
