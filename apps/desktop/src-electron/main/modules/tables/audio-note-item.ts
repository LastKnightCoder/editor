import Database from "better-sqlite3";
import type { AudioNoteItem } from "@/types";
import { basename } from "node:path";
import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import ContentTable from "./content";
import {
  prepareCanonicalContentTitle,
  projectContentTitle,
} from "../collaboration/content-sessions";

/** 音频笔记里的一篇笔记：正文在 contents，标题与正文标题同步 */
export default class AudioNoteItemTable {
  static parse(row: Record<string, unknown>): AudioNoteItem {
    return {
      id: row.id as number,
      createTime: row.create_time as number,
      updateTime: row.update_time as number,
      audioNoteId: row.source_id as number,
      contentId: row.content_id as number,
      title: row.title as string,
    };
  }

  static getListenEvents() {
    return {
      "audio-note-item:create": this.create.bind(this),
      "audio-note-item:update": this.update.bind(this),
      "audio-note-item:get": this.getById.bind(this),
      "audio-note-item:list-by-audio-note-id": this.listByAudioNoteId.bind(this),
      "audio-note-item:delete": this.remove.bind(this),
    };
  }

  static create(
    db: Database.Database,
    payload: { audioNoteId: number; contentId: number; title?: string }
  ): AudioNoteItem {
    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO audio_note_entries (create_time, update_time, source_id, content_id, title)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(now, now, payload.audioNoteId, payload.contentId, payload.title ?? "");
    const item = this.getById(db, Number(res.lastInsertRowid));
    if (!item) throw new Error("Failed to create audio note item");
    return item;
  }

  /** 改名即改正文标题：与共用这份正文的文章、项目文档同步，已打开的正文会话随之更新 */
  static update(
    db: Database.Database,
    payload: { id: number; title?: string },
    ctx: CommandContext = fallbackCommandContext
  ): AudioNoteItem {
    const existing = this.getById(db, payload.id);
    if (!existing) throw new Error(`Audio note item ${payload.id} not found`);
    const requested = payload.title ?? existing.title;
    const { publish, changed } = db.transaction(() => {
      const planned = prepareCanonicalContentTitle(db, existing.contentId, requested, {
        allowEmpty: true,
      });
      const next = planned.title ?? requested;
      return {
        publish: planned.publish,
        changed: projectContentTitle(db, existing.contentId, next),
      };
    })();
    publish?.();
    for (const entry of changed)
      ctx.broadcastAll(entry.channel, { databaseName: basename(db.name), [entry.field]: entry.id });
    const item = this.getById(db, payload.id);
    if (!item) throw new Error("Failed to update audio note item");
    return item;
  }

  static getById(db: Database.Database, id: number): AudioNoteItem | null {
    const row = db.prepare(`SELECT * FROM audio_note_entries WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.parse(row) : null;
  }

  static listByAudioNoteId(db: Database.Database, audioNoteId: number): AudioNoteItem[] {
    const rows = db
      .prepare(`SELECT * FROM audio_note_entries WHERE source_id = ? ORDER BY create_time ASC`)
      .all(audioNoteId) as Record<string, unknown>[];
    return rows.map(row => this.parse(row));
  }

  static remove(db: Database.Database, id: number): number {
    const existing = this.getById(db, id);
    if (!existing) return 0;
    const changes = db.prepare(`DELETE FROM audio_note_entries WHERE id = ?`).run(id).changes;
    if (changes > 0) ContentTable.deleteContent(db, existing.contentId);
    return changes;
  }

  static removeByAudioNoteId(db: Database.Database, audioNoteId: number): number {
    let deleted = 0;
    for (const item of this.listByAudioNoteId(db, audioNoteId)) deleted += this.remove(db, item.id);
    return deleted;
  }
}
