import { Gunzip } from "fflate";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  canonicalJson,
  nativeValue,
  readSqlValue,
  sqlValue,
  type FieldValue,
  type ReplicaValueCodec,
  type SqlValue,
} from "@tau/db-schema/replication";
import { jsonValueReplicaCodec } from "./replica-json-value";

const MAX_BYTES = 8 * 1024 * 1024;
const HEADER_BYTES = 36;
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
  return (value ^ 0xffffffff) >>> 0;
}
function normalized(values: readonly SqlValue[]): readonly SqlValue[] {
  const [state, codec] = values;
  if (
    values.length !== 2 ||
    codec?.kind !== "text" ||
    !["raw", "gzip-v1"].includes(codec.value) ||
    !state ||
    !["null", "blob"].includes(state.kind)
  )
    throw new Error("历史压缩载荷的列或编码无效");
  if (state.kind === "null") return [state, sqlValue("raw")];
  const bytes = nativeValue(state);
  if (!(bytes instanceof Uint8Array)) throw new Error("历史压缩载荷不是二进制");
  const decoded = decodeReplicaHistoryPayload(codec.value, bytes);
  return codec.value === "raw" ? [state, codec] : [sqlValue(decoded), sqlValue("raw")];
}

export function decodeReplicaHistoryPayload(codec: string, bytes: Uint8Array): Uint8Array {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_BYTES)
    throw new Error("历史压缩载荷超过预算");
  if (codec === "raw") return bytes;
  if (codec !== "gzip-v1") throw new Error("历史压缩载荷编码无效");
  if (bytes.length < HEADER_BYTES + 18) throw new Error("历史压缩载荷头不完整");
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    size = header.getUint32(0, true);
  if (!size || size > MAX_BYTES) throw new Error("历史压缩原件超过预算");
  const output = new Uint8Array(size);
  let offset = 0,
    memberStart = 0,
    finished = false;
  const verifyMember = (end: number) => {
    const raw = output.subarray(memberStart, offset);
    if (
      header.getUint32(end - 8, true) !== crc32(raw) ||
      header.getUint32(end - 4, true) !== raw.length
    )
      throw new Error("历史压缩成员校验失败");
    memberStart = offset;
  };
  const stream = new Gunzip((chunk, final) => {
    if (offset + chunk.length > size) throw new Error("历史压缩原件长度不符");
    output.set(chunk, offset);
    offset += chunk.length;
    finished = final;
  });
  // fflate 不校验 GZIP 尾部，必须与原生解码器保持相同的损坏拒绝契约。
  stream.onmember = at => verifyMember(HEADER_BYTES + at);
  for (let at = HEADER_BYTES; at < bytes.length; at += 256)
    stream.push(bytes.subarray(at, Math.min(at + 256, bytes.length)), at + 256 >= bytes.length);
  verifyMember(bytes.length);
  if (
    !finished ||
    offset !== size ||
    !sha256(output).every((value, index) => value === bytes[index + 4])
  )
    throw new Error("历史压缩原件摘要或长度不符");
  return output;
}
const register = jsonValueReplicaCodec();
function inner(value: FieldValue): FieldValue {
  if (
    value.kind !== "values" ||
    value.values.length !== 2 ||
    value.values[1]?.kind !== "text" ||
    value.values[1].value !== "raw"
  )
    throw new Error("历史复制载荷无效");
  return { kind: "values", values: [value.values[0]] };
}
function packed(value: FieldValue): FieldValue {
  if (value.kind !== "values" || value.values.length !== 1) throw new Error("历史复制寄存器无效");
  return { kind: "values", values: [value.values[0], sqlValue("raw")] };
}
/** 压缩仅改变本机物理表示，复制版本保存解码后的原件。 */
export const historyPayloadReplicaCodec: ReplicaValueCodec = {
  fromSql(values, previous, context) {
    return packed(
      register.fromSql(
        [sqlValue(canonicalJson(normalized(values)[0]))],
        previous && inner(previous),
        context
      )
    );
  },
  toSql(value) {
    const sql = register.toSql(inner(value))[0];
    if (sql?.kind !== "text") throw new Error("历史复制原件编码无效");
    return normalized([readSqlValue(JSON.parse(sql.value)), sqlValue("raw")]);
  },
  merge(left, right) {
    return packed(register.merge(inner(left), inner(right)));
  },
  normalizeSql: normalized,
};
