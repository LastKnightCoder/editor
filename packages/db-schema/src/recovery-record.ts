import { canonicalJson, readObject, readText } from "./replication/value";

export const RECOVERY_PART_BYTES = 16 * 1024;
export const RECOVERY_HEADER_BYTES = 1024 * 1024;
const magic = Uint8Array.from([84, 65, 85, 82, 69, 67, 48, 49]);
export type RecoveryStorageClass = "null" | "integer" | "real" | "text" | "blob";
export interface RecoveryColumn {
  readonly name: string;
  readonly declaration: string;
  readonly primaryKey: number;
  readonly hidden: number;
  readonly storage: RecoveryStorageClass;
  readonly bytes: number;
}
export interface RecoveryHeader {
  readonly format: "tau/sqlite-row";
  readonly version: 1;
  readonly source: string;
  readonly component: string;
  readonly reason: string;
  readonly table: string;
  readonly sql: string;
  readonly encoding: "UTF-8" | "UTF-16le" | "UTF-16be";
  readonly columns: readonly RecoveryColumn[];
}
export type RecoveryValue =
  | { readonly type: "null" }
  | { readonly type: "integer"; readonly value: string }
  | { readonly type: "real"; readonly bits: string }
  | { readonly type: "text" | "blob"; readonly bytes: Uint8Array };

function header(input: unknown): RecoveryHeader {
  const value = readObject(input);
  if (
    value.format !== "tau/sqlite-row" ||
    value.version !== 1 ||
    typeof value.sql !== "string" ||
    !["UTF-8", "UTF-16le", "UTF-16be"].includes(String(value.encoding)) ||
    !Array.isArray(value.columns) ||
    !value.columns.length ||
    value.columns.length > 32767
  )
    throw new Error("恢复材料头无效或版本不兼容");
  const names = new Set<string>();
  const columns = value.columns.map(raw => {
    const column = readObject(raw),
      name = readText(column.name);
    if (
      names.has(name) ||
      typeof column.declaration !== "string" ||
      !Number.isSafeInteger(column.primaryKey) ||
      Number(column.primaryKey) < 0 ||
      !Number.isSafeInteger(column.hidden) ||
      Number(column.hidden) < 0 ||
      !["null", "integer", "real", "text", "blob"].includes(String(column.storage)) ||
      !Number.isSafeInteger(column.bytes) ||
      Number(column.bytes) < 0
    )
      throw new Error("恢复材料列定义无效");
    names.add(name);
    const storage = column.storage as RecoveryStorageClass,
      bytes = Number(column.bytes);
    if (
      (storage === "null" && bytes !== 0) ||
      ((storage === "integer" || storage === "real") && bytes !== 8)
    )
      throw new Error("恢复材料列长度无效");
    return {
      name,
      declaration: column.declaration,
      primaryKey: Number(column.primaryKey),
      hidden: Number(column.hidden),
      storage,
      bytes,
    };
  });
  return {
    format: "tau/sqlite-row",
    version: 1,
    source: readText(value.source),
    component: readText(value.component),
    reason: readText(value.reason),
    table: readText(value.table),
    sql: value.sql,
    encoding: value.encoding as RecoveryHeader["encoding"],
    columns,
  };
}
export function encodeRecoveryHeader(value: RecoveryHeader): Uint8Array {
  const encoded = new TextEncoder().encode(canonicalJson(header(value)));
  if (encoded.length > RECOVERY_HEADER_BYTES) throw new Error("恢复材料头超过预算，原记录保留");
  const bytes = new Uint8Array(12 + encoded.length);
  bytes.set(magic);
  new DataView(bytes.buffer).setUint32(8, encoded.length, false);
  bytes.set(encoded, 12);
  return bytes;
}
export function readRecoveryHeader(
  bytes: Uint8Array
): { header: RecoveryHeader; offset: number } | undefined {
  if (bytes.length < 12) return undefined;
  if (!magic.every((byte, index) => bytes[index] === byte)) throw new Error("恢复材料格式无效");
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, false);
  if (length > RECOVERY_HEADER_BYTES) throw new Error("恢复材料头超过读取预算");
  if (bytes.length < 12 + length) return undefined;
  return {
    header: header(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(12, 12 + length)))
    ),
    offset: 12 + length,
  };
}
/** 文本仍返回原字节；查看器不能用容错转码覆盖保全材料。 */
export function decodeRecoveryRecord(bytes: Uint8Array): {
  header: RecoveryHeader;
  values: readonly RecoveryValue[];
} {
  const parsed = readRecoveryHeader(bytes);
  if (!parsed) throw new Error("恢复材料头未齐");
  let offset = parsed.offset;
  const values: RecoveryValue[] = parsed.header.columns.map(column => {
    const end = offset + column.bytes;
    if (!Number.isSafeInteger(end) || end > bytes.length) throw new Error("恢复材料正文未齐");
    const data = new Uint8Array(bytes.buffer, bytes.byteOffset + offset, column.bytes);
    offset = end;
    if (column.storage === "null") return { type: "null" };
    const view = () => new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (column.storage === "integer")
      return { type: "integer", value: String(view().getBigInt64(0, false)) };
    if (column.storage === "real")
      return {
        type: "real",
        bits: Array.from(data, byte => byte.toString(16).padStart(2, "0")).join(""),
      };
    return { type: column.storage, bytes: data };
  });
  if (offset !== bytes.length) throw new Error("恢复材料存在未声明的尾部数据");
  return { header: parsed.header, values };
}
