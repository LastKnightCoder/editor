import type Database from "better-sqlite3";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import type { NativeScalar } from "./driver";
import type { ReplicaProjector } from "@tau/database-replication/projections";

/** 来源触发器和接收投影使用同一时间区间，读取缓存不参与活动事实竞争。 */
export function operationCountProjection(
  db: Database.Database,
  profile: ReplicationProfile
): ReplicaProjector {
  const table = profile.tables.find(table => table.name === "operation");
  if (!table) throw new Error("活动统计投影需要活动事实");
  const sources = new Map(
    profile.tables
      .filter(table => table.name === "operation" || table.name === "operation_recovery")
      .map(table => {
        const key = table.name === "operation" ? "id" : "record_id",
          timeIndex = table.columns.findIndex(column => column.name === "operation_time"),
          idIndex = table.columns.findIndex(column => column.name === key);
        if (timeIndex < 0 || idIndex < 0) throw new Error("活动统计列缺失");
        return [
          table.name,
          {
            timeIndex,
            idIndex,
            lookup: db.prepare(`SELECT operation_time FROM ${table.name} WHERE ${key}=?`).pluck(),
          },
        ] as const;
      })
  );
  const remove = db.prepare("DELETE FROM operation_daily_counts WHERE end_ms>? AND start_ms<=?");
  return {
    tables: ["operation_daily_counts"],
    apply(changes) {
      if (changes === undefined) {
        const removed = db.prepare("DELETE FROM operation_daily_counts").run().changes;
        return removed ? ["operation_daily_counts"] : [];
      }
      const operations = changes.filter(row => sources.has(row.table));
      if (!operations.length) return [];
      let clear = false;
      const times = new Set<NativeScalar>();
      for (const row of operations) {
        const source = sources.get(row.table);
        if (!source) throw new Error("活动统计来源缺失");
        const { timeIndex, idIndex, lookup } = source;
        const values: Array<NativeScalar | undefined> = [
          row.oldValues[timeIndex],
          row.newValues[timeIndex],
        ].filter(value => value !== undefined);
        if (!values.length) {
          const id = row.newValues[idIndex] ?? row.oldValues[idIndex];
          if (typeof id !== "number" && typeof id !== "bigint" && typeof id !== "string") {
            clear = true;
            break;
          }
          values.push(lookup.get(id) as NativeScalar | undefined);
        }
        for (const value of values) {
          if (typeof value !== "bigint" && (typeof value !== "number" || !Number.isFinite(value))) {
            clear = true;
            break;
          }
          times.add(value);
        }
      }
      if (clear) db.prepare("DELETE FROM operation_daily_counts").run();
      else for (const time of times) remove.run(time, time);
      // 来源触发器可能已清掉缓存，依然返回其读取失效回执。
      return ["operation_daily_counts"];
    },
  };
}
