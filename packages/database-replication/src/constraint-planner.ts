import { Buffer } from "./bytes";
import {
  referenceKey,
  replicationTable,
  valueReferences,
  sqlValue,
} from "@tau/db-schema/replication";
import type {
  LogicalRow,
  ReplicaCodecs,
  ReplicationProfile,
  ValidationIssue,
  FieldValue,
  SqlValue,
} from "@tau/db-schema/replication";
import { ReplicaDriver, type NativeScalar } from "./driver";
import { ChunkedBlobVerifier } from "./chunked-blobs";
import { quoteIdentifier } from "./catalog";
import { CodecRowAdmissions, type ReplicaRowAddress } from "./codec-admissions";
import {
  bindValue,
  PhysicalRows,
  validateImplicitReferences,
  validationIssue,
  type IdentityBinding,
  localKey,
} from "./physical";

/** 规划只创建一次约束副本，每个候选事务失败时由 SQLite 保存点恢复。 */
export class ReplicaConstraintPlanner {
  #initialized = false;
  #accepted = new Map<string, LogicalRow>();
  #bindings: readonly IdentityBinding[];
  readonly #original: Set<string>;
  readonly codecs: ReplicaCodecs;
  #physical: PhysicalRows | undefined;
  readonly #bindingIndex: ReadonlyMap<string, IdentityBinding>;
  readonly #dependentColumns = new WeakMap<LogicalRow, readonly string[]>();
  readonly #admissions: CodecRowAdmissions;
  constructor(
    readonly driver: ReplicaDriver,
    readonly profile: ReplicationProfile,
    bindings: readonly IdentityBinding[],
    codecs: ReplicaCodecs,
    readonly incompleteManifests: ReadonlySet<string> = new Set(),
    private readonly localDatabase = driver.db
  ) {
    this.#admissions = new CodecRowAdmissions(driver.db, profile, codecs);
    this.#bindings = bindings;
    this.#bindingIndex = new Map(bindings.map(binding => [referenceKey(binding.ref), binding]));
    this.#original = new Set(bindings.map(binding => referenceKey(binding.ref)));
    this.codecs = Object.fromEntries(
      Object.entries(codecs).map(([id, codec]) => {
        const decoded = new WeakMap<FieldValue, readonly SqlValue[]>();
        return [
          id,
          {
            ...codec,
            toSql(value: FieldValue) {
              let sql = decoded.get(value);
              if (!sql) {
                sql = codec.toSql(value);
                decoded.set(value, sql);
              }
              return sql;
            },
          },
        ];
      })
    );
  }
  validate(rows: readonly LogicalRow[]): ValidationIssue | undefined {
    try {
      const physical =
        this.#physical ??
        new PhysicalRows(
          this.profile,
          rows,
          this.#bindings,
          this.driver.db,
          this.codecs,
          undefined,
          undefined,
          this.localDatabase
        );
      if (this.#physical) physical.updateRows(rows);
      else this.#physical = physical;
      this.#bindings = physical.bindings;
      const next = new Map(rows.map(row => [referenceKey(row.ref), row]));
      const dirty = new Set(
        [...this.#accepted.keys(), ...next.keys()].filter(
          key => this.#accepted.get(key) !== next.get(key)
        )
      );
      if (!this.#initialized)
        for (const binding of this.#bindings) dirty.add(referenceKey(binding.ref));
      let extended = true;
      while (extended) {
        extended = false;
        for (const row of rows) {
          const key = referenceKey(row.ref);
          if (dirty.has(key)) continue;
          let dependencies = this.#dependentColumns.get(row);
          if (!dependencies) {
            const table = replicationTable(this.profile, row.ref.table);
            dependencies = Object.entries(row.fields).flatMap(([id, field]) => {
              if (table.fields.find(definition => definition.id === id)?.codecReferences)
                return valueReferences(field.value)
                  .filter(reference => reference.required)
                  .map(reference => referenceKey(reference.target));
              if (field.value.kind !== "reference") return [];
              const reference = table.fields.find(field => field.id === id)?.reference;
              const target = replicationTable(this.profile, field.value.target.table);
              return reference?.columns.some(column => !target.primaryKey.includes(column))
                ? [referenceKey(field.value.target)]
                : [];
            });
            this.#dependentColumns.set(row, dependencies);
          }
          if (dependencies.some(key => dirty.has(key))) {
            dirty.add(key);
            extended = true;
          }
        }
      }
      const replacements = rows
        .filter(row => !row.deleted && dirty.has(referenceKey(row.ref)))
        .map(row => ({ row, values: physical.values(row) }));
      const database = this.driver.db;
      const blobs = new ChunkedBlobVerifier(database, this.profile),
        changedBlobs: { table: string; key: NativeScalar }[] = [];
      const incomplete = new Set(
        this.#bindings
          .filter(binding => this.incompleteManifests.has(referenceKey(binding.ref)))
          .map(binding => localKey(binding.ref.table, binding.local))
      );
      let confirmAdmission: (() => void) | undefined;
      database.transaction(() => {
        for (const key of dirty) {
          const row = next.get(key) ?? this.#accepted.get(key);
          const original = row ? undefined : this.#bindingIndex.get(key);
          const binding = row ? physical.binding(row.ref) : original;
          if (!binding) throw new Error("约束规划行缺失");
          const table = replicationTable(this.profile, binding.ref.table);
          const ownerColumn = blobs.ownerColumn(table.name);
          if (ownerColumn) {
            const owner = database
              .prepare(
                `SELECT ${quoteIdentifier(ownerColumn)} AS value FROM ${quoteIdentifier(table.name)} WHERE ${table.primaryKey.map(column => `${quoteIdentifier(column)} IS ?`).join(" AND ")}`
              )
              .safeIntegers(true)
              .get(...binding.local.map(bindValue)) as { value: NativeScalar } | undefined;
            if (owner) changedBlobs.push({ table: table.name, key: owner.value });
          }
          database
            .prepare(
              `DELETE FROM ${quoteIdentifier(table.name)} WHERE ${table.primaryKey.map(column => `${quoteIdentifier(column)} IS ?`).join(" AND ")}`
            )
            .run(...binding.local.map(bindValue));
        }
        for (const { row, values } of replacements) {
          const table = replicationTable(this.profile, row.ref.table);
          const ownerColumn = blobs.ownerColumn(table.name);
          if (ownerColumn) {
            const value = values[table.columns.findIndex(column => column.name === ownerColumn)];
            if (value !== undefined) changedBlobs.push({ table: table.name, key: value });
          }
          database
            .prepare(
              `INSERT INTO ${quoteIdentifier(table.name)}(${table.columns.map(column => quoteIdentifier(column.name)).join(",")}) VALUES(${table.columns.map(() => "?").join(",")})`
            )
            .run(
              ...values.map(value => (value instanceof Uint8Array ? Buffer.from(value) : value))
            );
        }
        const foreignKeys = database.pragma("foreign_key_check") as Record<string, unknown>[];
        if (foreignKeys.length) throw new Error("FOREIGN KEY constraint failed");
        validateImplicitReferences(database, this.profile);
        blobs.validateOwners(changedBlobs, (table, key) =>
          incomplete.has(localKey(table.name, [sqlValue(key)]))
        );
        const addresses: ReplicaRowAddress[] = [];
        for (const key of dirty) {
          const row = next.get(key) ?? this.#accepted.get(key),
            binding = row ? physical.binding(row.ref) : this.#bindingIndex.get(key);
          if (binding) addresses.push({ table: binding.ref.table, key: binding.local });
        }
        confirmAdmission = this.#admissions.prepare(addresses);
      })();
      confirmAdmission?.();
      this.#accepted = next;
      this.#initialized = true;
      return undefined;
    } catch (error) {
      return validationIssue(error);
    }
  }
  result(rows: readonly LogicalRow[]): {
    driver: ReplicaDriver;
    bindings: readonly IdentityBinding[];
  } {
    if (!this.#initialized) throw new Error("约束规划尚未完成");
    const keys = new Set(rows.map(row => referenceKey(row.ref)));
    for (const row of rows)
      for (const field of Object.values(row.fields))
        for (const reference of valueReferences(field.value))
          keys.add(referenceKey(reference.target));
    return {
      driver: this.driver,
      bindings: this.#bindings.filter(
        binding =>
          this.#original.has(referenceKey(binding.ref)) || keys.has(referenceKey(binding.ref))
      ),
    };
  }
}
