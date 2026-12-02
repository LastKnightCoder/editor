import * as Y from "yjs";
import { base64ToBytes, readDocumentIdentity, validateNodeDocument } from "@tau/collaboration";
import type { ContentDetailResponse } from "../types";
import type { ContentWriteContext } from "./content-write-context";
import type { ContentDocumentStateResponse } from "./content-document-state";
import type { ContentCacheReceipt } from "./tauri";

interface CachePrefix {
  revision: string;
  state: string;
  updates: string[];
  metadata: {
    mode?: string;
    source?: {
      librarySourceId?: string;
      contentDocumentId?: string;
      contentId?: number;
      contentCreatedAt?: number;
      generation?: string;
    };
  };
}

/** 完整编码包含删除信息；只有主库覆盖本轮耐久缓存才提交准确前缀。 */
export async function prepareHistoryCachePrefix(
  detail: ContentDetailResponse,
  context: ContentWriteContext,
  access: {
    readState(): Promise<ContentDocumentStateResponse | null>;
    readCache(id: string): Promise<CachePrefix | null>;
    check(): void;
  }
): Promise<ContentCacheReceipt | undefined> {
  const cacheId = `local:${detail.librarySourceId}:${detail.documentId}${context.generation ? `:${context.generation}` : ""}`;
  const cached = await access.readCache(cacheId);
  access.check();
  if (!cached) return;
  const source = cached.metadata.source;
  if (
    cached.metadata.mode !== "local" ||
    !source ||
    source.librarySourceId !== detail.librarySourceId ||
    source.contentDocumentId !== detail.documentId ||
    source.contentId !== detail.contentId ||
    source.contentCreatedAt !== detail.createTime ||
    (source.generation && source.generation !== context.generation)
  )
    throw new Error("CONTENT_SOURCE_CONFLICT: 历史缓存来源已变化");
  const state = await access.readState();
  access.check();
  if (
    !state ||
    state.initial ||
    state.intents?.length ||
    state.hash !== detail.stateHash ||
    state.projectionRevision !== detail.revision
  )
    return;
  const bytes = base64ToBytes(state.state),
    digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes))),
      byte => byte.toString(16).padStart(2, "0")
    ).join("");
  if (digest !== detail.stateHash)
    throw new Error("CONTENT_STATE_CONFLICT: 历史准备正文摘要不一致");
  const canonical = new Y.Doc({ gc: false }),
    cache = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(canonical, bytes);
    Y.applyUpdate(cache, base64ToBytes(cached.state));
    for (const update of cached.updates) Y.applyUpdate(cache, base64ToBytes(update));
    const identity = readDocumentIdentity(canonical);
    await validateNodeDocument(cache, identity, undefined, { allowLocalResources: true });
    access.check();
    const before = Y.encodeStateAsUpdate(canonical);
    Y.applyUpdate(canonical, Y.encodeStateAsUpdate(cache));
    if (canonical.store.pendingStructs || canonical.store.pendingDs) return;
    const after = Y.encodeStateAsUpdate(canonical);
    if (before.length !== after.length || before.some((byte, index) => byte !== after[index]))
      return;
    return { cacheId, cacheRevision: cached.revision };
  } finally {
    canonical.destroy();
    cache.destroy();
  }
}
