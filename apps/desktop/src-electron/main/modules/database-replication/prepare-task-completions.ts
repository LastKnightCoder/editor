import type Database from "better-sqlite3";
import { RecoveryRowStore } from "./recovery-rows";

export interface CompletionPreparationBatch {
  readonly after: bigint | undefined;
  readonly hasMore: boolean;
  readonly recovered: readonly string[];
  readonly unresolved: readonly { recurrence: bigint; reason: string }[];
}

/** 无规则的旧完成行不能按旧编号绑定新规则；保全后退出活跃读取表。 */
export function prepareOrphanRecurrenceCompletions(
  db: Database.Database,
  options: { readonly source: string; readonly after?: bigint; readonly limit?: number }
): CompletionPreparationBatch {
  if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
    throw new Error("已有复制会话需显式迁移，不能重新准备孤立完成行");
  const limit = options.limit ?? 16;
  if (!Number.isInteger(limit) || limit < 1 || limit > 64)
    throw new Error("孤立完成行准备分页预算无效");
  const candidates = db
    .prepare(
      `SELECT DISTINCT c.recurrence_id FROM todo_recurrence_completion c
       WHERE NOT EXISTS(SELECT 1 FROM todo_recurrence r WHERE r.id=c.recurrence_id)
         AND (? IS NULL OR c.recurrence_id>?) ORDER BY c.recurrence_id LIMIT ?`
    )
    .safeIntegers(true)
    .pluck()
    .all(options.after ?? null, options.after ?? null, limit + 1) as bigint[];
  if (candidates.some(id => typeof id !== "bigint"))
    throw new Error("旧完成行的规则地址不是整数，当前页原资料保留");
  const archive = new RecoveryRowStore(db, options.source, new Set(["todo_recurrence_completion"])),
    recovered: string[] = [],
    unresolved: { recurrence: bigint; reason: string }[] = [];
  for (const id of candidates.slice(0, limit)) {
    const result = db
      .transaction(() => {
        if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
          throw new Error("准备期间复制会话已启用，原完成行保留");
        if (db.prepare("SELECT 1 FROM todo_recurrence WHERE id=?").get(id))
          return { reason: "旧规则地址在准备期间重新出现，需要重新核对拥有者" };
        for (const prefix of [`native:${id}:`, `recurrence:${id}:`])
          if (
            db
              .prepare("SELECT 1 FROM todo_recurrence_history WHERE series_id GLOB ? LIMIT 1")
              .get(`${prefix}*`) ||
            db
              .prepare("SELECT 1 FROM todo_schedule_occurrence WHERE series_id GLOB ? LIMIT 1")
              .get(`${prefix}*`) ||
            db
              .prepare("SELECT 1 FROM doc_task_calendar_link WHERE series_id GLOB ? LIMIT 1")
              .get(`${prefix}*`)
          )
            return { reason: "旧完成行仍有规则历史或日程别名，需要证明原归属后再转换" };
        const rows = db
          .prepare(
            "SELECT id FROM todo_recurrence_completion WHERE recurrence_id=? ORDER BY id LIMIT 4097"
          )
          .safeIntegers(true)
          .pluck()
          .all(id) as bigint[];
        if (rows.length > 4096)
          return { reason: "孤立规则的完成行超过本批预算，需要流式整理，原件保留" };
        const records: string[] = [];
        for (const row of rows)
          records.push(
            archive.capture(
              { table: "todo_recurrence_completion", key: [row] },
              "recurrence-missing-rule",
              `recurrence:${id}`
            ).id
          );
        db.prepare("DELETE FROM todo_recurrence_completion WHERE recurrence_id=?").run(id);
        return { records };
      })
      .immediate();
    if (result.reason) unresolved.push({ recurrence: id, reason: result.reason });
    else recovered.push(...(result.records ?? []));
  }
  return {
    after: candidates.slice(0, limit).at(-1) ?? options.after,
    hasMore: candidates.length > limit,
    recovered,
    unresolved,
  };
}
