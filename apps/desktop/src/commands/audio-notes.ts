import type { VideoCaptions } from "@tau/plugins";
import { invoke } from "@/electron";
import type { AudioMetaInfo, AudioNote, AudioNoteItem, TranscriptSegment } from "@/types";
import type { VideoSourceRef } from "@/types/video-source";
import type { SpeakerAssignmentsUpdate, TranscriptSegmentUpdate } from "@/types/media-note";

export const createAudioNote = (metaInfo: AudioMetaInfo): Promise<AudioNote> =>
  invoke("create-audio-note", metaInfo);

export const getAudioNoteById = (id: number): Promise<AudioNote> =>
  invoke("get-audio-note-by-id", id);

export const updateAudioNoteMeta = (id: number, metaInfo: AudioMetaInfo): Promise<AudioNote> =>
  invoke("update-audio-note-meta", { id, metaInfo });

export const updateAudioNoteDuration = (id: number, durationMs: number): Promise<AudioNote> =>
  invoke("update-audio-note-duration", { id, durationMs });

export const updateAudioNoteTranscript = (payload: {
  id: number;
  transcript: string;
  transcriptSegments?: TranscriptSegment[];
  transcriptWordSegments?: TranscriptSegment[];
}): Promise<AudioNote> => invoke("update-audio-note-transcript", payload);

export const importAudioNoteCaptions = (
  id: number,
  expectedUpdateTime: number,
  captions: VideoCaptions
): Promise<AudioNote | null> =>
  invoke("import-audio-note-captions", { id, expectedUpdateTime, captions });

export const updateAudioNoteInsights = (
  id: number,
  insights: AudioNote["insights"]
): Promise<AudioNote> => invoke("update-audio-note-insights", { id, insights });

export const updateAudioNoteSpeakerAssignments = (
  payload: SpeakerAssignmentsUpdate
): Promise<AudioNote | null> => invoke("update-audio-note-speaker-assignments", payload);

export const editAudioNoteTranscriptSegment = (
  payload: TranscriptSegmentUpdate
): Promise<AudioNote | null> => invoke("edit-audio-note-transcript-segment", payload);

export const deleteAudioNote = (id: number): Promise<number> => invoke("delete-audio-note", id);

export const createAudioNoteItem = (payload: {
  audioNoteId: number;
  contentId: number;
  title?: string;
}): Promise<AudioNoteItem> => invoke("audio-note-item:create", payload);

export const updateAudioNoteItem = (payload: {
  id: number;
  title?: string;
}): Promise<AudioNoteItem> => invoke("audio-note-item:update", payload);

export const getAudioNoteItemById = (id: number): Promise<AudioNoteItem | null> =>
  invoke("audio-note-item:get", id);

export const getAudioNoteItemsByAudioNoteId = (audioNoteId: number): Promise<AudioNoteItem[]> =>
  invoke("audio-note-item:list-by-audio-note-id", audioNoteId);

export const deleteAudioNoteItem = (id: number): Promise<number> =>
  invoke("audio-note-item:delete", id);

/** 写进笔记时间戳的来源身份 */
export const getAudioNoteReference = (id: number): Promise<VideoSourceRef> =>
  invoke("audio-note:reference", id);

/** 按来源找音频笔记，没有就新建（白板上的音频元素用） */
export const findOrCreateAudioNote = (metaInfo: AudioMetaInfo): Promise<AudioNote> =>
  invoke("audio-note:find-or-create", metaInfo);
