import type { ReplicaCodecs, ReplicaValueCodec } from "./model";
import type { JsonReferenceDefinition, ReplicationField } from "./profile";
import {
  canonicalJson,
  compareText,
  nativeValue,
  readObject,
  readReference,
  referenceKey,
  type FieldValue,
  type RowReference,
  type SqlValue,
  type ValueReference,
} from "./value";

type JsonId = string | number;
type SelectedReference = JsonReferenceDefinition & { readonly targetTable: string };

function visitJsonPath(
  input: unknown,
  path: readonly string[],
  transform: (value: unknown, parent: unknown) => unknown,
  parent?: unknown,
  strict = true
): unknown {
  if (!path.length) return transform(input, parent);
  if (input === null) return input;
  if (typeof input !== "object") {
    if (!strict) return input;
    throw new Error("JSON 引用路径穿过非容器值");
  }
  const [part, ...tail] = path;
  if (part === "*") {
    if (Array.isArray(input))
      return input.map(value => visitJsonPath(value, tail, transform, input, strict));
    return Object.fromEntries(
      Object.entries(input).map(([key, value]) => [
        key,
        visitJsonPath(value, tail, transform, input, strict),
      ])
    );
  }
  if (part === undefined || !Object.hasOwn(input, part)) return input;
  if (Array.isArray(input)) {
    if (!/^(0|[1-9][0-9]*)$/.test(part)) throw new Error("JSON 数组引用路径无效");
    return input.map((value, index) =>
      String(index) === part ? visitJsonPath(value, tail, transform, input, strict) : value
    );
  }
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => [
      key,
      key === part ? visitJsonPath(value, tail, transform, input, strict) : value,
    ])
  );
}

export function mapJsonPath(
  input: unknown,
  path: readonly string[],
  transform: (value: unknown, parent: unknown) => unknown,
  strict = true
): unknown {
  return visitJsonPath(input, path, transform, undefined, strict);
}

function selected(
  definition: JsonReferenceDefinition,
  value: unknown,
  parent: unknown
): SelectedReference | undefined {
  if (value === null || definition.emptyValues?.some(empty => empty === value)) return;
  if (!definition.variants) return definition;
  const object = readObject(parent),
    kind = object[definition.discriminator ?? ""];
  if (typeof kind !== "string" || !Object.hasOwn(definition.variants, kind))
    throw new Error("JSON 多态引用类型未声明");
  const targetTable = definition.variants[kind];
  return targetTable ? { ...definition, targetTable } : undefined;
}

function transformSql(
  value: SqlValue,
  definitions: readonly JsonReferenceDefinition[],
  transform: (value: unknown, definition: SelectedReference) => unknown
): SqlValue {
  if (value.kind === "null") return value;
  if (value.kind !== "text") throw new Error("JSON 引用列要求文本或 NULL");
  let json: unknown = JSON.parse(value.value);
  for (const definition of definitions)
    json = mapJsonPath(json, definition.path, (value, parent) => {
      const reference = selected(definition, value, parent);
      return reference ? transform(value, reference) : value;
    });
  return { kind: "text", value: canonicalJson(json) };
}

function id(value: unknown): JsonId {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  throw new Error("JSON 引用必须是安全整数或字符串");
}

function marker(
  input: unknown,
  definition: SelectedReference
): {
  ref: RowReference;
  format: "string" | "number";
} {
  const value = readObject(input),
    ref = readReference(value.$tauRef);
  if (
    Object.keys(value).length !== 2 ||
    ref.table !== definition.targetTable ||
    (value.$type !== "string" && value.$type !== "number")
  )
    throw new Error("JSON 稳定引用与声明不匹配");
  return { ref, format: value.$type };
}

export function orderedValueReferences(references: readonly ValueReference[]): ValueReference[] {
  const unique = new Map<string, ValueReference>();
  for (const reference of references) {
    const key = referenceKey(reference.target),
      existing = unique.get(key);
    unique.set(key, {
      target: reference.target,
      required: reference.required || Boolean(existing?.required),
    });
  }
  return [...unique.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([, reference]) => reference);
}

export function encodeJsonReferences(
  value: SqlValue,
  definitions: readonly JsonReferenceDefinition[],
  resolve: (value: JsonId, reference: SelectedReference) => RowReference
): { value: SqlValue; references: readonly ValueReference[] } {
  const references: ValueReference[] = [];
  const encoded = transformSql(value, definitions, (input, definition) => {
    const raw = id(input),
      target = resolve(raw, definition);
    if (target.table !== definition.targetTable) throw new Error("JSON 引用解析返回错误类型");
    references.push({ target, required: definition.required !== false });
    return { $tauRef: target, $type: typeof raw };
  });
  return { value: encoded, references: orderedValueReferences(references) };
}

export function decodeJsonReferences(
  value: SqlValue,
  definitions: readonly JsonReferenceDefinition[],
  resolve: (ref: RowReference, required: boolean) => SqlValue
): SqlValue {
  return transformSql(value, definitions, (input, definition) => {
    const { ref, format } = marker(input, definition),
      raw = nativeValue(resolve(ref, definition.required !== false));
    if (typeof raw !== "bigint" && typeof raw !== "number" && typeof raw !== "string")
      throw new Error("JSON 引用地址类型无效");
    if (format === "string") return String(raw);
    const number = Number(raw);
    if (!Number.isSafeInteger(number) || String(number) !== String(raw))
      throw new Error("JSON 数字引用超出安全范围");
    return number;
  });
}

export function withJsonValueReferences(
  field: ReplicationField,
  value: FieldValue,
  codecs: ReplicaCodecs
): FieldValue {
  if (!field.jsonReferences) return value;
  if (value.kind !== "values") throw new Error("JSON 字段不能是整列引用");
  const sql = field.codec ? codecs[field.codec]?.toSql(value) : value.values;
  if (!sql || sql.length !== 1 || !sql[0]) throw new Error("JSON 引用列数无效");
  const references: ValueReference[] = [];
  transformSql(sql[0], field.jsonReferences, (input, definition) => {
    const { ref } = marker(input, definition);
    references.push({ target: ref, required: definition.required !== false });
    return input;
  });
  return { ...value, references: orderedValueReferences(references) };
}

export function normalizeJsonSql(value: SqlValue): SqlValue {
  if (value.kind === "null") return value;
  if (value.kind !== "text") throw new Error("JSON 列类型无效");
  return { kind: "text", value: canonicalJson(JSON.parse(value.value)) };
}

function codecSqlDefinitions(
  field: ReplicationField,
  codec: ReplicaValueCodec,
  values: readonly SqlValue[]
) {
  const definitions = codec.sqlReferences?.(values) ?? [];
  const seen = new Set<number>();
  for (const group of definitions) {
    if (
      !field.codecReferences ||
      field.jsonReferences ||
      !Number.isSafeInteger(group.column) ||
      group.column < 0 ||
      group.column >= field.columns.length ||
      seen.has(group.column) ||
      !group.definitions.length
    )
      throw new Error("存储类型的 SQL 引用列无效");
    seen.add(group.column);
    for (const definition of group.definitions) {
      if (
        definition.path.some(part => typeof part !== "string") ||
        definition.variants ||
        definition.discriminator ||
        definition.targetCatalog ||
        definition.relation ||
        !field.codecReferences.some(
          reference =>
            reference.targetTable === definition.targetTable &&
            reference.required === (definition.required !== false)
        )
      )
        throw new Error("存储类型的 SQL 引用超出字段声明");
    }
    for (let left = 0; left < group.definitions.length; left++)
      for (let right = left + 1; right < group.definitions.length; right++) {
        const a = group.definitions[left]?.path ?? [],
          b = group.definitions[right]?.path ?? [];
        if (
          a
            .slice(0, Math.min(a.length, b.length))
            .every((part, at) => part === "*" || b[at] === "*" || part === b[at])
        )
          throw new Error("存储类型的 SQL 引用路径重叠");
      }
  }
  return definitions;
}

export function encodeCodecSqlReferences(
  field: ReplicationField,
  codec: ReplicaValueCodec,
  values: readonly SqlValue[],
  resolve: (value: JsonId, definition: SelectedReference) => RowReference
): readonly SqlValue[] {
  const result = [...values];
  for (const group of codecSqlDefinitions(field, codec, values)) {
    const value = values[group.column];
    if (!value) throw new Error("存储类型的 SQL 引用列缺失");
    result[group.column] = encodeJsonReferences(value, group.definitions, resolve).value;
  }
  return result;
}

export function decodeCodecSqlReferences(
  field: ReplicationField,
  codec: ReplicaValueCodec,
  values: readonly SqlValue[],
  resolve: (ref: RowReference, required: boolean) => SqlValue
): readonly SqlValue[] {
  const result = [...values];
  for (const group of codecSqlDefinitions(field, codec, values)) {
    const value = values[group.column];
    if (!value) throw new Error("存储类型的 SQL 引用列缺失");
    result[group.column] = decodeJsonReferences(value, group.definitions, resolve);
  }
  return result;
}

/** 引用从完整合并状态读取，传输清单不成为第二份可竞争权威。 */
export function withCodecValueReferences(
  field: ReplicationField,
  value: FieldValue,
  codecs: ReplicaCodecs
): FieldValue {
  if (!field.codecReferences) return value;
  const codec = field.codec && codecs[field.codec];
  if (!codec || !codec.references || value.kind !== "values")
    throw new Error("存储类型缺少完整状态引用读取器");
  const references = orderedValueReferences(codec.references(value));
  for (const reference of references) {
    readReference(reference.target);
    if (
      !field.codecReferences.some(
        declaration =>
          declaration.targetTable === reference.target.table &&
          declaration.required === reference.required
      )
    )
      throw new Error("存储类型引用与声明不一致");
  }
  return { ...value, references };
}
