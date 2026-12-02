import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import Database from "better-sqlite3";
import { DailyNote } from "@/types/daily_note";
import Operation from "./operation";
import ContentTable from "./content";
import { replaceColdContent } from "./content-replacement";
import { getContentLength } from "@/utils/helper.ts";
import type { SqliteRow } from "../../types/table";
import { asynchronousDatabaseCommand } from "../database-command";
import { prepareReplicaContentInput } from "../content-runtime/resource-input";

export default class DailyNoteTable {
  static getListenEvents() {
    return {
      "create-daily-note": asynchronousDatabaseCommand(
        async (db: Database.Database, input: Omit<DailyNote, "id">) =>
          this.createDailyNote(db, await prepareReplicaContentInput(db, input))
      ),
      "update-daily-note": asynchronousDatabaseCommand(
        async (db: Database.Database, input: Omit<DailyNote, "date">, ctx?: CommandContext) =>
          this.updateDailyNote(db, await prepareReplicaContentInput(db, input), ctx)
      ),
      "delete-daily-note": this.deleteDailyNote.bind(this),
      "get-daily-note-by-id": this.getDailyNoteById.bind(this),
      "get-daily-note-by-date": this.getDailyNoteByDate.bind(this),
      "get-all-daily-notes": this.getAllDailyNotes.bind(this),
    };
  }

  static parseDailyNote(note: SqliteRow): DailyNote {
    return {
      id: note.id as number,
      date: note.date as string,
      content: [],
      contentId: note.content_id as number,
    };
  }

  static createDailyNote(db: Database.Database, note: Omit<DailyNote, "id">): DailyNote {
    return db.transaction(() => {
      // 创建content记录
      const contentId = ContentTable.createContent(db, {
        content: note.content,
        contracts: note.contracts,
        count: getContentLength(note.content),
      });

      // 创建daily_note记录
      const stmt = db.prepare(`
      INSERT INTO daily_notes (content_id, date)
      VALUES (?, ?)
    `);
      const res = stmt.run(contentId, note.date);

      Operation.insertOperation(db, "daily-note", "insert", res.lastInsertRowid, Date.now());

      return this.getDailyNoteById(db, Number(res.lastInsertRowid));
    })();
  }

  static updateDailyNote(
    db: Database.Database,
    note: Omit<DailyNote, "date">,
    ctx: CommandContext = fallbackCommandContext
  ): DailyNote {
    return db.transaction(() => {
      // 获取现有记录
      const existingNote = this.getDailyNoteById(db, note.id);

      if (existingNote.contentId) {
        // 更新现有content记录
        replaceColdContent(
          db,
          existingNote.contentId,
          {
            content: note.content,
            contracts: note.contracts,
            count: getContentLength(note.content),
          },
          ctx
        );
      } else {
        // 创建新的content记录
        const contentId = ContentTable.createContent(db, {
          content: note.content,
          contracts: note.contracts,
          count: getContentLength(note.content),
        });

        // 更新daily_note的content_id
        const updateContentIdStmt = db.prepare(
          "UPDATE daily_notes SET content_id = ? WHERE id = ?"
        );
        updateContentIdStmt.run(contentId, note.id);
      }

      // 记录操作
      Operation.insertOperation(db, "daily-note", "update", note.id, Date.now());

      return this.getDailyNoteById(db, note.id);
    })();
  }

  static deleteDailyNote(db: Database.Database, id: number): number {
    return db.transaction(() => {
      // 获取日记信息，以获取contentId
      const noteInfo = this.getDailyNoteById(db, id);

      if (noteInfo && noteInfo.contentId) {
        // 删除关联的content记录（减少引用计数）
        ContentTable.deleteContent(db, noteInfo.contentId);
      }

      // 删除daily_note记录
      const stmt = db.prepare("DELETE FROM daily_notes WHERE id = ?");
      Operation.insertOperation(db, "daily-note", "delete", id, Date.now());
      return stmt.run(id).changes;
    })();
  }

  static getDailyNoteById(db: Database.Database, id: number): DailyNote {
    const stmt = db.prepare(`
      SELECT d.id, d.date, d.content_id, c.content
      FROM daily_notes d
      LEFT JOIN content_snapshots c ON d.content_id = c.id
      WHERE d.id = ?
    `);
    const note = stmt.get(id) as SqliteRow;
    return this.parseDailyNote(note);
  }

  static getDailyNoteByDate(db: Database.Database, date: string): DailyNote {
    const stmt = db.prepare(`
      SELECT d.id, d.date, d.content_id, c.content
      FROM daily_notes d
      LEFT JOIN content_snapshots c ON d.content_id = c.id
      WHERE d.date = ?
    `);
    const note = stmt.get(date) as SqliteRow;
    return this.parseDailyNote(note);
  }

  static getAllDailyNotes(db: Database.Database): DailyNote[] {
    const stmt = db.prepare(`
      SELECT d.id, d.date, d.content_id, c.content
      FROM daily_notes d
      LEFT JOIN content_snapshots c ON d.content_id = c.id
      ORDER BY d.date DESC
    `);
    const notes = stmt.all() as SqliteRow[];
    return notes.map(note => this.parseDailyNote(note));
  }
}
