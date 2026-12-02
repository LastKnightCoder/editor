import type Database from "better-sqlite3";
import { Buffer } from "./bytes";
import { canonicalJson, sqlValue } from "@tau/db-schema/replication";
import { withReplicaInstallScope } from "./install-scope";

export type NativeScalar = null | bigint | number | string | Uint8Array;
export interface CapturedRow {
  readonly table: string;
  readonly operation: "insert" | "update" | "delete";
  readonly indirect: boolean;
  readonly primaryKey: readonly boolean[];
  readonly oldValues: readonly (NativeScalar | undefined)[];
  readonly newValues: readonly (NativeScalar | undefined)[];
}
export interface ReplicaDriverRuntime {
  readonly database: Database.Database;
  command(name: string, input?: unknown): unknown;
  fork(input?: string | Uint8Array): ReplicaDriver;
  stamp(): string;
  readTables<T>(body: () => T): { value: T; tables: readonly string[] };
}

/** SQL复制端口；宿主负责实际SQLite连接和原生调用。 */
export class ReplicaDriver {
  readonly db: Database.Database;
  mode = 1;
  constructor(private readonly runtime: ReplicaDriverRuntime) {
    this.db = runtime.database;
    this.db.defaultSafeIntegers();
    this.db.pragma("foreign_keys=ON");
    this.db.function("tau_replica_mode", () => this.mode);
  }
  fork(input?: string | Uint8Array): ReplicaDriver {
    return this.runtime.fork(input);
  }
  private command(name: string, input?: unknown): unknown {
    return this.runtime.command(name, input);
  }
  start(tables: readonly string[]): void {
    this.command("start", tables);
  }
  stop(): void {
    this.command("stop");
  }
  take(): Buffer {
    const bytes = this.command("take");
    if (!Buffer.isBuffer(bytes)) throw new Error("同步捕获载荷无效");
    return bytes;
  }
  startDelta(tables: readonly string[]): void {
    this.command("startDelta", tables);
  }
  takeDelta(): Buffer {
    const bytes = this.command("takeDelta");
    if (!Buffer.isBuffer(bytes)) throw new Error("设备事务增量载荷无效");
    return bytes;
  }
  stopDelta(): void {
    this.command("stopDelta");
  }
  inspect(bytes: Uint8Array): readonly CapturedRow[] {
    const rows = this.command("inspect", Buffer.from(bytes));
    if (!Array.isArray(rows)) throw new Error("同步捕获行无效");
    for (const row of rows) {
      if (
        !row ||
        typeof row !== "object" ||
        typeof row.table !== "string" ||
        !["insert", "update", "delete"].includes(row.operation) ||
        !Array.isArray(row.primaryKey) ||
        !row.primaryKey.every((key: unknown) => typeof key === "boolean") ||
        !Array.isArray(row.oldValues) ||
        !Array.isArray(row.newValues)
      )
        throw new Error("同步原生行格式无效");
      if (
        row.oldValues.length !== row.primaryKey.length ||
        row.newValues.length !== row.primaryKey.length
      )
        throw new Error("同步原生行列数无效");
      for (const value of [...row.oldValues, ...row.newValues])
        if (
          value !== undefined &&
          value !== null &&
          typeof value !== "bigint" &&
          typeof value !== "number" &&
          typeof value !== "string" &&
          !(value instanceof Uint8Array) &&
          !Buffer.isBuffer(value)
        )
          throw new Error("同步原生值无效");
    }
    return rows as CapturedRow[];
  }
  diff(before: Uint8Array, tables: readonly string[]): Buffer {
    const result = this.command("diff", { before: Buffer.from(before), tables });
    if (!Buffer.isBuffer(result)) throw new Error("同步差量无效");
    return result;
  }
  apply(bytes: Uint8Array): void {
    withReplicaInstallScope(this.db, () => {
      const value = this.command("apply", Buffer.from(bytes));
      if (!value || typeof value !== "object" || !Object.hasOwn(value, "status"))
        throw new Error("同步回放回执无效");
      const status: unknown = Reflect.get(value, "status");
      if (status !== 0) throw new Error(`同步原生回放失败: ${String(status)}`);
    });
  }
  /** 本机原始捕获已包含来源触发器结果；仅在隔离规划观察中还原。 */
  applyCaptured(bytes: Uint8Array): void {
    withReplicaInstallScope(this.db, () => {
      const value = this.command("applyCaptured", Buffer.from(bytes));
      if (!value || typeof value !== "object" || Reflect.get(value, "status") !== 0)
        throw new Error("本机捕获还原失败，原批次保留");
    });
  }
  stamp(): string {
    return this.runtime.stamp();
  }
  applyVerified(bytes: Uint8Array, tables: readonly string[]): void {
    this.runVerified(this.inspect(bytes), tables, () => this.apply(bytes));
  }
  runVerified(
    expectedRows: readonly CapturedRow[],
    tables: readonly string[],
    body: () => void
  ): void {
    const normalized = (rows: readonly CapturedRow[]) =>
      rows
        .map(row =>
          canonicalJson([
            row.table,
            row.operation,
            row.primaryKey,
            row.oldValues.map(value => (value === undefined ? ["missing"] : sqlValue(value))),
            row.newValues.map(value => (value === undefined ? ["missing"] : sqlValue(value))),
          ])
        )
        .sort();
    const expected = normalized(expectedRows);
    this.start(tables);
    try {
      body();
      if (canonicalJson(normalized(this.inspect(this.take()))) !== canonicalJson(expected))
        throw new Error("复制安装产生未计划的事实副作用，保留原输入并回滚");
    } finally {
      this.stop();
    }
  }
  readTables<T>(body: () => T): { value: T; tables: readonly string[] } {
    return this.runtime.readTables(body);
  }
  close(): void {
    this.db.close();
  }
}
