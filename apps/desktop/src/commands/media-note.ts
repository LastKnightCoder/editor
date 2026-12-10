import { invoke } from "@/electron";
import type { BatchDeleteExecutionResult } from "../../shared/batch-deletion";
import type {
  MediaCreatePayload,
  MediaCreateResult,
  MediaCoverSave,
  MediaTranscriptSave,
  MediaFolderScanResult,
  MediaFolderScanEntry,
  MediaNoteBatchUpdate,
  MediaNoteDeleteImpact,
  MediaNoteEntry,
  MediaNoteListResponse,
  MediaNoteMetaPatch,
  MediaNoteRef,
  MediaProgressPayload,
  MediaProgressResult,
  MediaWatchStatus,
} from "@/types/media-note";

export const listMediaNotes = async (): Promise<MediaNoteListResponse> => {
  return await invoke("media-note:list");
};

export const getMediaNoteEntry = async (ref: MediaNoteRef): Promise<MediaNoteEntry | null> => {
  return await invoke("media-note:get", ref);
};

export const patchMediaNoteMeta = async (
  ref: MediaNoteRef,
  patch: MediaNoteMetaPatch
): Promise<MediaNoteEntry> => {
  return await invoke("media-note:patch-meta", { ref, patch });
};

export const batchUpdateMediaNotes = async (
  request: MediaNoteBatchUpdate
): Promise<{ updatedKeys: string[]; skippedKeys: string[] }> => {
  return await invoke("media-note:batch-update", request);
};

export const recordMediaNoteOpen = async (
  ref: MediaNoteRef
): Promise<{ watchStatus: MediaWatchStatus }> => {
  return await invoke("media-note:record-open", ref);
};

export const recordMediaNoteProgress = async (
  payload: MediaProgressPayload
): Promise<MediaProgressResult> => {
  return await invoke("media-note:record-progress", payload);
};

export const renameMediaNoteTag = async (
  from: string,
  to: string
): Promise<{ affected: number }> => {
  return await invoke("media-note:rename-tag", { from, to });
};

export const deleteMediaNoteTag = async (tag: string): Promise<{ affected: number }> => {
  return await invoke("media-note:delete-tag", { tag });
};

export const getMediaNoteDeleteImpact = async (
  refs: MediaNoteRef[]
): Promise<MediaNoteDeleteImpact> => {
  return await invoke("media-note:delete-impact", refs);
};

export const deleteMediaNoteBatch = async (refs: MediaNoteRef[]): Promise<{ deleted: number }> => {
  return await invoke("media-note:delete-batch", refs);
};

export const deleteSelectedMediaNotes = (
  refs: MediaNoteRef[],
  operationId: string
): Promise<BatchDeleteExecutionResult> => invoke("media-note:delete-selected", refs, operationId);

export const linkMediaNotesToProject = async (
  refs: MediaNoteRef[],
  projectId: number,
  parentItemId?: number
): Promise<{ linked: number; skipped: number }> => {
  return await invoke("media-note:link-to-project", { refs, projectId, parentItemId });
};

export const saveMediaNoteTranscriptIfEmpty = (
  payload: MediaTranscriptSave
): Promise<MediaNoteEntry | null> => invoke("media-note:save-transcript-if-empty", payload);

export const relinkMediaNoteLocal = async (
  ref: MediaNoteRef,
  filePath: string
): Promise<MediaNoteEntry> => {
  return await invoke("media-note:relink-local", { ref, filePath });
};

export const createMediaNoteItem = async (
  payload: MediaCreatePayload
): Promise<MediaCreateResult> => {
  return await invoke("media-note:create-item", payload);
};

export const scanMediaNoteFolder = async (
  dirPath: string,
  cursor?: string,
  scanId?: string
): Promise<MediaFolderScanResult> => {
  return await invoke("media-note:scan-folder", { dirPath, cursor, scanId });
};

export const importMediaNoteFolderItems = async (
  items: MediaFolderScanEntry[],
  mapSubdirs: boolean,
  extraTags?: string[]
): Promise<{ imported: number; skipped: number }> => {
  return await invoke("media-note:import-folder-items", { items, mapSubdirs, extraTags });
};

export const saveMediaNoteCover = async (
  payload: MediaCoverSave
): Promise<{ coverPath: string }> => {
  return await invoke("media-note:save-cover", payload);
};

export const cancelMediaNoteFolderScan = async (cursor: string): Promise<void> => {
  await invoke("media-note:cancel-folder-scan", cursor);
};
