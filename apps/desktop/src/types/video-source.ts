/**
 * 视频来源：正文里的时间戳与截图指向的视频（video_notes 的稳定身份），主进程与渲染端共用。
 */

import {
  isContentEntityReference,
  type ContentEntityReference,
} from "@tau/db-schema/content-identities";
import type { EntityRef } from "@/entity/ref";
import type { VideoMetaInfo } from "./video-note";

/** 时间点的来源：视频笔记，或音频笔记（同一套时间戳节点与定位） */
export type VideoSourceRef = ContentEntityReference & { kind: "video-note" | "audio-note" };

export const isAudioSourceRef = (source: VideoSourceRef) => source.kind === "audio-note";

/** 插入时的快照：来源删除后仍能显示名字、访问原链接；本地文件不存路径 */
export interface VideoOrigin {
  title: string;
  url?: string;
}

export type VideoSourcePlace =
  | { kind: "project"; projectId: number; itemId: number }
  | { kind: "whiteboard"; boardId: number; pageId?: number; elementId?: string };

export type VideoSourceStatus =
  | { state: "deleted" }
  | {
      state: "available";
      /** 音频笔记的来源（不填为视频）；videoNoteId 即音频笔记 ID */
      media?: "audio";
      videoNoteId: number;
      title: string;
      metaInfo: VideoMetaInfo;
      /** 本地视频的文件已不在原路径 */
      localMissing: boolean;
      place: VideoSourcePlace | null;
      notes?: { id: number; contentId: number }[];
    };

export interface VideoSourceUsage {
  /** 也被卡片、文章或项目文档持有的笔记数 */
  sharedNotes: number;
  /** 引用这个视频的其他文档数 */
  references: number;
}

export interface VideoNoteSharing {
  holders: { ref: EntityRef; title: string; meta: string }[];
}

export interface VideoDeleteTarget {
  kind: "content" | "video" | "project-item" | "whiteboard" | "whiteboard-page";
  id: number;
  videoIds?: number[];
}
export interface VideoDeleteImpact {
  retainedContents: number;
  sharedNotes: number;
  references: number;
}

export const videoSourceKey = (source: ContentEntityReference) =>
  `${source.sourceId}:${source.entityId}`;

export const isVideoSourceRef = (value: unknown): value is VideoSourceRef =>
  isContentEntityReference(value) && (value.kind === "video-note" || value.kind === "audio-note");
