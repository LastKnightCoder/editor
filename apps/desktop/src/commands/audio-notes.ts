import { invoke } from "@/electron";
import type { AudioMetaInfo, AudioNote, AudioNoteItem, TranscriptSegment } from "@/types";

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

export const updateAudioNoteInsights = (
  id: number,
  insights: AudioNote["insights"]
): Promise<AudioNote> => invoke("update-audio-note-insights", { id, insights });

export const updateAudioNoteSpeakers = (
  id: number,
  speakers: Record<string, string>
): Promise<AudioNote> => invoke("update-audio-note-speakers", { id, speakers });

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
