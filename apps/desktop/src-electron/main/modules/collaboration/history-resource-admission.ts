import {
  historyResourceValue,
  historyResourcePayloadHash as payloadHash,
  historyResourceChain,
  replayHistoryResourceChain,
  type HistoryResourceVersion,
} from "@tau/collaboration";
import {
  canonicalJson,
  nativeValue,
  readHistoryResourceSet,
  sqlValue,
  type ReplicaSqlRead,
  type ReplicaSqlRow,
  type ReplicaValueCodec,
  type HistoryResourceSet,
} from "@tau/db-schema/replication";
import { createHash } from "node:crypto";
import { decodeHistoryPayload } from "../history-payload";

const verified = new Map<string, { value: HistoryResourceSet; bytes: number }>();
let verifiedBytes = 0;

const text = (row: ReplicaSqlRow, key: string) => {
  const value = row[key];
  if (value?.kind !== "text") throw new Error("历史准入字段不是文本");
  return value.value;
};
function version(row: ReplicaSqlRow): HistoryResourceVersion {
  const optional = (key: string) => (row[key]?.kind === "null" ? null : text(row, key));
  const integer = (key: string) => {
    const value = row[key];
    if (value?.kind !== "integer" || !["0", "1"].includes(value.value))
      throw new Error("历史准入标志无效");
    return Number(value.value);
  };
  const bytes = row.state;
  if (!bytes || !["null", "blob"].includes(bytes.kind)) throw new Error("历史准入载荷无效");
  return {
    id: text(row, "id"),
    document_id: text(row, "document_id"),
    version_key: text(row, "version_key"),
    previous_id: optional("previous_id"),
    target_id: optional("target_id"),
    checkpoint: integer("checkpoint"),
    metadata: text(row, "metadata"),
    state:
      bytes.kind === "blob"
        ? decodeHistoryPayload(text(row, "payload_codec"), nativeValue(bytes) as Uint8Array)
        : null,
    retired: integer("retired"),
  };
}
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const historyResourcePayloadHash = (target: HistoryResourceVersion) =>
  payloadHash(target, digest);
function resourceValue(
  target: HistoryResourceVersion,
  chain: readonly HistoryResourceVersion[]
): HistoryResourceSet {
  const computed = historyResourceValue(
    target,
    () => replayHistoryResourceChain(target, chain),
    digest
  );
  return { ...computed, unresolved: computed.unresolved.sort() };
}

/** 先读取原身份链再复用内容摘要；不保留二进制或活跃文档，祖先改写不会命中旧依据。 */
export function expectedHistoryResourceValue(
  target: HistoryResourceVersion,
  read: ReplicaSqlRead
): HistoryResourceSet {
  if (Number(target.retired) === 1 && !target.state) return resourceValue(target, []);
  const chain = historyResourceChain(target, id => {
      const row = read("content_history_versions", [sqlValue(id)]);
      return row && version(row);
    }),
    key = createHash("sha256")
      .update(canonicalJson(chain.map(historyResourcePayloadHash)))
      .digest("hex"),
    known = verified.get(key);
  if (known) {
    verified.delete(key);
    verified.set(key, known);
    return known.value;
  }
  const value = resourceValue(target, chain),
    bytes = Buffer.byteLength(canonicalJson(value)) + key.length;
  if (bytes <= 4 * 1024 * 1024) {
    verified.set(key, { value, bytes });
    verifiedBytes += bytes;
    while (verifiedBytes > 4 * 1024 * 1024) {
      const first = verified.entries().next().value;
      if (!first) break;
      verified.delete(first[0]);
      verifiedBytes -= first[1].bytes;
    }
  }
  return value;
}

export const historyResourceRowValidation: NonNullable<ReplicaValueCodec["rowValidation"]> = {
  reads: ["content_history_versions"],
  validate(row, read) {
    const id = text(row, "version_id"),
      original = read("content_history_versions", [sqlValue(id)]);
    if (!original) throw new Error("历史资源准入缺少原版本");
    const target = version(original),
      metadata = JSON.parse(target.metadata) as { kind?: string; sealed?: boolean };
    if (metadata.kind === "edit" && metadata.sealed !== true)
      throw new Error("历史资源准入要求封口版本");
    const set = readHistoryResourceSet(JSON.parse(text(row, "data"))),
      expected = expectedHistoryResourceValue(target, read);
    if (canonicalJson(set) !== canonicalJson(expected))
      throw new Error("历史资源准入与原载荷或回放状态不一致，原材料保留");
  },
};
