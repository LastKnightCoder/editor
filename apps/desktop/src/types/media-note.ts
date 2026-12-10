import type { AudioMetaInfo } from "./audio-note";
import type { TranscriptSegment, VideoMetaInfo } from "./video-note";

export interface SpeakerAssignmentsUpdate {
  id: number;
  expectedSegments: TranscriptSegment[];
  expectedSpeakers: Record<string, string>;
  speakerIds: Array<string | null>;
  speakers?: Record<string, string>;
}

export interface TranscriptSegmentUpdate {
  id: number;
  expectedSegments: TranscriptSegment[];
  segmentIndex: number;
  text: string;
}

export type MediaNoteKind = "video" | "audio";
export type MediaWatchStatus = "unwatched" | "watching" | "done" | "archived";
export type MediaSourceKind = "local" | "remote" | "plugin" | "recording";
export type MediaTranscriptStatus = "none" | "ready";

export interface MediaNoteRef {
  kind: MediaNoteKind;
  id: number;
}

export interface MediaLinkedProject {
  id: number;
  title: string;
  itemId: number;
}

export interface MediaNoteEntry {
  key: string;
  kind: MediaNoteKind;
  id: number;
  title: string;
  author: string;
  venue: string;
  memo: string;
  tags: string[];
  watchStatus: MediaWatchStatus;
  prevWatchStatus: Exclude<MediaWatchStatus, "archived">;
  durationMs: number | null;
  lastPositionMs: number;
  lastOpenTime: number | null;
  createTime: number;
  updateTime: number;
  sourceKind: MediaSourceKind;
  sourceLabel: string;
  sourcePath: string;
  sourceMissing: boolean;
  coverPath: string;
  coverRevision?: string;
  contentHash: string;
  transcriptStatus: MediaTranscriptStatus;
  noteCount: number;
  speakers: string[];
  linkedProjects: MediaLinkedProject[];
  metaInfo: VideoMetaInfo | AudioMetaInfo;
}

export interface MediaNoteListResponse {
  items: MediaNoteEntry[];
  projects: Array<{ id: number; title: string }>;
}

export interface MediaNoteMetaPatch {
  title?: string;
  tags?: string[];
  watchStatus?: MediaWatchStatus;
  author?: string;
  venue?: string;
  memo?: string;
  durationMs?: number | null;
  coverPath?: string;
  contentHash?: string;
}

export interface MediaNoteBatchUpdate {
  refs: MediaNoteRef[];
  addTags?: string[];
  removeTags?: string[];
  watchStatus?: MediaWatchStatus | "unarchive";
}

export interface MediaNoteDeleteImpact {
  linkedProjects: Array<{ id: number; title: string }>;
  noteCount: number;
  sharedNotes: number;
  references: number;
  collaborativeNotes: number;
}

export interface MediaProgressPayload {
  kind: MediaNoteKind;
  id: number;
  positionMs: number;
  durationMs?: number | null;
  allowAutoComplete?: boolean;
}

export interface MediaProgressResult extends MediaNoteRef {
  durationMs: number | null;
  lastOpenTime: number;
  watchStatus: MediaWatchStatus;
  autoCompleted: boolean;
  lastPositionMs: number;
}

export interface MediaCreatePayload {
  kind: MediaNoteKind;
  metaInfo: VideoMetaInfo | AudioMetaInfo;
  title?: string;
  tags?: string[];
  author?: string;
  venue?: string;
  memo?: string;
  durationMs?: number | null;
  contentHash?: string;
}

export interface MediaCreateResult extends MediaNoteEntry {
  created: boolean;
}

export interface MediaTranscriptSave extends MediaNoteRef {
  expectedUpdateTime: number;
  expectedSource: string;
  expectedContentHash: string;
  transcript: string;
  transcriptSegments: TranscriptSegment[];
  transcriptWordSegments?: TranscriptSegment[];
}

export interface MediaCoverSave {
  id: number;
  image: Uint8Array;
  expectedSourcePath: string;
  expectedContentHash: string;
  durationMs?: number | null;
}

export interface MediaFolderScanResult {
  items: MediaFolderScanEntry[];
  cursor?: string;
  skipped: number;
}

export interface MediaFolderScanEntry {
  filePath: string;
  fileName: string;
  kind: MediaNoteKind;
  relativeDir: string;
  mappedTags: string[];
  contentHash: string;
  duplicate: boolean;
}
