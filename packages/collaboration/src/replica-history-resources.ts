import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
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
import {
  historyResourceValue,
  historyResourcePayloadHash as payloadHash,
  historyResourceChain,
  replayHistoryResourceChain,
  type HistoryResourceVersion,
} from "./history-resources";
import { decodeReplicaHistoryPayload } from "./replica-history-payload";

const portableDigest = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
const text = (row: ReplicaSqlRow, key: string) => {
  const value = row[key];
  if (value?.kind !== "text") throw new Error("历史准入字段不是文本");
  return value.value;
};

/** 两端共用身份链及资源准入，宿主只可替换等价的摘要与物理解码端口。 */
export function createHistoryResourceAdmission(
  digest = portableDigest,
  decode = decodeReplicaHistoryPayload
) {
  const verified = new Map<string, { value: HistoryResourceSet; bytes: number }>();
  let verifiedBytes = 0;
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
          ? decode(text(row, "payload_codec"), nativeValue(bytes) as Uint8Array)
          : null,
      retired: integer("retired"),
    };
  }
  const historyResourcePayloadHash = (target: HistoryResourceVersion) =>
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
  function expectedHistoryResourceValue(
    target: HistoryResourceVersion,
    read: ReplicaSqlRead
  ): HistoryResourceSet {
    if (Number(target.retired) === 1 && !target.state) return resourceValue(target, []);
    const chain = historyResourceChain(target, id => {
      const row = read("content_history_versions", [sqlValue(id)]);
      return row && version(row);
    });
    const key = digest(
        new TextEncoder().encode(canonicalJson(chain.map(historyResourcePayloadHash)))
      ),
      known = verified.get(key);
    if (known) {
      verified.delete(key);
      verified.set(key, known);
      return known.value;
    }
    const value = resourceValue(target, chain),
      bytes = new TextEncoder().encode(canonicalJson(value)).byteLength + key.length;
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
  const historyResourceRowValidation: NonNullable<ReplicaValueCodec["rowValidation"]> = {
    cacheable: true,
    reads: ["content_history_versions"],
    validate(row, read) {
      const original = read("content_history_versions", [sqlValue(text(row, "version_id"))]);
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
  return { historyResourceRowValidation, expectedHistoryResourceValue, historyResourcePayloadHash };
}
