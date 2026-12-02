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
import {
  CodecAdmissionMemo,
  admissionRowSignature,
  type AdmissionRead,
} from "./codec-admission-memo";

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

/** 提交后登记读取依赖；纯校验只按输入与实际读取摘要复用，祖先改变仍重验引用者。 */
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
  private read(address: ReplicaRowAddress) {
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
    const original = statement.get(...address.key.map(bound)) as
      | Record<string, NativeScalar>
      | undefined;
    const columns = table.columns
      .filter(column => !table.columnScopes[column.name])
      .map(column => column.name);
    const row =
      original &&
      Object.fromEntries(
        columns.map(column => {
          const value = original[column] ?? null;
          return [column, value instanceof Uint8Array ? new Uint8Array(value) : value];
        })
      );
    let sql: ReplicaSqlRow | undefined, signature: string | undefined;
    return {
      exists: row !== undefined,
      bytes: columns.reduce((size, column) => {
        const value = row?.[column];
        return (
          size +
          column.length * 2 +
          64 +
          (value instanceof Uint8Array
            ? value.byteLength * 5
            : typeof value === "string"
              ? value.length * 2
              : 16)
        );
      }, 64),
      sql() {
        if (!row) return;
        return (sql ??= Object.fromEntries(
          columns.map(column => [column, sqlValue(row[column] ?? null)])
        ));
      },
      signature() {
        return (signature ??= admissionRowSignature(row, columns));
      },
    };
  }
  invalidate(): void {
    this.initialized = false;
    this.checks.clear();
    this.dependents.clear();
  }
  prepare(changes?: readonly ReplicaRowAddress[]): () => void {
    if (!this.validators.size) return () => undefined;
    // 校验只读同一事务快照；下一次 prepare 重新读取，不能沿用旧祖先。
    const memo = CodecAdmissionMemo.for(this.profile);
    const cache = new Map<string, { row: ReturnType<CodecRowAdmissions["read"]>; bytes: number }>();
    let cachedBytes = 0;
    const load = (address: ReplicaRowAddress) => {
      const key = addressKey(address),
        known = cache.get(key);
      if (known) {
        cache.delete(key);
        cache.set(key, known);
        return known.row;
      }
      const row = this.read(address),
        bytes = key.length * 2 + row.bytes;
      if (bytes <= 8 * 1024 * 1024) {
        cache.set(key, { row, bytes });
        cachedBytes += bytes;
        while (cachedBytes > 8 * 1024 * 1024) {
          const first = cache.entries().next().value;
          if (!first) break;
          cache.delete(first[0]);
          cachedBytes -= first[1].bytes;
        }
      }
      return row;
    };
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
      const original = load(address);
      if (!original.exists) {
        staged.set(key, undefined);
        continue;
      }
      const reads = new Set<string>();
      for (const rule of this.validators.get(address.table) ?? []) {
        const key = rule.cacheable ? memo.key(rule, address, original.signature()) : undefined,
          known = key ? memo.get(key) : undefined;
        if (known && known.reads.every(read => load(read.address).signature() === read.signature)) {
          for (const read of known.reads) reads.add(addressKey(read.address));
          continue;
        }
        const recorded = new Map<string, AdmissionRead>();
        const result: unknown = rule.validate(original.sql() ?? {}, (table, key) => {
          if (!rule.reads.includes(table)) throw new Error("存储类型校验越出声明的读取范围");
          const target = { table, key };
          reads.add(addressKey(target));
          const value = load(target);
          if (rule.cacheable)
            recorded.set(addressKey(target), {
              address: { table, key: key.map(value => ({ ...value })) },
              signature: value.signature(),
            });
          return value.sql();
        });
        if (
          result &&
          (typeof result === "object" || typeof result === "function") &&
          "then" in result
        ) {
          // 当前调用已同步失败，消费异步尾部，避免进程出现未处理拒绝。
          void Promise.resolve(result).catch(() => undefined);
          throw new Error("存储类型校验必须同步完成");
        }
        if (key) memo.set(key, [...recorded.values()]);
      }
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
