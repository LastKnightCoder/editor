import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { TodoBatchUndoSnapshotItem } from "@/types";
import TodoRecurrenceCompletionTable from "./todo-recurrence-completion";

type OccurrenceUndo = NonNullable<TodoBatchUndoSnapshotItem["recurrenceOccurrence"]>;

export function captureOccurrenceUndo(
  db: Database.Database,
  todoId: number,
  recurrenceId: number,
  scheduledDate: number,
  originalDate: string
): OccurrenceUndo {
  return {
    recurrenceId,
    scheduledDate,
    completion: TodoRecurrenceCompletionTable.getCompletion(db, { recurrenceId, scheduledDate }),
    overrides: db
      .prepare(`SELECT series_id AS seriesId, todo_created_at AS createdAt,
      state_json AS stateJson FROM todo_occurrence_override
      WHERE todo_item_id=? AND occurrence_date=? ORDER BY series_id`)
      .all(todoId, originalDate) as OccurrenceUndo["overrides"],
  };
}

export function undoFingerprint(db: Database.Database, snap: TodoBatchUndoSnapshotItem) {
  const occurrence = snap.recurrenceOccurrence;
  const state: unknown[] = [
    db.prepare("SELECT * FROM todo_item WHERE id=?").get(snap.id),
    db
      .prepare(
        "SELECT * FROM item_reminder WHERE owner_type='todo' AND owner_id=? ORDER BY offset_ms"
      )
      .all(snap.id),
  ];
  if (snap.action === "moveGroup") {
    state.push(
      db.prepare("SELECT id,create_time FROM todo_group WHERE id=?").get(snap.groupId),
      snap.parentId == null
        ? null
        : db.prepare("SELECT id,create_time,group_id FROM todo_item WHERE id=?").get(snap.parentId),
      db
        .prepare(`WITH RECURSIVE descendants(id) AS (
      SELECT id FROM todo_item WHERE parent_id=? UNION
      SELECT t.id FROM todo_item t JOIN descendants d ON t.parent_id=d.id
    ) SELECT id,group_id,parent_id,sort_index FROM todo_item WHERE id IN (SELECT id FROM descendants) ORDER BY id`)
        .all(snap.id)
    );
  }
  if (occurrence) {
    state.push(
      db.prepare("SELECT * FROM todo_recurrence WHERE id=?").get(occurrence.recurrenceId),
      db
        .prepare(
          "SELECT * FROM todo_recurrence_history WHERE todo_item_id=? ORDER BY effective_date,series_id"
        )
        .all(snap.id),
      TodoRecurrenceCompletionTable.getCompletion(db, occurrence),
      db
        .prepare(
          "SELECT * FROM todo_occurrence_override WHERE todo_item_id=? ORDER BY series_id,occurrence_date"
        )
        .all(snap.id)
    );
  }
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

export function restoreOccurrenceUndo(db: Database.Database, todoId: number, snap: OccurrenceUndo) {
  const original = snap.completion;
  if (original) {
    db.prepare(`UPDATE todo_recurrence_completion SET completed_at=?, skipped=? WHERE id=?`).run(
      original.completedAt,
      original.skipped ? 1 : 0,
      original.id
    );
  } else {
    db.prepare(
      "DELETE FROM todo_recurrence_completion WHERE recurrence_id=? AND scheduled_date=?"
    ).run(snap.recurrenceId, snap.scheduledDate);
  }
  const date = new Date(snap.scheduledDate);
  const originalDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  for (const row of snap.overrides) {
    db.prepare(`UPDATE todo_occurrence_override SET state_json=?, update_time=?
      WHERE todo_item_id=? AND todo_created_at=? AND series_id=? AND occurrence_date=?`).run(
      row.stateJson,
      Date.now(),
      todoId,
      row.createdAt,
      row.seriesId,
      originalDate
    );
  }
}
