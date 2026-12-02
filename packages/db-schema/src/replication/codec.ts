import type {
  DeleteMutation,
  LogicalRow,
  Mutation,
  ReplicaCheckpoint,
  ReplicaEvent,
  Stamp,
  WriteMutation,
} from "./model";
import { replicaEventId } from "./model";
import type { ReplicationField, ReplicationProfile } from "./profile";
import { orderedValueReferences, withJsonValueReferences } from "./structured";
import { replicationTable, isEmptyReplicationReference } from "./profile";
import {
  assertCounter,
  canonicalJson,
  compareText,
  readFieldValue,
  readObject,
  readReference,
  readText,
  referenceKey,
} from "./value";
import type { FieldValue, RowReference } from "./value";

export interface ReplicaDecodeLimits {
  readonly maxBytes: number;
  readonly maxMutations: number;
  readonly maxDependencies: number;
}

export class UnsupportedReplicaProtocol extends Error {}

function checkedReference(input: unknown, profile: ReplicationProfile): RowReference {
  const ref = readReference(input);
  replicationTable(profile, ref.table);
  return ref;
}

function readDeclaredField(
  input: unknown,
  field: ReplicationField,
  profile: ReplicationProfile
): FieldValue {
  const decoded = readFieldValue(input);
  if (decoded.kind === "reference") {
    if (
      !field.reference ||
      !(
        field.reference.variants ? Object.values(field.reference.variants) : [field.reference.table]
      ).includes(decoded.target.table)
    )
      throw new Error("复制引用类型不匹配");
    checkedReference(decoded.target, profile);
    return decoded;
  }
  if (decoded.values.length !== field.columns.length) throw new Error("复制字段列数不匹配");
  if (field.reference && !isEmptyReplicationReference(field, decoded.values))
    throw new Error("非空外键必须使用稳定引用");
  if (!field.jsonReferences && !field.codecReferences) {
    if (decoded.references) throw new Error("普通字段不能携带结构化引用");
    return decoded;
  }
  if (
    !decoded.references ||
    canonicalJson(orderedValueReferences(decoded.references)) !== canonicalJson(decoded.references)
  )
    throw new Error("结构化字段引用缺失或不规范");
  const targets = new Map<string, Set<boolean>>();
  for (const definition of field.jsonReferences ?? [])
    for (const name of definition.variants
      ? Object.values(definition.variants)
      : [definition.targetTable]) {
      if (name === null) continue;
      const required = targets.get(name) ?? new Set<boolean>();
      required.add(definition.required !== false);
      targets.set(name, required);
    }
  for (const definition of field.codecReferences ?? []) {
    const required = targets.get(definition.targetTable) ?? new Set<boolean>();
    required.add(definition.required);
    targets.set(definition.targetTable, required);
  }
  for (const reference of decoded.references) {
    checkedReference(reference.target, profile);
    if (!targets.get(reference.target.table)?.has(reference.required))
      throw new Error("结构化引用与字段声明不匹配");
  }
  if (!field.codec) {
    const checked = withJsonValueReferences(field, decoded, {});
    if (
      checked.kind !== "values" ||
      canonicalJson(checked.references) !== canonicalJson(decoded.references)
    )
      throw new Error("JSON 载荷与引用清单不一致");
  }
  return decoded;
}

function readMutation(input: unknown, profile: ReplicationProfile, eventId: string): Mutation {
  const value = readObject(input);
  const row = checkedReference(value.row, profile);
  const table = replicationTable(profile, row.table);
  if (value.kind === "delete") return { kind: "delete", row } satisfies DeleteMutation;
  if (value.kind !== "create" && value.kind !== "update" && value.kind !== "restore")
    throw new Error("未知复制修改类型");
  const fields: Record<string, FieldValue> = Object.create(null);
  for (const [id, input] of Object.entries(readObject(value.fields))) {
    const field = table.fields.find(field => field.id === id);
    if (!field) throw new Error(`未知复制字段: ${row.table}.${id}`);
    const decoded = readDeclaredField(input, field, profile);
    fields[id] = decoded;
  }
  for (const field of table.fields) {
    const value = fields[field.id],
      reference = field.reference;
    if (value?.kind !== "reference" || !reference?.variants || !reference.discriminator) continue;
    const selector = table.fields.find(
      field => field.columns.length === 1 && field.columns[0] === reference.discriminator
    );
    const tagged = selector && fields[selector.id];
    const literal = tagged?.kind === "values" ? tagged.values[0] : undefined;
    const kind =
      literal && literal.kind !== "null" && literal.kind !== "blob"
        ? String(literal.value)
        : undefined;
    if (
      !kind ||
      !Object.hasOwn(reference.variants, kind) ||
      reference.variants[kind] !== value.target.table
    )
      throw new Error("多态引用与判别列不一致");
  }
  for (const group of table.groups) {
    const count = group.filter(id => Object.hasOwn(fields, id)).length;
    if (count && count !== group.length) throw new Error("复制原子组不完整");
  }
  if (value.kind !== "update" && table.fields.some(field => !Object.hasOwn(fields, field.id)))
    throw new Error("新建复制行不完整");
  if (value.kind === "update" && !Object.keys(fields).length) throw new Error("复制更新为空");
  const keyed = table.identity !== "allocated" || Boolean(table.slotKey && row.birth === "keyed");
  if (table.identity !== "allocated" && row.birth !== "keyed")
    throw new Error("逻辑键行生命期无效");
  if (!keyed && value.kind !== "update" && row.birth !== eventId)
    throw new Error("新实体生命期必须绑定创建事件");
  if (value.kind === "restore") {
    const previous = checkedReference(value.previous, profile);
    if (
      keyed ||
      previous.birth === "keyed" ||
      previous.table !== row.table ||
      previous.key !== row.key ||
      previous.birth === row.birth
    )
      throw new Error("复制恢复身份无效");
    return {
      kind: "restore",
      row,
      fields,
      previous,
      deletedBy: readText(value.deletedBy),
    } satisfies WriteMutation;
  }
  return { kind: value.kind, row, fields };
}

export function encodeReplicaEvent(event: ReplicaEvent): Uint8Array {
  return new TextEncoder().encode(canonicalJson(event));
}

function readStamp(input: unknown): Stamp {
  const value = readObject(input);
  assertCounter(value.clock, true);
  assertCounter(value.sequence, true);
  return { clock: value.clock, sequence: value.sequence, actor: readText(value.actor) };
}

export function readLogicalRows(input: unknown, profile: ReplicationProfile): LogicalRow[] {
  if (!Array.isArray(input)) throw new Error("复制物化状态无效");
  const rows = input.map(input => {
    const value = readObject(input);
    const ref = checkedReference(value.ref, profile);
    if (typeof value.deleted !== "boolean") throw new Error("复制删除状态无效");
    const fields = Object.fromEntries(
      Object.entries(readObject(value.fields)).map(([id, input]) => {
        const definition = replicationTable(profile, ref.table).fields.find(
          field => field.id === id
        );
        if (!definition) throw new Error("复制检查点字段未知");
        const value = readObject(input);
        const sources = value.sources;
        if (sources !== undefined && !Array.isArray(sources)) throw new Error("复制合并来源无效");
        return [
          id,
          {
            value: readDeclaredField(value.value, definition, profile),
            stamp: readStamp(value.stamp),
            event: readText(value.event),
            ...(Array.isArray(sources) ? { sources: sources.map(readText) } : {}),
          },
        ];
      })
    );
    if (replicationTable(profile, ref.table).fields.some(field => !Object.hasOwn(fields, field.id)))
      throw new Error("复制检查点字段不完整");
    return {
      ref,
      deleted: value.deleted,
      lifecycle: readStamp(value.lifecycle),
      lifecycleEvent: readText(value.lifecycleEvent),
      fields,
    };
  });
  if (new Set(rows.map(row => referenceKey(row.ref))).size !== rows.length)
    throw new Error("复制检查点行重复");
  return rows;
}

export function encodeReplicaCheckpoint(checkpoint: ReplicaCheckpoint): Uint8Array {
  return new TextEncoder().encode(canonicalJson(checkpoint));
}

export function decodeReplicaCheckpoint(
  bytes: Uint8Array,
  profile: ReplicationProfile
): ReplicaCheckpoint {
  const value = readObject(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  if (value.protocol !== 1 || value.profile !== profile.hash)
    throw new UnsupportedReplicaProtocol("复制检查点版本不兼容");
  return {
    protocol: 1,
    profile: profile.hash,
    source: readText(value.source),
    epoch: readText(value.epoch),
    id: readText(value.id),
    rows: readLogicalRows(value.rows, profile),
  };
}

export function decodeReplicaEvent(
  bytes: Uint8Array,
  profile: ReplicationProfile,
  limits: ReplicaDecodeLimits
): ReplicaEvent {
  if (bytes.length > limits.maxBytes) throw new Error("复制包超出接纳预算");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const value = readObject(JSON.parse(text));
  if (value.protocol !== 1) throw new UnsupportedReplicaProtocol("复制协议不兼容");
  if (value.profile !== profile.hash) throw new UnsupportedReplicaProtocol("复制 schema 不兼容");
  const actor = readText(value.actor);
  if (actor.includes("#")) throw new Error("复制来源标识不能包含分隔符");
  assertCounter(value.sequence);
  assertCounter(value.clock);
  const id = replicaEventId(actor, value.sequence);
  if (value.id !== id) throw new Error("复制事件身份与序号不一致");
  if (!Array.isArray(value.dependencies) || value.dependencies.length > limits.maxDependencies)
    throw new Error("复制依赖无效");
  const dependencies = value.dependencies.map(readText).sort(compareText);
  if (new Set(dependencies).size !== dependencies.length || dependencies.includes(id))
    throw new Error("复制依赖重复或自循环");
  if (
    !Array.isArray(value.mutations) ||
    !value.mutations.length ||
    value.mutations.length > limits.maxMutations
  )
    throw new Error("复制修改集合无效");
  const mutations = value.mutations.map(input => readMutation(input, profile, id));
  if (new Set(mutations.map(mutation => referenceKey(mutation.row))).size !== mutations.length)
    throw new Error("一个事务不能重复描述同一行");
  const event: ReplicaEvent = {
    protocol: 1,
    source: readText(value.source),
    epoch: readText(value.epoch),
    profile: profile.hash,
    actor,
    sequence: value.sequence,
    clock: value.clock,
    id,
    dependencies,
    mutations,
  };
  if (text !== canonicalJson(event)) throw new Error("复制包不是规范编码");
  return event;
}
