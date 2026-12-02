import {
  assertCounter,
  canonicalJson,
  compareStamp,
  readObject,
  readSqlValue,
  readText,
  type FieldValue,
  type ReplicaValueCodec,
  type SqlValue,
  type Stamp,
} from "@tau/db-schema/replication";

export function readReplicaJson(value: string): unknown {
  return JSON.parse(value, (_key, item: unknown) => {
    if (
      typeof item === "number" &&
      (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item)))
    )
      throw new Error("对象数值超过安全范围，原输入保留");
    return item;
  });
}

/** 不可变事实的编码只含材料，不能混入来源时钟而把相同材料判作矛盾。 */
export function immutableJsonValueReplicaCodec(
  validate?: (value: unknown) => void
): ReplicaValueCodec {
  const normalized = (values: readonly SqlValue[]): readonly SqlValue[] => {
    const sql = values[0];
    if (values.length !== 1 || (sql?.kind !== "null" && sql?.kind !== "text"))
      throw new Error("不可变 JSON 要求单列文本或空值");
    const value = sql.kind === "null" ? null : readReplicaJson(sql.value);
    validate?.(value);
    return [sql.kind === "null" ? sql : { kind: "text", value: canonicalJson(value) }];
  };
  const read = (value: FieldValue) => {
    if (value.kind !== "values") throw new Error("不可变 JSON 不能使用整列引用");
    return normalized(value.values);
  };
  return {
    fromSql: values => ({ kind: "values", values: normalized(values) }),
    toSql: read,
    merge(left, right) {
      const a = read(left),
        b = read(right);
      if (canonicalJson(a) !== canonicalJson(b)) throw new Error("不可变 JSON 材料存在矛盾");
      return { kind: "values", values: a };
    },
    normalizeSql: normalized,
  };
}

/** 规则等不可拆开的 JSON 值整体竞争，同时保留 SQL NULL 与 JSON null 的区别。 */
export function jsonValueReplicaCodec(validate?: (value: unknown) => void): ReplicaValueCodec {
  const encoded = (state: { stamp: Stamp; sql: SqlValue }): FieldValue => ({
    kind: "values",
    values: [{ kind: "text", value: canonicalJson({ version: 1, ...state }) }],
  });
  const normalized = (values: readonly SqlValue[]): SqlValue => {
    const sql = values[0];
    if (values.length !== 1 || (sql?.kind !== "null" && sql?.kind !== "text"))
      throw new Error("JSON 寄存器要求单列文本或空值");
    const value = sql.kind === "null" ? null : readReplicaJson(sql.value);
    validate?.(value);
    return sql.kind === "null" ? sql : { kind: "text", value: canonicalJson(value) };
  };
  const decode = (field: FieldValue): { stamp: Stamp; sql: SqlValue } => {
    const value = field.kind === "values" && field.values.length === 1 && field.values[0];
    if (!value || value.kind !== "text") throw new Error("JSON 寄存器编码无效");
    const state = readObject(readReplicaJson(value.value)),
      stamp = readObject(state.stamp);
    if (state.version !== 1) throw new Error("JSON 寄存器版本不兼容");
    assertCounter(stamp.clock, true);
    assertCounter(stamp.sequence, true);
    return {
      stamp: { clock: stamp.clock, actor: readText(stamp.actor), sequence: stamp.sequence },
      sql: normalized([readSqlValue(state.sql)]),
    };
  };
  return {
    fromSql(values, previous, context) {
      const sql = normalized(values),
        before = previous && decode(previous);
      if (before && canonicalJson(before.sql) === canonicalJson(sql)) return encoded(before);
      assertCounter(context.clock, true);
      assertCounter(context.sequence, true);
      return encoded({
        stamp: {
          actor: readText(context.actor),
          clock: context.clock,
          sequence: context.sequence,
        },
        sql,
      });
    },
    toSql(value) {
      return [decode(value).sql];
    },
    merge(left, right) {
      const a = decode(left),
        b = decode(right),
        order = compareStamp(a.stamp, b.stamp);
      if (order === 0 && canonicalJson(a.sql) !== canonicalJson(b.sql))
        throw new Error("同一 JSON 版本包含矛盾值");
      return encoded(order >= 0 ? a : b);
    },
    normalizeSql(values) {
      return [normalized(values)];
    },
  };
}
