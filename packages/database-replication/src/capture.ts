import { Buffer } from "./bytes";
import { randomUUID } from "./crypto";
import {
  naturalRowKey,
  referenceKey,
  replicationTable,
  rowDependencies,
  sqlValue,
  isEmptyReplicationReference,
  canonicalJson,
  valueReferences,
  withCodecValueReferences,
  encodeJsonReferences,
  encodeCodecSqlReferences,
} from "@tau/db-schema/replication";
import type {
  FieldValue,
  LogicalRow,
  Mutation,
  ReplicaCodecs,
  ReplicaEvent,
  ReplicationProfile,
  RowReference,
  SqlValue,
  ValueReference,
  ReplicationTable,
} from "@tau/db-schema/replication";
import type { CapturedRow, NativeScalar, ReplicaDriver } from "./driver";
import { bindValue, localKey, type IdentityBinding } from "./physical";
import { quoteIdentifier } from "./catalog";

export interface CapturedEvent {
  readonly event: ReplicaEvent;
  readonly bindings: readonly IdentityBinding[];
  readonly observedRows: readonly LogicalRow[];
}
export interface CaptureLookup {
  binding(table: string, key: readonly SqlValue[]): IdentityBinding | undefined;
  current(ref: RowReference): LogicalRow | undefined;
  referrers?(ref: RowReference): readonly LogicalRow[];
}
type CapturedInput = {
  readonly change: CapturedRow;
  readonly values: readonly NativeScalar[];
  readonly key: readonly SqlValue[];
};

function captureReader(driver: ReplicaDriver, table: ReplicationTable) {
  const columns = table.columns.map(column => quoteIdentifier(column.name));
  const encoding = driver.db.pragma("encoding", { simple: true });
  if (!["UTF-8", "UTF-16le", "UTF-16be"].includes(String(encoding)))
    throw new Error("SQLite 文本编码不受支持，原始数据保留");
  const select = `SELECT ${[...columns, ...columns.map(column => `CASE WHEN typeof(${column})='text' THEN CAST(${column} AS BLOB) ELSE NULL END`)].join(",")} FROM ${quoteIdentifier(table.name)}`;
  const decode = (input: readonly NativeScalar[]): NativeScalar[] => {
    if (input.length !== columns.length * 2) throw new Error("捕获列结构不一致");
    const values = input.slice(0, columns.length);
    for (let index = 0; index < values.length; index++) {
      const value = values[index];
      if (typeof value !== "string") continue;
      sqlValue(value);
      const expected = Buffer.from(value, encoding === "UTF-8" ? "utf8" : "utf16le");
      if (encoding === "UTF-16be") expected.swap16();
      const original = input[columns.length + index];
      if (!Buffer.isBuffer(original) || !expected.equals(original))
        throw new Error("SQLite 文本不能无损编码，原始字节保留供恢复");
    }
    return values;
  };
  return { select, decode };
}

export function normalizeCapture(
  driver: ReplicaDriver,
  profile: ReplicationProfile,
  changes: readonly CapturedRow[],
  existing: readonly IdentityBinding[],
  materialized: readonly LogicalRow[],
  header: Omit<ReplicaEvent, "dependencies" | "mutations">,
  checkpointId: string,
  codecs: ReplicaCodecs = {},
  lookupStored?: CaptureLookup
): CapturedEvent {
  const bindings = [...existing];
  const byLocal = new Map(
    existing.map(binding => [localKey(binding.ref.table, binding.local), binding])
  );
  const rows = new Map(materialized.map(row => [referenceKey(row.ref), row]));
  const knownBinding = (table: string, key: readonly SqlValue[]) => {
    const id = localKey(table, key);
    const binding = byLocal.get(id) ?? lookupStored?.binding(table, key);
    if (binding) byLocal.set(id, binding);
    return binding;
  };
  const knownRow = (ref: RowReference) => {
    const key = referenceKey(ref);
    const row = rows.get(key) ?? lookupStored?.current(ref);
    if (row) rows.set(key, row);
    return row;
  };
  const inputs = new Map<string, CapturedInput>();
  const readers = new Map<string, ReturnType<typeof captureReader>>();
  for (const change of changes) {
    const table = replicationTable(profile, change.table);
    if (change.primaryKey.length !== table.columns.length)
      throw new Error("捕获时 schema 发生变化");
    const key = table.primaryKey.map(column => {
      const index = table.columns.findIndex(item => item.name === column);
      const value =
        change.operation === "insert" ? change.newValues[index] : change.oldValues[index];
      if (value === undefined) throw new Error("捕获主键缺失");
      return sqlValue(value);
    });
    if (change.operation === "delete") continue;
    const id = localKey(table.name, key),
      prior = knownBinding(table.name, key);
    if (
      inputs.has(id) ||
      (change.operation === "insert" && prior && knownRow(prior.ref)?.deleted === false)
    )
      throw new Error("本机实体编号被复用或文本主键不能无损识别");
    const reader = readers.get(table.name) ?? captureReader(driver, table);
    readers.set(table.name, reader);
    const after = driver.db
      .prepare(
        `${reader.select} WHERE ${table.primaryKey.map(column => `${quoteIdentifier(column)} IS ?`).join(" AND ")}`
      )
      .raw()
      .get(...key.map(bindValue)) as NativeScalar[] | undefined;
    if (!after) throw new Error("捕获结束后数据行缺失");
    const values = reader.decode(after);
    inputs.set(localKey(table.name, key), { change, values, key });
  }
  const add = (binding: IdentityBinding) => {
    if (knownBinding(binding.ref.table, binding.local)) throw new Error("本机实体编号被复用");
    byLocal.set(localKey(binding.ref.table, binding.local), binding);
    bindings.push(binding);
    return binding;
  };
  for (const input of inputs.values()) {
    const table = replicationTable(profile, input.change.table);
    const slot = table.slotKey
      ? input.values[table.columns.findIndex(column => column.name === table.slotKey)]
      : null;
    if (input.change.operation === "insert" && table.identity === "allocated" && slot === null)
      add({ ref: { table: table.name, key: randomUUID(), birth: header.id }, local: input.key });
  }
  const resolving = new Set<string>();
  const dependencies = new Set<string>();
  const lookup = (
    tableName: string,
    key: readonly SqlValue[],
    historical = false
  ): IdentityBinding => {
    const local = localKey(tableName, key);
    const existing = knownBinding(tableName, key);
    if (existing) return existing;
    const input = inputs.get(local);
    const table = replicationTable(profile, tableName);
    if (!input && historical) {
      if (table.identity === "allocated")
        return add({
          ref: {
            table: tableName,
            key: `retired:${canonicalJson([header.source, header.epoch, header.actor, key])}`,
            birth: "retired",
          },
          local: key,
        });
      const fields = Object.fromEntries(
        table.keyFields.map(id => {
          const field = table.fields.find(field => field.id === id);
          if (!field || field.reference) throw new Error("历史自然键引用需要已有身份映射");
          return [
            id,
            {
              kind: "values" as const,
              values: field.columns.map(column => {
                const value = key[table.primaryKey.indexOf(column)];
                if (!value) throw new Error("历史自然键列缺失");
                return value;
              }),
            },
          ];
        })
      );
      return add({
        ref: { table: tableName, key: naturalRowKey(table, fields), birth: "keyed" },
        local: key,
      });
    }
    if (
      !input ||
      input.change.operation !== "insert" ||
      (table.identity === "allocated" && !table.slotKey)
    )
      throw new Error("数据行尚未加入复制基线");
    if (resolving.has(local)) throw new Error("自然主键互相引用，无法推断稳定身份");
    resolving.add(local);
    const fields = fieldsFor(input);
    const ref: RowReference = {
      table: tableName,
      key: naturalRowKey(table, fields),
      birth: "keyed",
    };
    resolving.delete(local);
    return add({ ref, local: key });
  };
  const resolveTarget = (
    targetName: string,
    columns: readonly string[],
    values: readonly SqlValue[],
    required: boolean
  ): RowReference => {
    const target = replicationTable(profile, targetName);
    const targetRow = driver.db
      .prepare(
        `SELECT ${target.primaryKey.map(quoteIdentifier).join(",")} FROM ${quoteIdentifier(target.name)} WHERE ${columns.map(column => `${quoteIdentifier(column)} IS ?`).join(" AND ")}`
      )
      .get(...values.map(bindValue)) as Record<string, NativeScalar> | undefined;
    if (!targetRow && required) throw new Error("复制外键目标不存在");
    if (!targetRow && canonicalJson(columns) !== canonicalJson(target.primaryKey))
      throw new Error("缺失的历史目标只能按主键引用");
    let targetKey = !targetRow
      ? values
      : target.primaryKey.map(column => {
          const value = targetRow[column];
          if (value === undefined) throw new Error("复制引用主键缺失");
          return sqlValue(value);
        });
    if (!targetRow)
      targetKey = targetKey.map((value, index) => {
        const column = target.columns.find(column => column.name === target.primaryKey[index]);
        if (column?.type.toUpperCase() !== "INTEGER" || value.kind !== "text") return value;
        if (!/^-?(0|[1-9][0-9]*)$/.test(value.value))
          throw new Error("整数历史目标要求规范十进制地址");
        return sqlValue(BigInt(value.value));
      });
    const binding = lookup(target.name, targetKey, !required);
    const observed = knownRow(binding.ref);
    if (observed)
      for (const event of rowDependencies(observed))
        if (event !== checkpointId) dependencies.add(event);
    return binding.ref;
  };
  const fieldsFor = (input: CapturedInput): Record<string, FieldValue> => {
    const table = replicationTable(profile, input.change.table);
    const fields: Record<string, FieldValue> = Object.create(null);
    const resolveJsonReference: Parameters<typeof encodeJsonReferences>[2] = (
      value,
      definition
    ) => {
      const target = replicationTable(profile, definition.targetTable);
      return resolveTarget(
        target.name,
        target.primaryKey,
        [sqlValue(typeof value === "number" ? BigInt(value) : value)],
        definition.required !== false
      );
    };
    for (const field of table.fields) {
      const values = field.columns.map(column => {
        const index = table.columns.findIndex(item => item.name === column);
        const value = input.values[index];
        if (value === undefined) throw new Error("复制字段列缺失");
        return value;
      });
      if (!field.reference || isEmptyReplicationReference(field, values.map(sqlValue))) {
        let sql = values.map(sqlValue);
        let references: readonly ValueReference[] | undefined;
        if (field.jsonReferences) {
          const value = sql[0];
          if (sql.length !== 1 || !value) throw new Error("JSON 引用列数无效");
          const encoded = encodeJsonReferences(value, field.jsonReferences, resolveJsonReference);
          sql = [encoded.value];
          references = encoded.references;
        }
        if (field.codec) {
          const codec = codecs[field.codec];
          if (!codec) throw new Error(`复制合并类型未装配: ${field.codec}`);
          if (codec.sqlReferences)
            sql = [...encodeCodecSqlReferences(field, codec, sql, resolveJsonReference)];
          const known = knownBinding(table.name, input.key);
          const previous = known ? knownRow(known.ref)?.fields[field.id]?.value : undefined;
          const encoded = codec.fromSql(sql, previous, {
            actor: header.actor,
            event: header.id,
            clock: header.clock,
            sequence: header.sequence,
          });
          const merged = previous ? codec.merge(previous, encoded) : encoded;
          if (field.codecReferences) {
            const complete = withCodecValueReferences(field, merged, codecs);
            references = complete.kind === "values" ? complete.references : undefined;
            for (const reference of references ?? []) {
              const target = knownRow(reference.target);
              if (target)
                for (const event of rowDependencies(target))
                  if (event !== checkpointId) dependencies.add(event);
            }
          }
          if (
            canonicalJson(codec.toSql(merged)) !==
            canonicalJson(codec.normalizeSql ? codec.normalizeSql(sql) : sql)
          )
            throw new Error(`合并类型不能还原本机写入，保留原状态: ${table.name}.${field.id}`);
          if (encoded.kind !== "values") throw new Error("合并类型不能返回整列引用");
          fields[field.id] = { ...encoded, ...(references ? { references } : {}) };
        } else
          fields[field.id] = { kind: "values", values: sql, ...(references ? { references } : {}) };
        continue;
      }
      let targetName = field.reference.table;
      if (field.reference.variants && field.reference.discriminator) {
        const index = table.columns.findIndex(
          column => column.name === field.reference?.discriminator
        );
        const selector = String(input.values[index]);
        const selected = Object.hasOwn(field.reference.variants, selector)
          ? field.reference.variants[selector]
          : undefined;
        if (!selected)
          throw new Error(`多态引用类型未声明: ${table.name}.${field.reference.discriminator}`);
        targetName = selected;
      }
      fields[field.id] = {
        kind: "reference",
        target: resolveTarget(
          targetName,
          field.reference.columns,
          values.map(sqlValue),
          field.reference.required !== false
        ),
      };
    }
    return fields;
  };
  for (const input of inputs.values()) lookup(input.change.table, input.key);
  const mutations: Mutation[] = [];
  for (const change of changes) {
    const table = replicationTable(profile, change.table);
    const key = table.primaryKey.map(column => {
      const index = table.columns.findIndex(item => item.name === column);
      const value =
        change.operation === "insert" ? change.newValues[index] : change.oldValues[index];
      if (value === undefined) throw new Error("复制主键缺失");
      return sqlValue(value);
    });
    const binding = lookup(table.name, key);
    const observed = knownRow(binding.ref);
    if (observed)
      for (const id of rowDependencies(observed)) if (id !== checkpointId) dependencies.add(id);
    if (change.operation === "delete") {
      if (table.appendOnly) throw new Error(`只追加记录不能删除: ${table.name}`);
      mutations.push({ kind: "delete", row: binding.ref });
      continue;
    }
    const input = inputs.get(localKey(table.name, key));
    if (!input) throw new Error("复制捕获后像缺失");
    let fields = fieldsFor(input);
    if (change.operation === "update") {
      const changed = new Set(
        table.columns
          .filter((_, index) => change.newValues[index] !== undefined)
          .map(column => column.name)
      );
      const groups = table.groups
        .filter(group =>
          group.some(id =>
            table.fields.find(field => field.id === id)?.columns.some(column => changed.has(column))
          )
        )
        .filter(
          group =>
            !observed ||
            group.some(id => {
              const before = observed.fields[id]?.value,
                value = fields[id],
                definition = table.fields.find(field => field.id === id);
              if (!before || !value) return true;
              const merged = definition?.codec
                ? codecs[definition.codec].merge(before, value)
                : value;
              return canonicalJson(before) !== canonicalJson(merged);
            })
        )
        .flat();
      fields = Object.fromEntries(Object.entries(fields).filter(([id]) => groups.includes(id)));
      if (!Object.keys(fields).length) continue;
      if (table.appendOnly) throw new Error(`只追加记录不能修改: ${table.name}`);
    }
    mutations.push({
      kind: change.operation === "insert" ? "create" : "update",
      row: binding.ref,
      fields,
    });
  }
  dependencies.delete(header.id);
  const introduced = new Set(
    mutations
      .filter(mutation => mutation.kind === "create" || mutation.kind === "restore")
      .map(mutation => referenceKey(mutation.row))
  );
  const removed = new Set(
    mutations
      .filter(mutation => mutation.kind === "delete")
      .map(mutation => referenceKey(mutation.row))
  );
  for (const mutation of mutations)
    if (mutation.kind === "delete")
      for (const owner of lookupStored?.referrers?.(mutation.row) ?? [])
        rows.set(referenceKey(owner.ref), owner);
  for (const mutation of mutations)
    if (mutation.kind !== "delete") {
      const table = replicationTable(profile, mutation.row.table);
      for (const field of table.fields)
        if (field.codecReferences) {
          const value = mutation.fields[field.id];
          for (const reference of value ? valueReferences(value) : [])
            if (
              reference.required &&
              (removed.has(referenceKey(reference.target)) ||
                (!introduced.has(referenceKey(reference.target)) &&
                  (!knownRow(reference.target) || knownRow(reference.target)?.deleted)))
            )
              throw new Error("存储类型引用缺少当前目标，原事务保留");
        }
    }
  return {
    event: { ...header, dependencies: [...dependencies].sort(), mutations },
    bindings,
    observedRows: [...rows.values()],
  };
}

export function bootstrapRows(
  driver: ReplicaDriver,
  profile: ReplicationProfile,
  checkpointId: string,
  codecs: ReplicaCodecs = {}
): { rows: LogicalRow[]; bindings: IdentityBinding[] } {
  const changes: CapturedRow[] = profile.tables.flatMap(table => {
    const reader = captureReader(driver, table);
    const values = driver.db.prepare(reader.select).raw().all() as NativeScalar[][];
    return values.map(input => ({
      table: table.name,
      operation: "insert" as const,
      indirect: false,
      primaryKey: table.columns.map(column => column.primaryKey > 0),
      oldValues: table.columns.map(() => undefined),
      newValues: reader.decode(input),
    }));
  });
  const header = {
    protocol: 1 as const,
    source: "seed",
    epoch: "seed",
    profile: profile.hash,
    id: checkpointId,
    actor: "seed",
    sequence: "0",
    clock: "0",
  };
  const normalized = normalizeCapture(
    driver,
    profile,
    changes,
    [],
    [],
    header,
    checkpointId,
    codecs
  );
  const stamp = { clock: "0", actor: "seed", sequence: "0" };
  const rows = normalized.event.mutations.flatMap(mutation =>
    mutation.kind === "delete"
      ? []
      : [
          {
            ref: mutation.row,
            deleted: false,
            lifecycle: stamp,
            lifecycleEvent: checkpointId,
            fields: Object.fromEntries(
              Object.entries(mutation.fields).map(([id, value]) => [
                id,
                { value, stamp, event: checkpointId },
              ])
            ),
          },
        ]
  );
  return { rows, bindings: [...normalized.bindings] };
}
