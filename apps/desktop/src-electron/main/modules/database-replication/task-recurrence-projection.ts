import type Database from "better-sqlite3";
import { jsonValueReplicaCodec, standardReplicaCodecs } from "@tau/collaboration/replication";
import {
  readTaskRecurrenceRule,
  type TaskOccurrenceState,
  type TaskRecurrenceRule,
} from "@tau/shared/task-assistant";
import type { ReplicaCodecs, ReplicationProfile } from "@tau/db-schema/replication";
import type { CapturedRow, NativeScalar } from "./driver";
import type { ReplicaProjector } from "@tau/database-replication/projections";
import { dateTime, localDate } from "../task-assistant/common";

export const taskRecurrenceReplicaCodecs: ReplicaCodecs = {
  ...standardReplicaCodecs,
  "task-recurrence@1": jsonValueReplicaCodec(value => {
    readTaskRecurrenceRule(value);
  }),
};

interface Owner {
  todo_item_id: bigint;
  todo_created_at: bigint;
}
interface History {
  series_id: string;
  effective_date: string;
  rule_json: string | null;
  create_time: bigint;
  rule_create_time: bigint | null;
  rule_update_time: bigint | null;
}
export const taskRecurrenceRuleColumns = [
  "type",
  "interval",
  "weekdays",
  "month_day",
  "year_month",
  "year_day",
  "exclude_holidays",
  "start_date",
  "end_date",
  "max_occurrences",
] as const;
export function taskRecurrenceRuleValues(
  rule: TaskRecurrenceRule
): readonly (string | bigint | null)[] {
  return [
    rule.type,
    BigInt(rule.interval),
    rule.weekdays ? JSON.stringify(rule.weekdays) : null,
    rule.monthDay == null ? null : BigInt(rule.monthDay),
    rule.yearMonth == null ? null : BigInt(rule.yearMonth),
    rule.yearDay == null ? null : BigInt(rule.yearDay),
    rule.excludeHolidays ? 1n : 0n,
    BigInt(dateTime(rule.startDate)),
    rule.endDate ? BigInt(dateTime(rule.endDate)) : null,
    rule.maxOccurrences == null ? null : BigInt(rule.maxOccurrences),
  ];
}
const ruleColumns = taskRecurrenceRuleColumns;
const ruleValues = taskRecurrenceRuleValues;
function sameValues(left: readonly unknown[], right: readonly unknown[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** 只从规范事实生成本机读取行；未接管的孤立旧行不在清理范围内。 */
export function taskRecurrenceProjection(
  db: Database.Database,
  profile: ReplicationProfile,
  today: () => string = () => localDate(Date.now())
): ReplicaProjector {
  const facts = new Map(profile.tables.map(table => [table.name, table]));
  if (
    ["todo_item", "todo_recurrence_history", "todo_occurrence_override"].some(
      table => !facts.has(table)
    ) ||
    ["todo_recurrence", "todo_recurrence_completion"].some(table => facts.has(table))
  )
    throw new Error("周期读取投影要求历史和例外为唯一复制权威");
  const changed = new Set<string>();
  const run = (table: string, sql: string, values: readonly (string | bigint | null)[] = []) => {
    const result = db.prepare(sql).run(...values);
    if (result.changes) changed.add(table);
    return result;
  };
  const receipt = (owner: Owner) =>
    db
      .prepare(
        "SELECT recurrence_id FROM todo_recurrence_projection_state WHERE todo_item_id=? AND todo_created_at=?"
      )
      .get(owner.todo_item_id, owner.todo_created_at) as
      | { recurrence_id: bigint | null }
      | undefined;
  const drop = (owner: Owner, id: bigint | null) => {
    if (id === null) return;
    const current = db.prepare("SELECT todo_item_id FROM todo_recurrence WHERE id=?").get(id) as
      | { todo_item_id: bigint }
      | undefined;
    if (current && current.todo_item_id !== owner.todo_item_id)
      throw new Error("周期读取地址已被其他对象占用，原资料保留");
    run(
      "todo_recurrence_completion",
      "DELETE FROM todo_recurrence_completion WHERE recurrence_id=?",
      [id]
    );
    if (current) run("todo_recurrence", "DELETE FROM todo_recurrence WHERE id=?", [id]);
  };
  const materialize = (owner: Owner, day: string) => {
    const adopted = receipt(owner);
    const item = db
      .prepare("SELECT create_time,update_time FROM todo_item WHERE id=?")
      .get(owner.todo_item_id) as { create_time: bigint; update_time: bigint } | undefined;
    const history = db
      .prepare(
        "SELECT series_id,effective_date,rule_json,create_time,rule_create_time,rule_update_time FROM todo_recurrence_history WHERE todo_item_id=? AND todo_created_at=? ORDER BY effective_date"
      )
      .all(owner.todo_item_id, owner.todo_created_at) as History[];
    if (!item || item.create_time !== owner.todo_created_at || !history.length) {
      if (adopted) {
        drop(owner, adopted.recurrence_id);
        run(
          "todo_recurrence_projection_state",
          "DELETE FROM todo_recurrence_projection_state WHERE todo_item_id=? AND todo_created_at=?",
          [owner.todo_item_id, owner.todo_created_at]
        );
      }
      return;
    }
    const segments = history.map(row => ({
      ...row,
      rule: readTaskRecurrenceRule(row.rule_json === null ? null : JSON.parse(row.rule_json)),
    }));
    const active = segments.findLast(segment => segment.effective_date <= day),
      current = active?.rule
        ? active
        : segments.find(segment => segment.effective_date > day && segment.rule);
    const existing = db
      .prepare("SELECT * FROM todo_recurrence WHERE todo_item_id=?")
      .get(owner.todo_item_id) as Record<string, NativeScalar> | undefined;
    const desired = new Map<
      bigint,
      { completed: bigint | null; skipped: bigint; time: bigint | null; fallback: bigint }
    >();
    for (const row of db
      .prepare(
        "SELECT series_id,occurrence_date,state_json,update_time FROM todo_occurrence_override WHERE todo_item_id=? AND todo_created_at=?"
      )
      .all(owner.todo_item_id, owner.todo_created_at) as {
      series_id: string;
      occurrence_date: string;
      state_json: string;
      update_time: bigint;
    }[]) {
      const segment = segments.findLast(value => value.effective_date <= row.occurrence_date);
      if (!segment?.rule || segment.series_id !== row.series_id) continue;
      const state = JSON.parse(row.state_json) as TaskOccurrenceState;
      if (state.completedAt == null && state.skipped !== true) continue;
      desired.set(BigInt(dateTime(row.occurrence_date)), {
        completed: state.completedAt == null ? null : BigInt(state.completedAt),
        skipped: state.skipped ? 1n : 0n,
        time: state.completionCreatedAt === undefined ? null : BigInt(state.completionCreatedAt),
        fallback: row.update_time,
      });
    }
    if (!adopted && existing) {
      const expected = current?.rule && ruleValues(current.rule);
      if (
        !current ||
        !expected ||
        current.rule_create_time === null ||
        current.rule_update_time === null ||
        existing.create_time !== current.rule_create_time ||
        existing.update_time !== current.rule_update_time ||
        !sameValues(
          ruleColumns.map(column => existing[column]),
          expected
        )
      )
        throw new Error("遗留周期规则尚未完成事实准备，原资料保留");
      for (const row of db
        .prepare(
          "SELECT scheduled_date,completed_at,skipped,create_time FROM todo_recurrence_completion WHERE recurrence_id=?"
        )
        .all(existing.id) as {
        scheduled_date: bigint;
        completed_at: bigint | null;
        skipped: bigint;
        create_time: bigint;
      }[]) {
        const fact = desired.get(row.scheduled_date);
        if (
          !fact ||
          fact.completed !== row.completed_at ||
          fact.skipped !== row.skipped ||
          fact.time === null ||
          fact.time !== row.create_time
        )
          throw new Error("遗留周期完成行尚未完成事实准备，原资料保留");
      }
    }
    let id: bigint | null = typeof existing?.id === "bigint" ? existing.id : null;
    if (adopted?.recurrence_id != null && adopted.recurrence_id !== id)
      drop(owner, adopted.recurrence_id);
    if (!current?.rule) {
      if (id !== null) drop(owner, id);
      id = null;
    } else {
      const values = ruleValues(current.rule);
      if (id === null) {
        const time = current.rule_create_time ?? current.create_time;
        id = run(
          "todo_recurrence",
          `INSERT INTO todo_recurrence(id,todo_item_id,${ruleColumns.join(",")},create_time,update_time) VALUES((SELECT max(coalesce((SELECT max(id) FROM todo_recurrence),0),coalesce((SELECT seq FROM sqlite_sequence WHERE name='todo_recurrence'),0),coalesce((SELECT max(recurrence_id) FROM todo_recurrence_completion),0))+1),${Array(13).fill("?").join(",")})`,
          [owner.todo_item_id, ...values, time, current.rule_update_time ?? item.update_time]
        ).lastInsertRowid as bigint;
      } else if (
        !sameValues(
          ruleColumns.map(column => existing?.[column]),
          values
        ) ||
        (current.rule_create_time !== null && existing?.create_time !== current.rule_create_time) ||
        (current.rule_update_time !== null && existing?.update_time !== current.rule_update_time)
      )
        run(
          "todo_recurrence",
          `UPDATE todo_recurrence SET ${ruleColumns.map(column => `${column}=?`).join(",")},create_time=?,update_time=? WHERE id=?`,
          [
            ...values,
            current.rule_create_time ??
              (typeof existing?.create_time === "bigint"
                ? existing.create_time
                : current.create_time),
            current.rule_update_time ?? item.update_time,
            id,
          ]
        );
      for (const row of db
        .prepare(
          "SELECT scheduled_date,completed_at,skipped,create_time FROM todo_recurrence_completion WHERE recurrence_id=?"
        )
        .all(id) as {
        scheduled_date: bigint;
        completed_at: bigint | null;
        skipped: bigint;
        create_time: bigint;
      }[]) {
        const next = desired.get(row.scheduled_date);
        if (!next)
          run(
            "todo_recurrence_completion",
            "DELETE FROM todo_recurrence_completion WHERE recurrence_id=? AND scheduled_date=?",
            [id, row.scheduled_date]
          );
        else if (
          next.completed !== row.completed_at ||
          next.skipped !== row.skipped ||
          (next.time !== null && next.time !== row.create_time)
        )
          run(
            "todo_recurrence_completion",
            "UPDATE todo_recurrence_completion SET completed_at=?,skipped=?,create_time=? WHERE recurrence_id=? AND scheduled_date=?",
            [next.completed, next.skipped, next.time ?? row.create_time, id, row.scheduled_date]
          );
        desired.delete(row.scheduled_date);
      }
      for (const [date, next] of desired)
        run(
          "todo_recurrence_completion",
          "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,skipped,create_time) VALUES(?,?,?,?,?)",
          [id, date, next.completed, next.skipped, next.time ?? next.fallback]
        );
    }
    if (!adopted || adopted.recurrence_id !== id)
      run(
        "todo_recurrence_projection_state",
        "INSERT INTO todo_recurrence_projection_state(todo_item_id,todo_created_at,recurrence_id) VALUES(?,?,?) ON CONFLICT(todo_item_id) DO UPDATE SET todo_created_at=excluded.todo_created_at,recurrence_id=excluded.recurrence_id",
        [owner.todo_item_id, owner.todo_created_at, id]
      );
  };
  const ownersOf = (changes: readonly CapturedRow[] | undefined): Owner[] => {
    if (!changes)
      return db
        .prepare(
          "SELECT todo_item_id,todo_created_at FROM todo_recurrence_history UNION SELECT todo_item_id,todo_created_at FROM todo_recurrence_projection_state"
        )
        .all() as Owner[];
    const owners = new Map<string, Owner>();
    for (const change of changes) {
      if (
        !["todo_item", "todo_recurrence_history", "todo_occurrence_override"].includes(change.table)
      )
        continue;
      const table = facts.get(change.table);
      if (!table) throw new Error("周期事实声明缺失");
      const field = (name: string) => {
        const index = table.columns.findIndex(column => column.name === name);
        return change.newValues[index] ?? change.oldValues[index];
      };
      let owner: Owner | undefined;
      if (change.table === "todo_item") {
        const id = field("id");
        owner = db
          .prepare(
            "SELECT id AS todo_item_id,create_time AS todo_created_at FROM todo_item WHERE id=?"
          )
          .get(id) as Owner | undefined;
        owner ??= db
          .prepare(
            "SELECT todo_item_id,todo_created_at FROM todo_recurrence_projection_state WHERE todo_item_id=?"
          )
          .get(id) as Owner | undefined;
      } else {
        const id = field("todo_item_id"),
          birth = field("todo_created_at");
        if (typeof id === "bigint" && typeof birth === "bigint")
          owner = { todo_item_id: id, todo_created_at: birth };
        else if (change.table === "todo_recurrence_history")
          owner = db
            .prepare(
              "SELECT todo_item_id,todo_created_at FROM todo_recurrence_history WHERE series_id=?"
            )
            .get(field("series_id")) as Owner | undefined;
      }
      if (owner) owners.set(`${owner.todo_item_id}:${owner.todo_created_at}`, owner);
    }
    return [...owners.values()];
  };
  return {
    tables: ["todo_recurrence", "todo_recurrence_completion", "todo_recurrence_projection_state"],
    apply(changes) {
      changed.clear();
      const day = today();
      for (const owner of ownersOf(changes)) materialize(owner, day);
      for (const change of changes ?? []) {
        if (change.table === "todo_recurrence_history") changed.add("todo_recurrence");
        if (
          change.table === "todo_recurrence_history" ||
          change.table === "todo_occurrence_override"
        )
          changed.add("todo_recurrence_completion");
      }
      return [...changed];
    },
  };
}
