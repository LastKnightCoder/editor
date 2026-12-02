import { canonicalContractJson } from "@tau/db-schema/content-contracts";
import { contentProjectionsEqual } from "@tau/collaboration";
import type { ContentDetailResponse } from "../../types";
import type { ContentDocumentStateResponse } from "../../services/content-document-state";
import type { LocalContentSaveTransport } from "../../services/local-content-checkpoint";

/** 仅替代 IPC 存储边界；候选捕获、合并、校验和正文运行时使用真实实现。 */
export function localContentNative() {
  const heads = new Map<number, ContentDetailResponse>();
  const states = new Map<number, ContentDocumentStateResponse>();
  const cacheReceipts = new Map<string, { cacheRevision: string; stateHash: string }>();
  let sequence = 0;
  return {
    cacheReceipts,
    reset() {
      heads.clear();
      states.clear();
      cacheReceipts.clear();
      sequence = 0;
    },
    stageInitial(head: ContentDetailResponse, state: ContentDocumentStateResponse) {
      if (!state.initial || head.stateHash != null) throw new Error("初始化夹具不能冒充已有检查点");
      heads.set(head.contentId, structuredClone(head));
      states.set(head.contentId, structuredClone(state));
    },
    async read(detail: ContentDetailResponse) {
      if (!heads.has(detail.contentId)) heads.set(detail.contentId, structuredClone(detail));
      return structuredClone(states.get(detail.contentId) ?? null);
    },
    async load(id: number) {
      const head = heads.get(id);
      if (!head) throw new Error("CONTENT_NOT_FOUND");
      return structuredClone(head);
    },
    save: (async (
      payload: Parameters<LocalContentSaveTransport>[0] & {
        cacheReceipt?: { cacheId: string; cacheRevision: string };
      }
    ) => {
      const value = await payload.snapshot.prepare(),
        before = heads.get(value.contentId);
      if (!before) throw new Error("CONTENT_NOT_FOUND");
      const recordReceipt = () => {
        if (payload.cacheReceipt)
          cacheReceipts.set(payload.cacheReceipt.cacheId, {
            cacheRevision: payload.cacheReceipt.cacheRevision,
            stateHash: value.documentState.hash,
          });
      };
      if (before.stateHash === value.documentState.hash) {
        recordReceipt();
        return structuredClone(before);
      }
      if (
        before.revision !== value.expectedRevision ||
        (before.stateHash ?? undefined) !== value.documentState.expectedHash
      )
        throw new Error("CONTENT_STATE_CONFLICT: 观察头已变化");
      const changed =
        !contentProjectionsEqual(before.content, value.content) ||
        canonicalContractJson(before.contracts ?? {}) !== canonicalContractJson(value.contracts);
      const detail: ContentDetailResponse = {
        ...before,
        content: value.content as ContentDetailResponse["content"],
        contracts: value.contracts,
        revision: changed ? `native-${++sequence}` : before.revision,
        documentTitle: before.documentTitle == null ? null : value.documentState.title,
        stateHash: value.documentState.hash,
        stateIntent: null,
      };
      heads.set(detail.contentId, structuredClone(detail));
      states.set(detail.contentId, {
        state: value.documentState.state,
        hash: value.documentState.hash,
        projectionRevision: detail.revision ?? "",
      });
      recordReceipt();
      return structuredClone(detail);
    }) satisfies LocalContentSaveTransport,
  };
}
