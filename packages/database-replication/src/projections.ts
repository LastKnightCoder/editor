import { Buffer } from "./bytes";
import type Database from "better-sqlite3";
import {
  canonicalJson,
  sqlValue,
  type ReplicationProfile,
  type TablePolicy,
} from "@tau/db-schema/replication";
import type { CapturedRow, ReplicaDriver } from "./driver";
import { quoteIdentifier } from "./catalog";

export interface ReplicaProjector {
  readonly tables: readonly string[];
  apply(changedFacts: readonly CapturedRow[] | undefined): readonly string[];
}
export type ReplicaProjectorFactory = (
  db: Database.Database,
  profile: ReplicationProfile
) => ReplicaProjector;

/** 派生表只在事实提交的原事务内重建，不成为另一份可竞争的用户事实。 */
export class ReplicaProjections {
  readonly tables: readonly string[];
  readonly #projector: ReplicaProjector | undefined;
  #pending: boolean;
  changeset: Buffer | undefined;
  constructor(
    private readonly driver: ReplicaDriver,
    private readonly profile: ReplicationProfile,
    policies: Readonly<Record<string, TablePolicy>>,
    create: ReplicaProjectorFactory | undefined
  ) {
    this.#projector = create?.(driver.db, profile);
    this.#pending = Boolean(this.#projector);
    const tables = this.#projector?.tables ?? [];
    if (
      !Array.isArray(tables) ||
      new Set(tables).size !== tables.length ||
      (this.#projector && !tables.length)
    )
      throw new Error("复制派生表集合无效");
    for (const table of tables) {
      if (
        typeof table !== "string" ||
        (policies[table]?.scope !== "projection" &&
          !Object.values(policies[table]?.columnScopes ?? {}).includes("projection"))
      )
        throw new Error("复制派生端口只能更新已声明的投影表或投影列");
      const columns = driver.db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as {
        pk: bigint;
      }[];
      if (!columns.some(column => column.pk > 0n)) throw new Error("复制派生表不存在或缺少主键");
    }
    this.tables = Object.freeze([...tables]);
  }
  get pending() {
    return this.#pending;
  }
  complete() {
    this.#pending = false;
  }
  invalidate() {
    this.#pending = Boolean(this.#projector);
  }
  private facts(bytes: Uint8Array): string {
    return canonicalJson(
      this.driver
        .inspect(bytes)
        .flatMap(row => {
          const table = this.profile.tables.find(table => table.name === row.table);
          const ignored = (index: number) =>
            table?.columnScopes[table.columns[index]?.name ?? ""] === "projection";
          if (
            row.operation === "update" &&
            !row.newValues.some(
              (value, index) => !row.primaryKey[index] && !ignored(index) && value !== undefined
            )
          )
            return [];
          const values = (items: CapturedRow["oldValues"]) =>
            items.map((value, index) =>
              ignored(index) ? ["projection"] : value === undefined ? ["missing"] : sqlValue(value)
            );
          return [
            canonicalJson([
              row.table,
              row.operation,
              row.primaryKey,
              values(row.oldValues),
              values(row.newValues),
            ]),
          ];
        })
        .sort()
    );
  }
  apply(changedFacts: readonly CapturedRow[] | undefined, before?: Uint8Array): readonly string[] {
    this.changeset = undefined;
    if (!this.#projector || (!this.#pending && changedFacts?.length === 0)) return [];
    if (!this.driver.db.inTransaction) throw new Error("复制派生更新必须在原事务内执行");
    let tables: readonly string[] = [];
    let missingReceipt = false;
    const schema = this.driver.db.pragma("schema_version", { simple: true });
    const changes = this.driver.db.prepare("SELECT total_changes()").pluck().get();
    const apply = () => {
      const result = this.#projector?.apply(this.#pending ? undefined : changedFacts);
      if (!Array.isArray(result) || result.some(table => !this.tables.includes(table)))
        throw new Error("复制派生更新未返回声明内的变更表");
      if (this.driver.db.pragma("schema_version", { simple: true }) !== schema)
        throw new Error("复制派生更新不能改变结构");
      const changed = this.driver.db.prepare("SELECT total_changes()").pluck().get() !== changes;
      missingReceipt = changed && !result.length;
      // 原业务可能已经写好投影，仍须保留其读取失效回执。
      tables = [...new Set(result)].sort();
    };
    if (before !== undefined) {
      apply();
      if (this.facts(before) !== this.facts(this.driver.take()))
        throw new Error("复制派生更新意外修改事实，原事务已拒绝");
    } else {
      this.driver.start(this.profile.tables.map(table => table.name));
      try {
        apply();
        const changeset = this.driver.take();
        if (this.facts(changeset) !== "[]")
          throw new Error("复制派生更新意外修改事实，原事务已拒绝");
        this.changeset = changeset;
      } finally {
        this.driver.stop();
      }
    }
    if (missingReceipt) throw new Error("复制派生更新遗漏变更表回执");
    return tables;
  }
}
