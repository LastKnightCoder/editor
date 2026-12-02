import { Buffer } from "./bytes";
import type Database from "better-sqlite3";
import {
  canonicalJson,
  nativeValue,
  sqlValue,
  type ReplicaCodecs,
  type ReplicaSqlRow,
  type ReplicationProfile,
  type SqlValue,
} from "@tau/db-schema/replication";
import type { CapturedRow, NativeScalar } from "./driver";
import { quoteIdentifier as q } from "./catalog";

export interface ReplicaRowAddress {
  readonly table: string;
  readonly key: readonly SqlValue[];
}
const addressKey = (address: ReplicaRowAddress) => canonicalJson([address.table, address.key]);
const bound = (value: SqlValue) => {
  const native = nativeValue(value);
  return native instanceof Uint8Array ? Buffer.from(native) : native;
};

export function codecAdmissionChanges(
  profile: ReplicationProfile,
  changes: readonly CapturedRow[]
): ReplicaRowAddress[] {
  return changes.flatMap(change => {
    const table = profile.tables.find(table => table.name === change.table);
    if (!table) return [];
    return [change.oldValues, change.newValues].flatMap(values => {
      const key = table.primaryKey.map(
        column => values[table.columns.findIndex(item => item.name === column)]
      );
      return key.some(value => value === undefined)
        ? []
        : [{ table: table.name, key: key.map(value => sqlValue(value as NativeScalar)) }];
    });
  });
}

/** 校验结果只在事务确认后记忆；记录实际读取的行，使后来改写祖先也会重验引用者。 */
export class CodecRowAdmissions {
  readonly readTables: ReadonlySet<string>;
  private readonly checks = new Map<string, { address: ReplicaRowAddress; reads: Set<string> }>();
  private readonly dependents = new Map<string, Set<string>>();
  private initialized = false;
  private readonly validators: Map<string, NonNullable<ReplicaCodecs[string]["rowValidation"]>[]>;
  private readonly readStatements = new Map<string, Database.Statement>();
  constructor(
    private readonly db: Database.Database,
    private readonly profile: ReplicationProfile,
    codecs: ReplicaCodecs
  ) {
    this.validators = new Map(
      profile.tables.flatMap(table => {
        const rules = [
          ...new Set(
            table.fields.flatMap(field => {
              const rule = field.codec ? codecs[field.codec]?.rowValidation : undefined;
              return rule ? [rule] : [];
            })
          ),
        ];
        for (const rule of rules)
          if (
            !rule ||
            new Set(rule.reads).size !== rule.reads.length ||
            rule.reads.some(name => !profile.tables.some(table => table.name === name))
          )
            throw new Error("存储类型校验缺少已声明的事实表");
        return rules.length ? [[table.name, rules] as const] : [];
      })
    );
    this.readTables = new Set(
      [...this.validators.values()].flatMap(rules => rules.flatMap(rule => rule.reads))
    );
  }
  private read(address: ReplicaRowAddress): ReplicaSqlRow | undefined {
    const table = this.profile.tables.find(table => table.name === address.table);
    if (!table || address.key.length !== table.primaryKey.length)
      throw new Error("存储类型校验读取地址无效");
    let statement = this.readStatements.get(table.name);
    if (!statement) {
      statement = this.db
        .prepare(
          `SELECT * FROM ${q(table.name)} WHERE ${table.primaryKey.map(column => `${q(column)} IS ?`).join(" AND ")}`
        )
        .safeIntegers(true);
      this.readStatements.set(table.name, statement);
    }
    const row = statement.get(...address.key.map(bound)) as
      | Record<string, NativeScalar>
      | undefined;
    return (
      row &&
      Object.fromEntries(
        table.columns
          .filter(column => !table.columnScopes[column.name])
          .map(column => [column.name, sqlValue(row[column.name] ?? null)])
      )
    );
  }
  invalidate(): void {
    this.initialized = false;
    this.checks.clear();
    this.dependents.clear();
  }
  prepare(changes?: readonly ReplicaRowAddress[]): () => void {
    if (!this.validators.size) return () => undefined;
    const affected = new Map<string, ReplicaRowAddress>(),
      full = !this.initialized || changes === undefined;
    if (full)
      for (const name of this.validators.keys()) {
        const table = this.profile.tables.find(table => table.name === name);
        if (!table) throw new Error("存储类型校验表缺失");
        for (const row of this.db
          .prepare(`SELECT ${table.primaryKey.map(q).join(",")} FROM ${q(name)}`)
          .safeIntegers(true)
          .iterate() as Iterable<Record<string, NativeScalar>>) {
          const address = {
            table: name,
            key: table.primaryKey.map(column => sqlValue(row[column] ?? null)),
          };
          affected.set(addressKey(address), address);
        }
      }
    else
      for (const address of changes ?? []) {
        const key = addressKey(address);
        if (this.validators.has(address.table)) affected.set(key, address);
        for (const dependent of this.dependents.get(key) ?? []) {
          const check = this.checks.get(dependent);
          if (check) affected.set(dependent, check.address);
        }
      }
    const staged = new Map<
      string,
      { address: ReplicaRowAddress; reads: Set<string> } | undefined
    >();
    for (const [key, address] of affected) {
      const row = this.read(address);
      if (!row) {
        staged.set(key, undefined);
        continue;
      }
      const reads = new Set<string>();
      for (const rule of this.validators.get(address.table) ?? [])
        rule.validate(row, (table, key) => {
          if (!rule.reads.includes(table)) throw new Error("存储类型校验越出声明的读取范围");
          const target = { table, key };
          reads.add(addressKey(target));
          return this.read(target);
        });
      staged.set(key, { address, reads });
    }
    return () => {
      if (full) {
        this.checks.clear();
        this.dependents.clear();
      }
      for (const [key, next] of staged) {
        for (const dependency of this.checks.get(key)?.reads ?? []) {
          const owners = this.dependents.get(dependency);
          owners?.delete(key);
          if (!owners?.size) this.dependents.delete(dependency);
        }
        this.checks.delete(key);
        if (!next) continue;
        this.checks.set(key, next);
        for (const dependency of next.reads) {
          const owners = this.dependents.get(dependency) ?? new Set<string>();
          owners.add(key);
          this.dependents.set(dependency, owners);
        }
      }
      this.initialized = true;
    };
  }
}
