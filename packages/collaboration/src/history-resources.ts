import * as Y from "yjs";
import {
  canonicalJson,
  RESOURCE_REFERENCE_PREFIX,
  resourceReferenceId,
} from "@tau/db-schema/replication";
import { collectNodeDocumentResources } from "./node-document";
import { readDocumentIdentity } from "./document-version";
import { isSafeResource } from "./resource-policy";

export interface HistoryResourceVersion {
  id: string;
  document_id: string;
  version_key: string;
  previous_id: string | null;
  target_id: string | null;
  checkpoint: number;
  metadata: string;
  state: Uint8Array | null;
  retired: number;
}

export function historyResourcePayloadHash<T>(
  version: HistoryResourceVersion,
  digest: (bytes: Uint8Array) => T
): T {
  const header = new TextEncoder().encode(
    canonicalJson([
      version.id,
      version.document_id,
      version.version_key,
      version.previous_id,
      version.target_id,
      Number(version.checkpoint),
      version.metadata,
      Number(version.retired),
    ])
  );
  const payload = new Uint8Array(header.length + (version.state?.length ?? 0));
  payload.set(header);
  if (version.state) payload.set(version.state, header.length);
  return digest(payload);
}

const isExternal = (reference: string, banner: unknown) =>
  !reference.startsWith("tau-collab") &&
  (isSafeResource(reference) ||
    (reference === banner &&
      /^(?:#|[a-z-]+$|(?:rgb|hsl)a?\(|(?:repeating-)?(?:linear|radial|conic)-gradient\(|var\(|url\()/i.test(
        reference
      ) &&
      isSafeResource(reference, "bannerBg")));

function inspectHistoryResources<T>(doc: Y.Doc, digest: (bytes: Uint8Array) => T) {
  const resources = new Set<string>(),
    unresolved = new Set<string>(),
    banner = doc.getMap("meta").get("bannerBg");
  for (const reference of collectNodeDocumentResources(doc)) {
    if (reference.startsWith(RESOURCE_REFERENCE_PREFIX))
      resources.add(resourceReferenceId(reference));
    else if (!isExternal(reference, banner)) unresolved.add(reference);
  }
  return {
    resources: [...resources].sort(),
    unresolved: [...unresolved].map(reference => digest(new TextEncoder().encode(reference))),
  };
}

/** 摘要端口可同步或异步；回放原件只在计算期间持有，不访问本机文件。 */
export function historyResourceValue<T>(
  version: HistoryResourceVersion,
  replay: () => Y.Doc,
  digest: (bytes: Uint8Array) => T
) {
  if (Number(version.retired) === 1 && !version.state)
    return {
      payloadHash: historyResourcePayloadHash(version, digest),
      stateHash: null,
      resources: [] as string[],
      unresolved: [digest(new TextEncoder().encode("retired-history-payload"))],
    };
  const doc = replay();
  try {
    const resources = inspectHistoryResources(doc, digest);
    return {
      payloadHash: historyResourcePayloadHash(version, digest),
      stateHash: digest(Y.encodeStateAsUpdate(doc)),
      ...resources,
    };
  } finally {
    doc.destroy();
  }
}

export function historyResourceChain(
  target: HistoryResourceVersion,
  read: (id: string) => HistoryResourceVersion | undefined
): HistoryResourceVersion[] {
  const chain: HistoryResourceVersion[] = [],
    seen = new Set<string>();
  let current = target,
    total = 0;
  for (;;) {
    if (seen.has(current.id) || current.document_id !== target.document_id || !current.state)
      throw new Error("历史准入身份链不完整或存在循环");
    seen.add(current.id);
    chain.push(current);
    total += current.state.byteLength;
    if (total > 64 * 1024 * 1024 || chain.length > 8192)
      throw new Error("历史准入回放超过接纳预算，原材料保留");
    if (current.checkpoint) break;
    if (!current.previous_id) throw new Error("历史准入缺少检查点");
    const prior = read(current.previous_id);
    if (!prior) throw new Error("历史准入缺少前一版本");
    current = prior;
  }
  return chain.reverse();
}

export function replayHistoryResourceChain(
  target: HistoryResourceVersion,
  chain: readonly HistoryResourceVersion[]
): Y.Doc {
  const doc = new Y.Doc({ gc: false });
  try {
    for (const part of chain) Y.applyUpdate(doc, part.state as Uint8Array);
    if (
      doc.store.pendingStructs ||
      doc.store.pendingDs ||
      readDocumentIdentity(doc).documentId !== target.document_id
    )
      throw new Error("历史准入的正文身份或先行结构不匹配");
    return doc;
  } catch (error) {
    doc.destroy();
    throw new Error("历史准入回放无效，原材料保留", { cause: error });
  }
}
