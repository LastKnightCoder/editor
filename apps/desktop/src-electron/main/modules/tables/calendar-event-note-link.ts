import Database from "better-sqlite3";
import type { AttachCalendarEventNotePayload, CalendarEventNoteLink } from "@/types/calendar";
import ContentTable from "./content";
import CalendarTable from "./calendar";
import type { SqliteRow } from "../../types/table";

export default class CalendarEventNoteLinkTable {
  static getListenEvents() {
    return {
      "calendarNote:list": this.list.bind(this),
      "calendarNote:attachExisting": this.attachExisting.bind(this),
      "calendarNote:detach": this.detach.bind(this),
    } as const;
  }

  static parse(row: SqliteRow): CalendarEventNoteLink {
    return {
      id: row.id as number,
      eventId: row.event_id as number,
      contentId: row.content_id as number,
      title: (row.title as string | null) ?? undefined,
      type: (row.type as string | null) ?? undefined,
      sortIndex: row.sort_index as number,
      createTime: row.create_time as number,
      updateTime: row.update_time as number,
    };
  }

  static list(db: Database.Database, params: { eventId: number }): CalendarEventNoteLink[] {
    const stmt = db.prepare(
      `SELECT * FROM calendar_event_note_link WHERE event_id = ? ORDER BY sort_index ASC, create_time ASC`
    );
    return (stmt.all(params.eventId) as SqliteRow[]).map(this.parse);
  }

  static attachExisting(
    db: Database.Database,
    payload: AttachCalendarEventNotePayload
  ): CalendarEventNoteLink {
    return db.transaction(() => {
      const event = db
        .prepare("SELECT calendar_id FROM calendar_event WHERE id=?")
        .get(payload.eventId) as { calendar_id: number } | undefined;
      if (!event) throw new Error("CALENDAR_EVENT_NOT_FOUND: 日程不存在");
      if (!CalendarTable.getDirectoryItem(db, event.calendar_id)?.writable)
        throw new Error("CALENDAR_EVENT_READONLY: 日程不可编辑");
      if (!db.prepare("SELECT 1 FROM contents WHERE id=?").get(payload.contentId))
        throw new Error("CONTENT_NOT_FOUND: 内容不存在");
      const now = Date.now();
      const maxRow = db
        .prepare(
          `SELECT MAX(sort_index) AS max_idx FROM calendar_event_note_link WHERE event_id = ?`
        )
        .get(payload.eventId) as { max_idx: number | null };
      const sortIndex = (maxRow?.max_idx ?? 0) + 1024;
      const res = db
        .prepare(
          `INSERT INTO calendar_event_note_link (event_id, content_id, title, type, sort_index, create_time, update_time)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          payload.eventId,
          payload.contentId,
          payload.title ?? null,
          payload.type ?? null,
          sortIndex,
          now,
          now
        );
      const id = Number(res.lastInsertRowid);
      ContentTable.incrementRefCount(db, payload.contentId);
      const row = db
        .prepare(`SELECT * FROM calendar_event_note_link WHERE id = ?`)
        .get(id) as SqliteRow;
      return this.parse(row);
    })();
  }

  static detach(db: Database.Database, params: { linkId: number }): number {
    const row = db
      .prepare(`SELECT content_id FROM calendar_event_note_link WHERE id = ?`)
      .get(params.linkId) as { content_id: number } | undefined;
    if (!row) return 0;
    const changes = db
      .prepare(`DELETE FROM calendar_event_note_link WHERE id = ?`)
      .run(params.linkId).changes;
    if (changes > 0 && row.content_id) {
      ContentTable.releaseDeferred(db, row.content_id);
    }
    return changes;
  }
}
