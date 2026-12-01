import type Database from "better-sqlite3";
import { isDeepStrictEqual } from "node:util";
import type { TranscriptSegment } from "@/types";
import type { SpeakerAssignmentsUpdate, TranscriptSegmentUpdate } from "@/types/media-note";

/** 比较与写入同事务完成，迟到的分离结果不能覆盖新字幕或人工修正。 */
export function updateSpeakerAssignments(
  db: Database.Database,
  table: "video_notes" | "audio_note_sources",
  payload: SpeakerAssignmentsUpdate
): boolean {
  return db
    .transaction(() => {
      const row = db
        .prepare(`SELECT transcript_segments, speakers FROM ${table} WHERE id = ?`)
        .get(payload.id) as
        | { transcript_segments: string | null; speakers: string | null }
        | undefined;
      if (!row) return false;
      const segments: TranscriptSegment[] = JSON.parse(row.transcript_segments || "[]");
      const speakers: Record<string, string> = JSON.parse(row.speakers || "{}");
      if (
        !isDeepStrictEqual(segments, payload.expectedSegments) ||
        !isDeepStrictEqual(speakers, payload.expectedSpeakers)
      )
        return false;
      if (payload.speakerIds.length !== segments.length) throw new Error("说话人与转录段不匹配");
      const next = segments.map((segment, index) => {
        const result = { ...segment };
        const speakerId = payload.speakerIds[index];
        if (speakerId) result.speakerId = speakerId;
        else delete result.speakerId;
        return result;
      });
      db.prepare(
        `UPDATE ${table} SET update_time = ?, transcript_segments = ?, speakers = ? WHERE id = ?`
      ).run(
        Date.now(),
        JSON.stringify(next),
        payload.speakers === undefined ? row.speakers : JSON.stringify(payload.speakers),
        payload.id
      );
      return true;
    })
    .immediate();
}

export function editTranscriptSegment(
  db: Database.Database,
  table: "video_notes" | "audio_note_sources",
  payload: TranscriptSegmentUpdate
): boolean {
  return db
    .transaction(() => {
      const row = db
        .prepare(`SELECT transcript_segments FROM ${table} WHERE id = ?`)
        .get(payload.id) as { transcript_segments: string | null } | undefined;
      if (!row) return false;
      const segments: TranscriptSegment[] = JSON.parse(row.transcript_segments || "[]");
      if (!isDeepStrictEqual(segments, payload.expectedSegments)) return false;
      if (!Number.isInteger(payload.segmentIndex) || !segments[payload.segmentIndex])
        throw new Error("转录段不存在");
      const next = segments.map((segment, index) =>
        index === payload.segmentIndex ? { ...segment, text: payload.text.trim() } : segment
      );
      db.prepare(
        `UPDATE ${table} SET update_time = ?, transcript = ?, transcript_segments = ? WHERE id = ?`
      ).run(
        Date.now(),
        next.map(segment => segment.text).join(" "),
        JSON.stringify(next),
        payload.id
      );
      return true;
    })
    .immediate();
}
