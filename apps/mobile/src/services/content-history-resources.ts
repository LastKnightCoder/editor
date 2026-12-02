import {
  base64ToBytes,
  historyResourceChain,
  historyResourcePayloadHash,
  historyResourceValue,
  replayHistoryResourceChain,
  type HistoryResourceVersion,
  type DocumentHistoryEntry,
} from "@tau/collaboration";
import { canonicalJson, type HistoryResourceSet } from "@tau/db-schema/replication";

export interface HistoryResourceCandidate {
  phase: "prepared" | "pending" | "migration-required";
  ready: boolean;
  chain: (Omit<HistoryResourceVersion, "state"> & { state: string | null })[];
}
export interface HistoryResourceCommit {
  versionId: string;
  chain: { id: string; payloadHash: string }[];
  value: HistoryResourceSet;
}
export interface HistoryResourceScope {
  expectedDatabaseName: string;
  expectedGeneration: string;
  contentId: number;
  expectedCreatedAt: number;
  expectedSourceId: string;
  expectedDocumentId: string;
}
export type ScopedHistoryResourceCommit = HistoryResourceCommit & { scope: HistoryResourceScope };
export interface LocalHistoryResourceVersion {
  entry: DocumentHistoryEntry;
  updates: string[];
  previousSequence: number | null;
  versionKey: string;
  undone: boolean;
  resourceCandidate: HistoryResourceCandidate;
  resourceScope: HistoryResourceScope;
  resourceInventory: HistoryResourceSet | null;
}

export async function calculateHistoryResourceCandidate(
  candidate: HistoryResourceCandidate,
  check: () => void
): Promise<HistoryResourceCommit> {
  check();
  const chain = candidate.chain.map(version => ({
    ...version,
    state: version.state === null ? null : base64ToBytes(version.state),
  }));
  const target = chain.at(-1);
  if (!target) throw new Error("CONTENT_HISTORY_CONFLICT: 资源候选缺少原历史");
  if (!(target.retired === 1 && target.state === null)) {
    const versions = new Map(chain.map(version => [version.id, version])),
      expected = historyResourceChain(target, id => versions.get(id));
    if (
      versions.size !== chain.length ||
      canonicalJson(expected.map(v => v.id)) !== canonicalJson(chain.map(v => v.id))
    )
      throw new Error("CONTENT_HISTORY_CONFLICT: 资源候选包含不匹配的原历史链");
  } else if (chain.length !== 1) throw new Error("CONTENT_HISTORY_CONFLICT: 已退役历史候选不完整");
  const digest = async (bytes: Uint8Array) => {
    const value = new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)));
    check();
    return Array.from(value, byte => byte.toString(16).padStart(2, "0")).join("");
  };
  const computed = historyResourceValue(
    target,
    () => replayHistoryResourceChain(target, chain),
    digest
  );
  const [payloadHash, stateHash, unresolved, proof] = await Promise.all([
    computed.payloadHash,
    computed.stateHash,
    Promise.all(computed.unresolved),
    Promise.all(
      chain.map(async version => ({
        id: version.id,
        payloadHash: await historyResourcePayloadHash(version, digest),
      }))
    ),
  ]);
  check();
  return {
    versionId: target.id,
    chain: proof,
    value: { payloadHash, stateHash, resources: computed.resources, unresolved: unresolved.sort() },
  };
}

/** 有界处理持久缺口；丢确认可重读，旧原件和旧路径不被改写。 */
export async function prepareHistoryResources(
  access: {
    read(): Promise<HistoryResourceCandidate>;
    commit(value: HistoryResourceCommit): Promise<void>;
    check(): void;
  },
  limit = 4
): Promise<boolean> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 16)
    throw new Error("历史资源准备批次超过预算");
  for (let index = 0; index <= limit; index++) {
    access.check();
    const candidate = await access.read();
    access.check();
    if (candidate.ready) return true;
    if (!candidate.chain.length || index === limit) return false;
    const value = await calculateHistoryResourceCandidate(candidate, access.check);
    access.check();
    await access.commit(value);
    access.check();
  }
  return false;
}
