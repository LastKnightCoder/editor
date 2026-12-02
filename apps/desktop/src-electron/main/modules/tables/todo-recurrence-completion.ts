import Database from "better-sqlite3";
import TodoRecurrenceTable from "./todo-recurrence";
import { TodoRecurrenceCompletion } from "@/types";
import type { SqliteRow } from "../../types/table";
import type { TaskOccurrenceState } from "@tau/shared/task-assistant";

export default class TodoRecurrenceCompletionTable {
  private static originalDate(
    db: Database.Database,
    params: { recurrenceId: number; scheduledDate: number; originalOccurrence?: boolean }
  ) {
    if (params.originalOccurrence) return params;
    const day = new Date(params.scheduledDate);
    day.setHours(0, 0, 0, 0);
    const rows = db
      .prepare(
        `SELECT occurrence_date,state_json FROM todo_occurrence_override
      WHERE todo_item_id IN (SELECT todo_item_id FROM todo_recurrence WHERE id=?)`
      )
      .all(params.recurrenceId) as Array<{ occurrence_date: string; state_json: string }>;
    const matches = rows.filter(row => {
      const state = JSON.parse(row.state_json) as { scheduledAt?: string };
      if (!state.scheduledAt) return false;
      const date = new Date(
        state.scheduledAt.length === 10 ? `${state.scheduledAt}T00:00:00` : state.scheduledAt
      );
      date.setHours(0, 0, 0, 0);
      return date.getTime() === day.getTime();
    });
    const rule = matches.length
      ? TodoRecurrenceTable.getRecurrence(db, { id: params.recurrenceId })
      : null;
    if (
      matches.length > 1 ||
      (rule &&
        TodoRecurrenceTable.getOccurrencesInRange(rule, day.getTime(), day.getTime()).length > 1)
    )
      throw new Error("OCCURRENCE_AMBIGUOUS: 当天有多个改期实例，请在助理中指定原始实例");
    return matches.length
      ? { ...params, scheduledDate: new Date(`${matches[0].occurrence_date}T00:00:00`).getTime() }
      : params;
  }
  private static syncOverride(
    db: Database.Database,
    params: { recurrenceId: number; scheduledDate: number },
    completedAt: number | null,
    skipped: boolean,
    fallbackCreated?: number
  ): number | undefined {
    const day = new Date(params.scheduledDate);
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    const owner = db
      .prepare(`SELECT r.todo_item_id,t.create_time AS todo_created_at,h.series_id,
      (SELECT create_time FROM todo_recurrence_completion WHERE recurrence_id=r.id AND scheduled_date=?) AS completion_created_at,
      EXISTS(SELECT 1 FROM todo_recurrence_projection_state p WHERE p.todo_item_id=t.id AND p.todo_created_at=t.create_time) AS adopted
      FROM todo_recurrence r JOIN todo_item t ON t.id=r.todo_item_id
      JOIN todo_recurrence_history h ON h.todo_item_id=t.id AND h.todo_created_at=t.create_time
      WHERE r.id=? AND h.effective_date<=? ORDER BY h.effective_date DESC LIMIT 1`)
      .get(params.scheduledDate, params.recurrenceId, date) as
      | {
          todo_item_id: number;
          todo_created_at: number;
          series_id: string;
          completion_created_at: number | null;
          adopted: number;
        }
      | undefined;
    if (!owner) {
      if (!db.prepare("SELECT 1 FROM todo_recurrence WHERE id=?").get(params.recurrenceId))
        throw new Error("重复规则不存在或地址已变化，原资料保留");
      return;
    }
    const key = [owner.todo_item_id, owner.todo_created_at, owner.series_id, date];
    const previous = db
      .prepare(
        "SELECT state_json FROM todo_occurrence_override WHERE todo_item_id=? AND todo_created_at=? AND series_id=? AND occurrence_date=?"
      )
      .pluck()
      .get(...key) as string | undefined;
    const parsed: unknown = previous === undefined ? {} : JSON.parse(previous);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("周期发生状态无效，原资料保留");
    const before = parsed as TaskOccurrenceState;
    if (
      before.completionCreatedAt !== undefined &&
      !Number.isSafeInteger(before.completionCreatedAt)
    )
      throw new Error("完成记录创建时间无效，原资料保留");
    const wasActive = before.completedAt != null || before.skipped === true;
    const isActive = completedAt != null || skipped;
    const legacyCreated = owner.adopted
      ? undefined
      : typeof owner.completion_created_at === "bigint"
        ? Number(owner.completion_created_at)
        : owner.completion_created_at;
    const created =
      previous === undefined
        ? (legacyCreated ?? fallbackCreated)
        : !wasActive && isActive
          ? fallbackCreated
          : (before.completionCreatedAt ??
            (!owner.adopted ? (legacyCreated ?? undefined) : undefined));
    if (created !== undefined && !Number.isSafeInteger(created))
      throw new Error("完成记录创建时间无效，原资料保留");
    const state: TaskOccurrenceState = { ...before, completedAt, skipped };
    if (created !== undefined) state.completionCreatedAt = created;
    db.prepare(
      "INSERT INTO todo_occurrence_override VALUES(?,?,?,?,?,?) ON CONFLICT(todo_item_id,todo_created_at,series_id,occurrence_date) DO UPDATE SET state_json=excluded.state_json,update_time=excluded.update_time"
    ).run(...key, JSON.stringify(state), Date.now());
    return created;
  }
  static getListenEvents() {
    return {
      "todo:get-recurrence-completions": this.getCompletions.bind(this),
      "todo:get-recurrence-completions-by-recurrence-ids":
        this.getCompletionsByRecurrenceIds.bind(this),
      "todo:get-recurrence-completion": this.getCompletion.bind(this),
      "todo:complete-recurrence": this.completeRecurrence.bind(this),
      "todo:uncomplete-recurrence": this.uncompleteRecurrence.bind(this),
      "todo:skip-recurrence": this.skipRecurrence.bind(this),
      "todo:delete-recurrence-completions": this.deleteByRecurrenceId.bind(this),
    } as const;
  }

  static parse(row: SqliteRow): TodoRecurrenceCompletion {
    return {
      id: row.id as number,
      recurrenceId: row.recurrence_id as number,
      scheduledDate: row.scheduled_date as number,
      completedAt: (row.completed_at as number | null) ?? null,
      skipped: Boolean(row.skipped),
      createTime: row.create_time as number,
    };
  }

  // 获取周期任务的所有完成记录
  static getCompletions(
    db: Database.Database,
    params: { recurrenceId: number; startDate?: number; endDate?: number }
  ): TodoRecurrenceCompletion[] {
    let sql = `SELECT * FROM todo_recurrence_completion WHERE recurrence_id = ?`;
    const args: Array<number> = [params.recurrenceId];

    if (params.startDate !== undefined) {
      sql += ` AND scheduled_date >= ?`;
      args.push(params.startDate);
    }

    if (params.endDate !== undefined) {
      sql += ` AND scheduled_date <= ?`;
      args.push(params.endDate);
    }

    sql += ` ORDER BY scheduled_date ASC`;

    const rows = db.prepare(sql).all(...args) as SqliteRow[];
    return rows.map(this.parse);
  }

  static getCompletionsByRecurrenceIds(
    db: Database.Database,
    params: { recurrenceIds: number[]; startDate?: number; endDate?: number }
  ): Record<number, TodoRecurrenceCompletion[]> {
    if (!params.recurrenceIds.length) {
      return {};
    }

    const placeholders = params.recurrenceIds.map(() => "?").join(",");
    let sql = `SELECT * FROM todo_recurrence_completion WHERE recurrence_id IN (${placeholders})`;
    const args: Array<number> = [...params.recurrenceIds];

    if (params.startDate !== undefined) {
      sql += ` AND scheduled_date >= ?`;
      args.push(params.startDate);
    }

    if (params.endDate !== undefined) {
      sql += ` AND scheduled_date <= ?`;
      args.push(params.endDate);
    }

    sql += ` ORDER BY recurrence_id ASC, scheduled_date ASC`;

    const rows = db.prepare(sql).all(...args) as SqliteRow[];
    const grouped: Record<number, TodoRecurrenceCompletion[]> = {};
    rows.forEach(row => {
      const completion = this.parse(row);
      grouped[completion.recurrenceId] = [...(grouped[completion.recurrenceId] ?? []), completion];
    });
    return grouped;
  }

  // 获取特定日期的完成记录
  static getCompletion(
    db: Database.Database,
    params: { recurrenceId: number; scheduledDate: number }
  ): TodoRecurrenceCompletion | null {
    const row = db
      .prepare(
        `SELECT * FROM todo_recurrence_completion WHERE recurrence_id = ? AND scheduled_date = ?`
      )
      .get(params.recurrenceId, params.scheduledDate) as SqliteRow | undefined;
    return row ? this.parse(row) : null;
  }

  // 标记周期任务为已完成
  static completeRecurrence(
    db: Database.Database,
    params: { recurrenceId: number; scheduledDate: number; originalOccurrence?: boolean }
  ): TodoRecurrenceCompletion {
    return db
      .transaction(() => {
        params = this.originalDate(db, params);
        const now = Date.now();
        const created = this.syncOverride(db, params, now, false, now);

        // 使用 upsert 逻辑
        const existing = this.getCompletion(db, params);

        if (existing) {
          db.prepare(
            `UPDATE todo_recurrence_completion SET completed_at = ?, skipped = 0, create_time=? WHERE id = ?`
          ).run(now, created ?? existing.createTime, existing.id);
          return this.savedCompletion(db, params);
        }

        db.prepare(
          `INSERT INTO todo_recurrence_completion (recurrence_id, scheduled_date, completed_at, skipped, create_time)
       VALUES (?, ?, ?, 0, ?)`
        ).run(params.recurrenceId, params.scheduledDate, now, created ?? now);

        return this.savedCompletion(db, params);
      })
      .immediate();
  }

  /** upsert 后回读；写读不一致按数据异常抛出 */
  private static savedCompletion(
    db: Database.Database,
    params: { recurrenceId: number; scheduledDate: number }
  ): TodoRecurrenceCompletion {
    const saved = this.getCompletion(db, params);
    if (!saved) throw new Error(`完成记录写入后读取失败：${params.recurrenceId}`);
    return saved;
  }

  // 取消周期任务的完成状态
  static uncompleteRecurrence(
    db: Database.Database,
    params: { recurrenceId: number; scheduledDate: number; originalOccurrence?: boolean }
  ): number {
    return db
      .transaction(() => {
        params = this.originalDate(db, params);
        this.syncOverride(db, params, null, false);
        const res = db
          .prepare(
            `DELETE FROM todo_recurrence_completion WHERE recurrence_id = ? AND scheduled_date = ?`
          )
          .run(params.recurrenceId, params.scheduledDate);
        return res.changes;
      })
      .immediate();
  }

  // 跳过周期任务
  static skipRecurrence(
    db: Database.Database,
    params: { recurrenceId: number; scheduledDate: number; originalOccurrence?: boolean }
  ): TodoRecurrenceCompletion {
    return db
      .transaction(() => {
        params = this.originalDate(db, params);
        const now = Date.now();
        const created = this.syncOverride(db, params, null, true, now);

        // 使用 upsert 逻辑
        const existing = this.getCompletion(db, params);

        if (existing) {
          db.prepare(
            `UPDATE todo_recurrence_completion SET skipped = 1, completed_at = NULL,create_time=? WHERE id = ?`
          ).run(created ?? existing.createTime, existing.id);
          return this.savedCompletion(db, params);
        }

        db.prepare(
          `INSERT INTO todo_recurrence_completion (recurrence_id, scheduled_date, completed_at, skipped, create_time)
       VALUES (?, ?, NULL, 1, ?)`
        ).run(params.recurrenceId, params.scheduledDate, created ?? now);

        return this.savedCompletion(db, params);
      })
      .immediate();
  }

  // 删除周期任务的所有完成记录
  static deleteByRecurrenceId(db: Database.Database, params: { recurrenceId: number }): number {
    return db
      .transaction(() => {
        const dates = db
          .prepare("SELECT scheduled_date FROM todo_recurrence_completion WHERE recurrence_id=?")
          .pluck()
          .all(params.recurrenceId) as number[];
        for (const scheduledDate of dates)
          this.syncOverride(db, { recurrenceId: params.recurrenceId, scheduledDate }, null, false);
        const res = db
          .prepare(`DELETE FROM todo_recurrence_completion WHERE recurrence_id = ?`)
          .run(params.recurrenceId);
        return res.changes;
      })
      .immediate();
  }

  // 获取周期任务在指定日期范围内的完成统计
  static getCompletionStats(
    db: Database.Database,
    params: { recurrenceId: number; startDate: number; endDate: number }
  ): { total: number; completed: number; skipped: number } {
    const row = db
      .prepare(
        `SELECT
           COUNT(*) as total,
           SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) as completed,
           SUM(CASE WHEN skipped = 1 THEN 1 ELSE 0 END) as skipped
         FROM todo_recurrence_completion
         WHERE recurrence_id = ? AND scheduled_date >= ? AND scheduled_date <= ?`
      )
      .get(params.recurrenceId, params.startDate, params.endDate) as
      | { total: number; completed: number | null; skipped: number | null }
      | undefined;

    return {
      total: row?.total || 0,
      completed: row?.completed || 0,
      skipped: row?.skipped || 0,
    };
  }

  // 检查指定日期是否已完成
  static isCompleted(
    db: Database.Database,
    params: { recurrenceId: number; scheduledDate: number }
  ): boolean {
    const row = db
      .prepare(
        `SELECT completed_at FROM todo_recurrence_completion WHERE recurrence_id = ? AND scheduled_date = ?`
      )
      .get(params.recurrenceId, params.scheduledDate) as
      | { completed_at: number | null }
      | undefined;
    return row?.completed_at !== null && row?.completed_at !== undefined;
  }

  // 检查指定日期是否已跳过
  static isSkipped(
    db: Database.Database,
    params: { recurrenceId: number; scheduledDate: number }
  ): boolean {
    const row = db
      .prepare(
        `SELECT skipped FROM todo_recurrence_completion WHERE recurrence_id = ? AND scheduled_date = ?`
      )
      .get(params.recurrenceId, params.scheduledDate) as { skipped: number } | undefined;
    return Boolean(row?.skipped);
  }
}
