import { invoke } from "@/electron";

export interface VideoNoteSearchParams {
  videoNoteId: number;
  mainDbName: string;
  query: string;
  limit?: number;
}

export interface VideoNoteSearchResult {
  videoNoteId: number;
  start: number;
  end: number;
  text: string;
  score: number;
  rrfScore?: number;
}

export const searchVideoNoteContent = async (
  params: VideoNoteSearchParams
): Promise<VideoNoteSearchResult[]> => {
  return await invoke("video-note-search-content", params);
};

/** 音频笔记的转录检索：与视频笔记同一套索引，参数里的 videoNoteId 即音频笔记 ID */
export const searchAudioNoteContent = async (
  params: VideoNoteSearchParams
): Promise<VideoNoteSearchResult[]> => {
  return await invoke("audio-note-search-content", params);
};

export const rebuildVideoNoteIndexAfterEmbeddingSwitch = async (params: {
  dimensions: number;
  reason?: "config_switch" | "model_switch" | "db_switch" | "startup_reconcile";
  mainDbName?: string;
}): Promise<{
  reinitOk: boolean;
  queued: number;
  droppedPending: number;
  previousGeneration: number;
  currentGeneration: number;
}> => {
  return await invoke("video-note-rebuild-after-embedding-switch", params);
};

export const getVideoNoteIndexStatuses = async (params: {
  mainDbName: string;
  videoNoteIds: number[];
}): Promise<Record<number, { indexed: boolean }>> => {
  return await invoke("video-note-index-statuses", params);
};
