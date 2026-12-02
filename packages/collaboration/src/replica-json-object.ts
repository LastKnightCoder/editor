import {
  assertCounter,
  canonicalJson,
  compareStamp,
  readObject,
  readText,
  type FieldValue,
  type ReplicaValueCodec,
  type SqlValue,
  type Stamp,
} from "@tau/db-schema/replication";
import { readReplicaJson as readJson } from "./replica-json-value";

interface Atom {
  readonly stamp: Stamp;
  readonly value: Record<string, unknown> | null;
}
interface ObjectState {
  readonly version: 1;
  readonly atoms: Readonly<Record<string, Atom>>;
}
function text(values: readonly SqlValue[]): string {
  const value = values[0];
  if (values.length !== 1 || value?.kind !== "text")
    throw new Error("对象寄存器要求单列 JSON 文本");
  return value.value;
}
function encoded(state: ObjectState): FieldValue {
  return { kind: "values", values: [{ kind: "text", value: canonicalJson(state) }] };
}

/** 每个普通属性独立合并，声明的属性组共同保存一次逻辑版本。 */
export function jsonObjectReplicaCodec(
  atomicGroups: readonly (readonly string[])[] = [],
  validate?: (value: Readonly<Record<string, unknown>>) => void
): ReplicaValueCodec {
  const groups = new Map<string, readonly string[]>();
  for (const group of atomicGroups) {
    const members = [...group].sort();
    if (
      !members.length ||
      members.some(name => typeof name !== "string" || groups.has(name)) ||
      new Set(members).size !== members.length
    )
      throw new Error("对象原子属性组为空或重叠");
    for (const name of members) groups.set(name, members);
  }
  const groupKey = (name: string) => canonicalJson(groups.get(name) ?? [name]);
  const decode = (field: FieldValue): ObjectState => {
    if (field.kind !== "values") throw new Error("对象寄存器不能是整列引用");
    const state = readObject(readJson(text(field.values)));
    if (state.version !== 1) throw new Error("对象寄存器版本不兼容");
    const atoms: Record<string, Atom> = Object.create(null);
    for (const [key, raw] of Object.entries(readObject(state.atoms))) {
      const names: unknown = JSON.parse(key);
      if (
        !Array.isArray(names) ||
        !names.length ||
        names.some(name => typeof name !== "string" || groupKey(name) !== key) ||
        new Set(names).size !== names.length
      )
        throw new Error("对象寄存器属性组无效");
      const atom = readObject(raw),
        version = readObject(atom.stamp);
      assertCounter(version.clock, true);
      assertCounter(version.sequence, true);
      const stamp = {
        clock: version.clock,
        sequence: version.sequence,
        actor: readText(version.actor),
      };
      const value = atom.value === null ? null : readObject(atom.value);
      if (
        value &&
        (!Object.keys(value).length || Object.keys(value).some(name => !names.includes(name)))
      )
        throw new Error("对象寄存器包含越界属性");
      atoms[key] = { stamp, value };
    }
    return { version: 1, atoms };
  };
  const project = (state: ObjectState): Record<string, unknown> => {
    const value: Record<string, unknown> = Object.create(null);
    for (const atom of Object.values(state.atoms))
      if (atom.value) for (const [key, item] of Object.entries(atom.value)) value[key] = item;
    validate?.(value);
    return value;
  };
  const sqlObject = (values: readonly SqlValue[]) => {
    const value = readObject(readJson(text(values)));
    validate?.(value);
    return value;
  };
  return {
    fromSql(values, previous, context) {
      assertCounter(context.clock, true);
      assertCounter(context.sequence, true);
      const value = sqlObject(values),
        before = previous ? decode(previous) : { version: 1 as const, atoms: {} },
        wanted: Record<string, Record<string, unknown>> = Object.create(null);
      for (const [name, item] of Object.entries(value)) {
        const key = groupKey(name);
        wanted[key] ??= Object.create(null);
        wanted[key][name] = item;
      }
      const atoms: Record<string, Atom> = Object.create(null);
      for (const key of new Set([...Object.keys(before.atoms), ...Object.keys(wanted)])) {
        const next = wanted[key] ?? null,
          old = before.atoms[key]?.value ?? null;
        if (canonicalJson(next) !== canonicalJson(old))
          atoms[key] = {
            stamp: { actor: context.actor, clock: context.clock, sequence: context.sequence },
            value: next,
          };
      }
      return encoded({ version: 1, atoms });
    },
    toSql(value) {
      return [{ kind: "text", value: canonicalJson(project(decode(value))) }];
    },
    merge(left, right) {
      const a = decode(left),
        b = decode(right),
        atoms: Record<string, Atom> = Object.assign(Object.create(null), a.atoms);
      for (const [key, next] of Object.entries(b.atoms)) {
        const old = atoms[key],
          order = old ? compareStamp(next.stamp, old.stamp) : 1;
        if (old && order === 0 && canonicalJson(old.value) !== canonicalJson(next.value))
          throw new Error("同一对象属性版本包含矛盾值");
        if (order > 0) atoms[key] = next;
      }
      return encoded({ version: 1, atoms });
    },
    normalizeSql(values) {
      return [{ kind: "text", value: canonicalJson(sqlObject(values)) }];
    },
  };
}

function validateOccurrenceState(value: Readonly<Record<string, unknown>>) {
  if (
    (value.completedAt != null &&
      (typeof value.completedAt !== "number" || !Number.isSafeInteger(value.completedAt))) ||
    (value.skipped !== undefined && typeof value.skipped !== "boolean") ||
    (value.scheduledAt != null && typeof value.scheduledAt !== "string") ||
    (value.skipped === true && value.completedAt != null)
  )
    throw new Error("周期发生状态无效");
}

export const occurrenceStateReplicaCodec = jsonObjectReplicaCodec(
  [["completedAt", "skipped"]],
  validateOccurrenceState
);
export const occurrenceRecordReplicaCodec = jsonObjectReplicaCodec(
  [["completedAt", "skipped", "completionCreatedAt"]],
  value => {
    validateOccurrenceState(value);
    if (
      value.completionCreatedAt !== undefined &&
      (typeof value.completionCreatedAt !== "number" ||
        !Number.isSafeInteger(value.completionCreatedAt))
    )
      throw new Error("周期完成记录创建时间无效");
  }
);
