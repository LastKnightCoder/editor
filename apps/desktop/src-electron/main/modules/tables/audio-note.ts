import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import log from "electron-log";
import { asynchronousDatabaseCommand } from "../database-command";
import Database from "better-sqlite3";
import { basename } from "node:path";
import type { VideoCaptions } from "@tau/plugins";
import type { AudioNote, TranscriptSegment } from "@/types";
import { isVideoNoteInsights } from "@/types/video-note";
import Operation from "./operation";
import { canonicalContractJson } from "@tau/db-schema/content-contracts";
import AudioNoteItemTable from "./audio-note-item";
import { ContentIdentityTable } from "./content-identity";
import ChatSessionTable from "./chat-session";
import EntityLineageTable from "./entity-lineage";
import { audioNoteIndexQueue } from "../video-note-index-queue";
import { editTranscriptSegment, updateSpeakerAssignments } from "./media-note-transcript";
import type { SpeakerAssignmentsUpdate, TranscriptSegmentUpdate } from "@/types/media-note";

interface AudioNoteRow {
  id: number;
  create_time: number;
  update_time: number;
  meta_info: string;
  duration_ms: number | null;
  transcript: string | null;
  transcript_segments: string | null;
  transcript_word_segments: string | null;
  speakers: string | null;
  insights: string | null;
}

function parseJson<T>(text: string | null, valid: (value: unknown) => boolean): T | undefined {
  if (!text) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return valid(value) ? (value as T) : undefined;
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown) => !!value && typeof value === "object" && !Array.isArray(value);

/** 音频笔记：一段音频的来源、转录、章节与说话人名；笔记正文在 audio_note_entries */
export default class AudioNoteTable {
  static getListenEvents() {
    return {
      "create-audio-note": this.create.bind(this),
      "get-audio-note-by-id": this.getById.bind(this),
      "update-audio-note-meta": this.updateMeta.bind(this),
      "update-audio-note-duration": this.updateDuration.bind(this),
      "update-audio-note-transcript": this.updateTranscript.bind(this),
      "import-audio-note-captions": this.importCaptions.bind(this),
      "update-audio-note-insights": this.updateInsights.bind(this),
      "update-audio-note-speaker-assignments": this.updateSpeakerAssignments.bind(this),
      "edit-audio-note-transcript-segment": this.editTranscriptSegment.bind(this),
      "delete-audio-note": asynchronousDatabaseCommand(
        async (db: Database.Database, id: number, ctx: CommandContext) => this.remove(db, id, ctx)
      ),
      "audio-note:reference": this.reference.bind(this),
      "audio-note:find-or-create": this.findOrCreate.bind(this),
    };
  }

  static parse(row: AudioNoteRow): AudioNote {
    const metaInfo = parseJson<AudioNote["metaInfo"]>(
      row.meta_info,
      value => isRecord(value) && typeof (value as { type?: unknown }).type === "string"
    ) ?? { type: "local", filePath: "" };
    return {
      id: row.id,
      createTime: row.create_time,
      updateTime: row.update_time,
      metaInfo,
      durationMs: row.duration_ms ?? undefined,
      transcript: row.transcript || "",
      transcriptSegments: parseJson<TranscriptSegment[]>(row.transcript_segments, Array.isArray),
      transcriptWordSegments: parseJson<TranscriptSegment[]>(
        row.transcript_word_segments,
        Array.isArray
      ),
      speakers: parseJson<Record<string, string>>(row.speakers, isRecord) ?? {},
      insights: parseJson<AudioNote["insights"]>(row.insights, isVideoNoteInsights),
    };
  }

  static create(db: Database.Database, metaInfo: AudioNote["metaInfo"]): AudioNote {
    const now = Date.now();
    const result = db
      .prepare(
        `INSERT INTO audio_note_sources (create_time, update_time, meta_info) VALUES (?, ?, ?)`
      )
      .run(now, now, JSON.stringify(metaInfo));
    return this.getById(db, Number(result.lastInsertRowid));
  }

  /** 白板上的音频元素按来源找音频笔记：同一段音频共用一份笔记，没有就新建 */
  static findOrCreate(db: Database.Database, metaInfo: AudioNote["metaInfo"]): AudioNote {
    const wanted = canonicalContractJson(metaInfo);
    const rows = db.prepare(`SELECT id, meta_info FROM audio_note_sources`).all() as {
      id: number;
      meta_info: string;
    }[];
    for (const row of rows) {
      try {
        if (canonicalContractJson(JSON.parse(row.meta_info)) === wanted)
          return this.getById(db, row.id);
      } catch {
        // 无法解析的来源不参与匹配
      }
    }
    return this.create(db, metaInfo);
  }

  static getById(db: Database.Database, id: number): AudioNote {
    const row = db.prepare(`SELECT * FROM audio_note_sources WHERE id = ?`).get(id) as
      | AudioNoteRow
      | undefined;
    if (!row) throw new Error(`音频笔记 ${id} 不存在`);
    return this.parse(row);
  }

  /** 改来源：重新选择本地文件、录音结束写入文件位置 */
  static updateMeta(
    db: Database.Database,
    payload: { id: number; metaInfo: AudioNote["metaInfo"] }
  ): AudioNote {
    db.prepare(`UPDATE audio_note_sources SET update_time = ?, meta_info = ? WHERE id = ?`).run(
      Date.now(),
      JSON.stringify(payload.metaInfo),
      payload.id
    );
    Operation.insertOperation(db, "audio-note", "update", payload.id, Date.now());
    return this.getById(db, payload.id);
  }

  static updateDuration(
    db: Database.Database,
    payload: { id: number; durationMs: number }
  ): AudioNote {
    if (!Number.isFinite(payload.durationMs) || payload.durationMs < 0)
      throw new Error("音频时长无效");
    db.prepare(`UPDATE audio_note_sources SET duration_ms = ? WHERE id = ?`).run(
      Math.round(payload.durationMs),
      payload.id
    );
    return this.getById(db, payload.id);
  }

  static importCaptions(
    db: Database.Database,
    payload: { id: number; expectedUpdateTime: number; captions: VideoCaptions }
  ): AudioNote | null {
    const note = this.getById(db, payload.id);
    if (
      !note ||
      note.updateTime !== payload.expectedUpdateTime ||
      note.transcript?.trim() ||
      note.transcriptSegments?.length
    )
      return null;
    return this.updateTranscript(db, {
      id: payload.id,
      transcript: payload.captions.segments.map(segment => segment.text).join(" "),
      transcriptSegments: [...payload.captions.segments],
    });
  }

  static updateTranscript(
    db: Database.Database,
    payload: {
      id: number;
      transcript: string;
      transcriptSegments?: TranscriptSegment[];
      transcriptWordSegments?: TranscriptSegment[];
    }
  ): AudioNote {
    db.prepare(
      `UPDATE audio_note_sources SET update_time = ?, transcript = ?, transcript_segments = ?, transcript_word_segments = ? WHERE id = ?`
    ).run(
      Date.now(),
      payload.transcript,
      payload.transcriptSegments ? JSON.stringify(payload.transcriptSegments) : "",
      payload.transcriptWordSegments ? JSON.stringify(payload.transcriptWordSegments) : "",
      payload.id
    );
    if (payload.transcriptSegments?.length)
      audioNoteIndexQueue.enqueueTask(basename(db.name), payload.id);
    return this.getById(db, payload.id);
  }

  static updateInsights(
    db: Database.Database,
    payload: { id: number; insights: AudioNote["insights"] }
  ): AudioNote {
    db.prepare(`UPDATE audio_note_sources SET update_time = ?, insights = ? WHERE id = ?`).run(
      Date.now(),
      payload.insights ? JSON.stringify(payload.insights) : "",
      payload.id
    );
    return this.getById(db, payload.id);
  }

  static updateSpeakerAssignments(
    db: Database.Database,
    payload: SpeakerAssignmentsUpdate
  ): AudioNote | null {
    if (!updateSpeakerAssignments(db, "audio_note_sources", payload)) return null;
    audioNoteIndexQueue.enqueueTask(basename(db.name), payload.id);
    return this.getById(db, payload.id);
  }

  static editTranscriptSegment(
    db: Database.Database,
    payload: TranscriptSegmentUpdate
  ): AudioNote | null {
    if (!editTranscriptSegment(db, "audio_note_sources", payload)) return null;
    audioNoteIndexQueue.enqueueTask(basename(db.name), payload.id);
    return this.getById(db, payload.id);
  }

  /** 稳定来源身份：写进笔记时间戳，复制到别处也认得出是哪段音频 */
  static reference(db: Database.Database, id: number) {
    return ContentIdentityTable.reference(db, "audio-note", id);
  }

  /** 删除条目、笔记正文；音频文件不直接删，失去引用后由资源清理处理 */
  static remove(
    db: Database.Database,
    id: number,
    ctx: CommandContext = fallbackCommandContext,
    afterCommit: (effect: () => void) => void = effect => effect()
  ): number {
    const deleted = db.transaction(() => {
      AudioNoteItemTable.removeByAudioNoteId(db, id);
      ChatSessionTable.removeByDomain(db, "audio-note-chat", String(id));
      EntityLineageTable.removeFromSrc(db, { kind: "audio-note", id }, "discussed_in");
      const result = db.prepare("DELETE FROM audio_note_sources WHERE id = ?").run(id);
      if (result.changes > 0) Operation.insertOperation(db, "audio-note", "delete", id, Date.now());
      return result.changes;
    })();
    if (deleted > 0)
      afterCommit(() => {
        try {
          audioNoteIndexQueue.cleanupVideoNoteArtifacts(basename(db.name), id);
        } catch (error) {
          log.warn("[audio-note] committed deletion index cleanup failed", error);
        }
        ctx.broadcastAll("audio-note:deleted", {
          databaseName: basename(db.name),
          audioNoteId: id,
        });
      });
    return deleted;
  }
}
