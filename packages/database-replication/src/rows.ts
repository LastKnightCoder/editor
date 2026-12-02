import { Buffer, encodeUtf8, decodeUtf8 } from "./bytes";
import type Database from "better-sqlite3";
import {
  canonicalJson,
  compareText,
  readLogicalRows,
  readSqlValue,
  referenceKey,
  valueReferences,
} from "@tau/db-schema/replication";
import type {
  LogicalRow,
  ReplicaEvent,
  ReplicationProfile,
  RowReference,
  SqlValue,
} from "@tau/db-schema/replication";
import type { IdentityBinding } from "./physical";

export const ROW_STORAGE_FORMAT = Buffer.from("replica-rows-v1");

/** 先读取长度再取载荷，行数相同的大历史页不能突破原生传输预算。 */
export function replicaRowsPageSql(
  projection: "baseline" | "COALESCE(materialized,baseline)",
  size: number,
  after?: string
): string {
  if (
    !["baseline", "COALESCE(materialized,baseline)"].includes(projection) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 1000 ||
    (after !== undefined && typeof after !== "string")
  )
    throw new Error("复制分页参数无效");
  const bytes =
      projection === "baseline"
        ? "length(baseline)"
        : "COALESCE(length(materialized),length(baseline))",
    cursor =
      after === undefined
        ? ""
        : `AND row_key>CAST(X'${Buffer.from(after).toString("hex")}' AS TEXT)`;
  return `WITH candidates AS MATERIALIZED (
    SELECT row_key,${bytes} AS bytes FROM replica_rows WHERE ${projection} IS NOT NULL ${cursor} ORDER BY row_key LIMIT ${size}
  ), bounded AS (
    SELECT row_key,SUM(bytes+1) OVER(ORDER BY row_key) AS bytes FROM candidates
  ) SELECT row_key,${projection} AS payload FROM replica_rows WHERE row_key IN (
    SELECT row_key FROM bounded WHERE bytes<=${4 * 1024 * 1024 - 1} OR row_key=(SELECT MIN(row_key) FROM candidates)
  ) ORDER BY row_key`;
}

/** 逻辑版本按行耐久保存，普通写入不重写全库状态大对象。 */
export class ReplicaRows {
  constructor(
    readonly db: Database.Database,
    readonly profile: ReplicationProfile
  ) {}
  private decode(bytes: Buffer): LogicalRow {
    const row = readLogicalRows([JSON.parse(decodeUtf8(bytes))], this.profile)[0];
    if (!row) throw new Error("复制行状态丢失");
    return row;
  }
  current(ref: RowReference): LogicalRow | undefined {
    const bytes = this.db
      .prepare("SELECT COALESCE(materialized,baseline) FROM replica_rows WHERE row_key=?")
      .pluck()
      .get(referenceKey(ref)) as Buffer | undefined;
    return bytes && this.decode(bytes);
  }
  byReference(ref: RowReference): IdentityBinding | undefined {
    const local = this.db
      .prepare(
        "SELECT local_key FROM replica_identity WHERE table_name=? AND global_key=? AND birth=?"
      )
      .pluck()
      .get(ref.table, ref.key, ref.birth) as string | undefined;
    if (!local) return undefined;
    const values: unknown = JSON.parse(local);
    if (!Array.isArray(values)) throw new Error("复制本机身份损坏");
    return { ref, local: values.map(readSqlValue) };
  }
  baselineCount(): number {
    const count = Number(
      this.db.prepare("SELECT count(*) FROM replica_rows WHERE baseline IS NOT NULL").pluck().get()
    );
    if (!Number.isSafeInteger(count)) throw new Error("复制基线行数超出范围");
    return count;
  }
  *baselinePages(size = 500): Generator<LogicalRow[]> {
    yield* this.pages("baseline", size);
  }
  *currentPages(size = 500): Generator<LogicalRow[]> {
    yield* this.pages("COALESCE(materialized,baseline)", size);
  }
  private *pages(
    projection: "baseline" | "COALESCE(materialized,baseline)",
    size: number
  ): Generator<LogicalRow[]> {
    if (!Number.isSafeInteger(size) || size < 1 || size > 1000) throw new Error("复制分页大小无效");
    let after: string | undefined;
    for (;;) {
      const page = this.db.prepare(replicaRowsPageSql(projection, size, after)).all() as {
        row_key: string;
        payload: Buffer;
      }[];
      if (!page.length) return;
      after = page.at(-1)?.row_key;
      yield page.map(row => this.decode(row.payload));
    }
  }
  stage(rows: readonly LogicalRow[]): number {
    const find = this.db.prepare("SELECT baseline FROM replica_rows WHERE row_key=?").pluck();
    const insert = this.db.prepare(
      "INSERT INTO replica_rows(row_key,table_name,global_key,birth,baseline) VALUES(?,?,?,?,?)"
    );
    let count = 0;
    for (const row of rows) {
      const key = referenceKey(row.ref),
        bytes = encodeUtf8(canonicalJson(row));
      const known = find.get(key) as Buffer | undefined;
      if (known) {
        if (!known.equals(bytes)) throw new Error("重复的检查点行内容不同，保留已接纳数据");
      } else {
        insert.run(key, row.ref.table, row.ref.key, row.ref.birth, bytes);
        count++;
      }
    }
    return count;
  }
  all(kind: "baseline" | "current"): LogicalRow[] {
    const projection = kind === "baseline" ? "baseline" : "COALESCE(materialized,baseline)";
    const values = this.db
      .prepare(
        `SELECT ${projection} AS payload FROM replica_rows WHERE ${projection} IS NOT NULL ORDER BY row_key`
      )
      .all() as { payload: Buffer }[];
    return values.map(row => this.decode(row.payload));
  }
  binding(table: string, key: readonly SqlValue[]): IdentityBinding | undefined {
    const value = this.db
      .prepare("SELECT global_key,birth FROM replica_identity WHERE table_name=? AND local_key=?")
      .get(table, canonicalJson(key)) as { global_key: string; birth: string } | undefined;
    return value && { ref: { table, key: value.global_key, birth: value.birth }, local: key };
  }
  referrers(ref: RowReference): LogicalRow[] {
    const owners = this.profile.tables.filter(table =>
      table.fields.some(field =>
        field.codecReferences?.some(
          reference => reference.targetTable === ref.table && reference.required
        )
      )
    );
    const found: LogicalRow[] = [];
    for (const table of owners) {
      const rows = this.db
        .prepare(
          "SELECT COALESCE(materialized,baseline) AS payload FROM replica_rows WHERE table_name=? AND json_extract(CAST(COALESCE(materialized,baseline) AS TEXT),'$.deleted')=0"
        )
        .all(table.name) as { payload: Buffer }[];
      for (const raw of rows) {
        const row = this.decode(raw.payload);
        if (
          table.fields.some(
            field =>
              field.codecReferences &&
              valueReferences(row.fields[field.id]?.value ?? { kind: "values", values: [] }).some(
                reference =>
                  reference.required && referenceKey(reference.target) === referenceKey(ref)
              )
          )
        )
          found.push(row);
      }
    }
    return found;
  }
  relevant(
    events: readonly ReplicaEvent[],
    previousRows: readonly LogicalRow[] = [],
    validationReads: ReadonlySet<string> = new Set()
  ): {
    baseline: LogicalRow[];
    current: LogicalRow[];
    bindings: IdentityBinding[];
  } {
    let validationBacklinks: Map<string, LogicalRow[]> | undefined;
    const validationOwners = (ref: RowReference) => {
      if (!validationReads.has(ref.table)) return [];
      if (!validationBacklinks) {
        validationBacklinks = new Map();
        const owners = this.profile.tables.filter(table =>
          table.fields.some(
            field =>
              field.codecReferences?.some(
                reference => reference.required && validationReads.has(reference.targetTable)
              ) ||
              (field.reference?.required !== false &&
                (validationReads.has(field.reference?.table ?? "") ||
                  Object.values(field.reference?.variants ?? {}).some(name =>
                    validationReads.has(name)
                  ))) ||
              field.jsonReferences?.some(
                reference =>
                  reference.required !== false &&
                  (validationReads.has(reference.targetTable) ||
                    Object.values(reference.variants ?? {}).some(
                      name => name !== null && validationReads.has(name)
                    ))
              )
          )
        );
        for (const table of owners)
          for (const raw of this.db
            .prepare(
              "SELECT COALESCE(materialized,baseline) AS payload FROM replica_rows WHERE table_name=? AND json_extract(CAST(COALESCE(materialized,baseline) AS TEXT),'$.deleted')=0"
            )
            .all(table.name) as { payload: Buffer }[]) {
            const row = this.decode(raw.payload),
              targets = new Set<string>();
            for (const field of Object.values(row.fields))
              for (const reference of valueReferences(field.value))
                if (reference.required && validationReads.has(reference.target.table))
                  targets.add(referenceKey(reference.target));
            for (const key of targets) {
              const list = validationBacklinks.get(key) ?? [];
              list.push(row);
              validationBacklinks.set(key, list);
            }
          }
      }
      return validationBacklinks.get(referenceKey(ref)) ?? [];
    };
    const queue: RowReference[] = [];
    for (const row of previousRows) {
      queue.push(row.ref);
      for (const field of Object.values(row.fields))
        for (const reference of valueReferences(field.value)) queue.push(reference.target);
    }
    for (const event of events)
      for (const mutation of event.mutations) {
        queue.push(mutation.row);
        if (mutation.kind === "delete")
          for (const owner of this.referrers(mutation.row)) queue.push(owner.ref);
        if (mutation.kind === "restore" && mutation.previous) queue.push(mutation.previous);
        if (mutation.kind !== "delete")
          for (const value of Object.values(mutation.fields))
            for (const reference of valueReferences(value)) queue.push(reference.target);
      }
    const seen = new Set<string>(),
      baseline = new Map<string, LogicalRow>(),
      current = new Map<string, LogicalRow>(),
      bindings = new Map<string, IdentityBinding>();
    const related = this.db.prepare(
      "SELECT baseline,COALESCE(materialized,baseline) AS payload FROM replica_rows WHERE table_name=? AND global_key=?"
    );
    const identity = this.db
      .prepare(
        "SELECT local_key FROM replica_identity WHERE table_name=? AND global_key=? AND birth=?"
      )
      .pluck();
    for (let index = 0; index < queue.length; index++) {
      const ref = queue[index];
      if (!ref || seen.has(referenceKey(ref))) continue;
      seen.add(referenceKey(ref));
      for (const owner of validationOwners(ref)) queue.push(owner.ref);
      const local = identity.get(ref.table, ref.key, ref.birth) as string | undefined;
      if (local) {
        const values: unknown = JSON.parse(local);
        if (!Array.isArray(values)) throw new Error("复制本机身份损坏");
        bindings.set(referenceKey(ref), { ref, local: values.map(readSqlValue) });
      }
      for (const value of related.all(ref.table, ref.key) as {
        baseline: Buffer | null;
        payload: Buffer;
      }[]) {
        for (const [kind, bytes] of [
          ["baseline", value.baseline],
          ["current", value.payload],
        ] as const) {
          if (!bytes) continue;
          const row = this.decode(bytes),
            key = referenceKey(row.ref);
          (kind === "baseline" ? baseline : current).set(key, row);
          queue.push(row.ref);
          for (const field of Object.values(row.fields))
            for (const reference of valueReferences(field.value)) queue.push(reference.target);
        }
      }
    }
    const sorted = (rows: Iterable<LogicalRow>) =>
      [...rows].sort((left, right) => compareText(referenceKey(left.ref), referenceKey(right.ref)));
    return {
      baseline: sorted(baseline.values()),
      current: sorted(current.values()),
      bindings: [...bindings.values()],
    };
  }
  seed(rows: readonly LogicalRow[]): void {
    const insert = this.db.prepare(
      "INSERT INTO replica_rows(row_key,table_name,global_key,birth,baseline) VALUES(?,?,?,?,?)"
    );
    for (const row of rows)
      insert.run(
        referenceKey(row.ref),
        row.ref.table,
        row.ref.key,
        row.ref.birth,
        encodeUtf8(canonicalJson(row))
      );
  }
  save(rows: readonly LogicalRow[]): void {
    const insert = this.db.prepare(
      "INSERT INTO replica_rows(row_key,table_name,global_key,birth,materialized) VALUES(?,?,?,?,?) ON CONFLICT(row_key) DO UPDATE SET materialized=CASE WHEN replica_rows.baseline=excluded.materialized THEN NULL ELSE excluded.materialized END WHERE COALESCE(replica_rows.materialized,replica_rows.baseline) IS NOT excluded.materialized"
    );
    for (const row of rows)
      insert.run(
        referenceKey(row.ref),
        row.ref.table,
        row.ref.key,
        row.ref.birth,
        encodeUtf8(canonicalJson(row))
      );
  }
  replace(rows: readonly LogicalRow[], scope?: ReadonlySet<string>): void {
    const keep = new Set(rows.map(row => referenceKey(row.ref)));
    const created = scope
      ? [...scope].map(row_key => ({ row_key }))
      : (this.db.prepare("SELECT row_key FROM replica_rows WHERE baseline IS NULL").all() as {
          row_key: string;
        }[]);
    const remove = this.db.prepare("DELETE FROM replica_rows WHERE row_key=? AND baseline IS NULL");
    for (const row of created) if (!keep.has(row.row_key)) remove.run(row.row_key);
    this.save(rows);
  }
}
