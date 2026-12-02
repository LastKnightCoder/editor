export type SqlValue =
  | { readonly kind: "null" }
  | { readonly kind: "integer"; readonly value: string }
  | { readonly kind: "real"; readonly value: number }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "blob"; readonly value: string };

export interface RowReference {
  readonly table: string;
  readonly key: string;
  readonly birth: string;
}

export type FieldValue =
  | {
      readonly kind: "values";
      readonly values: readonly SqlValue[];
      readonly references?: readonly ValueReference[];
    }
  | { readonly kind: "reference"; readonly target: RowReference };

export interface ValueReference {
  readonly target: RowReference;
  readonly required: boolean;
}

export function valueReferences(value: FieldValue): readonly ValueReference[] {
  return value.kind === "reference"
    ? [{ target: value.target, required: true }]
    : (value.references ?? []);
}

export const MAX_COUNTER = 9223372036854775807n;
const MIN_INTEGER = -9223372036854775808n;
const binaryText = new TextDecoder();
const isWellFormed = (String.prototype as { isWellFormed?: (this: string) => boolean })
  .isWellFormed;
const hexDigits = new Int16Array(128).fill(-1);
for (let index = 0; index < 10; index++) hexDigits[index + 48] = index;
for (let index = 0; index < 6; index++) hexDigits[index + 97] = index + 10;

function hex(value: Uint8Array): string {
  const encoded = new Uint8Array(value.byteLength * 2);
  for (let index = 0; index < value.byteLength; index++) {
    const byte = value[index],
      high = byte >>> 4,
      low = byte & 15;
    encoded[index * 2] = high < 10 ? high + 48 : high + 87;
    encoded[index * 2 + 1] = low < 10 ? low + 48 : low + 87;
  }
  return binaryText.decode(encoded);
}

function unicodeText(value: string): string {
  if (isWellFormed) {
    if (!isWellFormed.call(value)) throw new Error("复制文本包含未配对的 Unicode 代理项");
    return value;
  }
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff))
        throw new Error("复制文本包含未配对的 Unicode 代理项");
    } else if (unit >= 0xdc00 && unit <= 0xdfff)
      throw new Error("复制文本包含未配对的 Unicode 代理项");
  }
  return value;
}

export function assertCounter(value: unknown, zero = false): asserts value is string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(value))
    throw new Error("复制计数不是规范十进制整数");
  const counter = BigInt(value);
  if (counter > MAX_COUNTER || (!zero && counter === 0n)) throw new Error("复制计数超出范围");
}

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort(compareText)
      .map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
      .join(",")}}`;
  }
  throw new Error("复制值不可规范编码");
}

export function sqlValue(value: null | bigint | number | string | Uint8Array): SqlValue {
  if (value === null) return { kind: "null" };
  if (typeof value === "bigint") {
    if (value < MIN_INTEGER || value > MAX_COUNTER) throw new Error("SQLite 整数超出范围");
    return { kind: "integer", value: String(value) };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("SQLite 实数必须有限");
    return { kind: "real", value };
  }
  if (typeof value === "string") return { kind: "text", value: unicodeText(value) };
  return {
    kind: "blob",
    value: hex(value),
  };
}

export function nativeValue(value: SqlValue): null | bigint | number | string | Uint8Array {
  switch (value.kind) {
    case "null":
      return null;
    case "integer":
      return BigInt(value.value);
    case "real":
      return value.value;
    case "text":
      return unicodeText(value.value);
    case "blob": {
      if (value.value.length % 2) throw new Error("SQLite 二进制编码无效");
      const bytes = new Uint8Array(value.value.length / 2);
      for (let index = 0; index < bytes.length; index++) {
        const high = hexDigits[value.value.charCodeAt(index * 2)] ?? -1,
          low = hexDigits[value.value.charCodeAt(index * 2 + 1)] ?? -1;
        if (high < 0 || low < 0) throw new Error("SQLite 二进制编码无效");
        bytes[index] = (high << 4) | low;
      }
      return bytes;
    }
  }
}

export function readObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("复制对象无效");
  return value as Record<string, unknown>;
}

export function readText(value: unknown): string {
  if (typeof value !== "string" || !value.length || value.length > 4096 || value.includes("\0"))
    throw new Error("复制标识无效");
  return unicodeText(value);
}

export function readSqlValue(input: unknown): SqlValue {
  const value = readObject(input);
  switch (value.kind) {
    case "null":
      return { kind: "null" };
    case "integer": {
      if (
        typeof value.value !== "string" ||
        !/^-?(0|[1-9][0-9]{0,18})$/.test(value.value) ||
        value.value === "-0"
      )
        throw new Error("SQLite 整数编码无效");
      const integer = BigInt(value.value);
      if (integer < MIN_INTEGER || integer > MAX_COUNTER) throw new Error("SQLite 整数超出范围");
      return { kind: "integer", value: value.value };
    }
    case "real":
      if (typeof value.value !== "number" || !Number.isFinite(value.value))
        throw new Error("SQLite 实数无效");
      return { kind: "real", value: value.value };
    case "text":
      if (typeof value.value !== "string") throw new Error("SQLite 文本无效");
      return { kind: "text", value: unicodeText(value.value) };
    case "blob":
      if (typeof value.value !== "string" || !/^(?:[0-9a-f]{2})*$/.test(value.value))
        throw new Error("SQLite 二进制编码无效");
      return { kind: "blob", value: value.value };
    default:
      throw new Error("未知 SQLite 值类型");
  }
}

export function readReference(input: unknown): RowReference {
  const value = readObject(input);
  return { table: readText(value.table), key: readText(value.key), birth: readText(value.birth) };
}

const referenceKeys = new WeakMap<
  RowReference,
  {
    table: string;
    key: string;
    birth: string;
    reference: string;
    entity?: string;
  }
>();

function indexedReference(ref: RowReference) {
  let known = referenceKeys.get(ref);
  if (!known || known.table !== ref.table || known.key !== ref.key || known.birth !== ref.birth) {
    known = {
      table: ref.table,
      key: ref.key,
      birth: ref.birth,
      reference: JSON.stringify([ref.table, ref.key, ref.birth]),
    };
    referenceKeys.set(ref, known);
  }
  return known;
}

export const referenceKey = (ref: RowReference) => indexedReference(ref).reference;
export const entityKey = (ref: RowReference) => {
  const known = indexedReference(ref);
  return (known.entity ??= JSON.stringify([ref.table, ref.key]));
};

export function readFieldValue(input: unknown): FieldValue {
  const value = readObject(input);
  if (value.kind === "reference") return { kind: "reference", target: readReference(value.target) };
  if (value.kind !== "values" || !Array.isArray(value.values)) throw new Error("复制字段值无效");
  if (value.references !== undefined && !Array.isArray(value.references))
    throw new Error("结构化字段引用无效");
  const references = Array.isArray(value.references)
    ? value.references.map(input => {
        const reference = readObject(input);
        if (typeof reference.required !== "boolean") throw new Error("结构化引用约束无效");
        return { target: readReference(reference.target), required: reference.required };
      })
    : undefined;
  return {
    kind: "values",
    values: value.values.map(readSqlValue),
    ...(references ? { references } : {}),
  };
}
