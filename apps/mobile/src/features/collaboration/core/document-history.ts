import * as Y from "yjs";
import {
  base64ToBytes,
  buildDocumentHistoryUpdate,
  readDocumentHistoryPreview,
  type DocumentHistoryAction,
  type DocumentHistoryEntry,
  type DocumentHistoryPreview,
  type DocumentHistoryReader,
} from "@tau/collaboration";
import * as tauri from "../../../services/tauri";
import { request } from "./rest";
import { verifyHistoryVersionResources, localizeHistoryPreview } from "./history-resources";
import type { ScopedHistoryResourceCommit } from "../../../services/content-history-resources";
import { captureContentWriteContext } from "../../../services/content-write-context";

export interface HistoryApi {
  subscribe?(changed: () => void, failed: (error: unknown) => void): () => void;
  list(before?: number): Promise<DocumentHistoryEntry[]>;
  preview(sequence: number, compare?: boolean): Promise<DocumentHistoryPreview>;
  apply(action: DocumentHistoryAction): Promise<unknown>;
  resolveResource?(reference: string): Promise<string>;
}

export function sharedHistoryApi(
  serverUrl: string,
  documentId: string,
  flush?: () => Promise<void>
): HistoryApi {
  const path = `/v1/documents/${encodeURIComponent(documentId)}/history`;
  return {
    list: before =>
      request({ serverUrl, path: before === undefined ? path : `${path}?before=${before}` }),
    preview: (sequence, compare) =>
      request({ serverUrl, path: `${path}/${sequence}${compare ? "?compare=current" : ""}` }),
    apply: async body => {
      await flush?.();
      return request({ serverUrl, path: `${path}/apply`, method: "POST", body });
    },
  };
}

const revision = async (state: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(state))))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");

async function readLocalHistory(
  id: string,
  sequence: number,
  check: () => void
): Promise<
  DocumentHistoryReader & { versionKey: string; resourceProofs: ScopedHistoryResourceCommit[] }
> {
  const version = await tauri.collabLocalHistoryVersion(id, sequence);
  check();
  const previous =
    version.entry.kind === "baseline"
      ? undefined
      : await tauri.collabLocalHistoryVersion(
          id,
          version.previousSequence ?? sequence - 1,
          sequence
        );
  check();
  const target = await verifyHistoryVersionResources(version, check),
    prior = previous && (await verifyHistoryVersionResources(previous, check));
  check();
  return {
    versionKey: version.versionKey,
    resourceProofs: [target, ...(prior ? [prior] : [])],
    previousSequence: () => version.previousSequence ?? sequence - 1,
    entry: () => version.entry,
    undone: () => version.undone,
    replay: (_id, requested) => {
      const updates =
        requested === sequence
          ? version.updates
          : requested === version.previousSequence
            ? previous?.updates
            : undefined;
      if (!updates) throw new Error("历史版本已失效");
      const doc = new Y.Doc({ gc: false });
      try {
        for (const update of updates) {
          Y.applyUpdate(doc, base64ToBytes(update));
          if (doc.store.pendingStructs || doc.store.pendingDs)
            throw new Error("历史版本缺少先行增量");
        }
        return doc;
      } catch (error) {
        doc.destroy();
        throw error;
      }
    },
  };
}

export function localHistoryApi(
  id: string,
  doc: Y.Doc,
  requireWrite: () => void,
  flush: () => Promise<void>,
  commit: (
    update: Uint8Array,
    action: DocumentHistoryAction & {
      targetVersion: string;
      targetOperationId: string;
      resourceProofs?: ScopedHistoryResourceCommit[];
    }
  ) => Promise<void>,
  onPreview: (entry: DocumentHistoryEntry) => void,
  check: () => void = () => undefined
): HistoryApi {
  let writing = false;
  let resourceProof: ScopedHistoryResourceCommit | undefined;
  let pendingAction:
    | {
        key: string;
        state: Uint8Array;
        update: Uint8Array;
        action: DocumentHistoryAction & {
          targetVersion: string;
          targetOperationId: string;
          resourceProofs: ScopedHistoryResourceCommit[];
        };
      }
    | undefined;
  const resolveResource = async (reference: string, proof = resourceProof) => {
    check();
    if (!proof) throw new Error("CONTENT_HISTORY_CONFLICT: 缺少历史资源来源");
    const context = await captureContentWriteContext(proof.scope.expectedDatabaseName);
    check();
    if (context.generation !== proof.scope.expectedGeneration)
      throw new Error("DATABASE_REPLACED: 历史资源资料库代次已变化");
    const path = await tauri.resolveLibraryResource(reference, {
      context,
      sourceId: proof.scope.expectedSourceId,
    });
    check();
    return path;
  };
  return {
    resolveResource,
    subscribe(changed, failed) {
      let closed = false,
        stop: (() => void) | undefined;
      void (async () => {
        check();
        const context = await captureContentWriteContext(resourceProof?.scope.expectedDatabaseName);
        check();
        const { subscribeReplicaCommits } = await import("../../../services/replica-notices");
        if (closed) return;
        const release = await subscribeReplicaCommits(context, () => {
          if (closed) return;
          try {
            check();
          } catch {
            return;
          }
          changed();
        });
        if (closed) release();
        else {
          stop = release;
          changed();
        }
      })().catch(error => {
        if (!closed) failed(error);
      });
      return () => {
        closed = true;
        stop?.();
      };
    },
    list: async before => {
      await flush();
      check();
      const entries = await tauri.collabLocalHistoryList(id, before);
      check();
      return entries;
    },
    preview: async (sequence, compare) => {
      await flush();
      check();
      const archive = await readLocalHistory(id, sequence, check);
      onPreview(archive.entry(id, sequence));
      const preview = readDocumentHistoryPreview(
        archive,
        id,
        sequence,
        await revision(Y.encodeStateAsUpdate(doc)),
        "local",
        true,
        compare ? doc : undefined,
        doc
      );
      const target = archive.resourceProofs[0];
      if (!target) throw new Error("CONTENT_HISTORY_CONFLICT: 缺少历史资源依据");
      resourceProof = target;
      return localizeHistoryPreview(
        preview,
        target,
        archive.resourceProofs[1],
        resolveResource,
        check
      );
    },
    apply: async action => {
      if (writing) throw new Error("正文已有历史操作正在提交");
      writing = true;
      try {
        requireWrite();
        await flush();
        check();
        const key = JSON.stringify(action);
        if (pendingAction && pendingAction.key !== key)
          throw new Error("HISTORY_ACTION_PENDING: 上次历史操作尚未确认，请先重试或重新打开正文");
        if (pendingAction?.key === key) {
          const current = Y.encodeStateAsUpdate(doc);
          if (
            current.length !== pendingAction.state.length ||
            current.some((byte, index) => byte !== pendingAction?.state[index])
          )
            throw new Error("CONTENT_STATE_CONFLICT: 上次历史操作尚未确认，请先恢复原日志");
          await commit(pendingAction.update, pendingAction.action);
          pendingAction = undefined;
          return;
        }
        const entries = await readLocalHistory(id, action.sequence, check);
        const proofs =
          action.kind === "undo" ? entries.resourceProofs : entries.resourceProofs.slice(0, 1);
        if (proofs.some(proof => proof.value.unresolved.length))
          throw new Error("HISTORY_RESOURCE_UNAVAILABLE: 部分附件没有可验证的历史副本，原正文保留");
        const state = Y.encodeStateAsUpdate(doc);
        const observed = await revision(state);
        const update = await buildDocumentHistoryUpdate(
          entries,
          id,
          doc,
          action,
          observed,
          "local",
          true,
          { allowLocalResources: true }
        );
        requireWrite();
        const latest = Y.encodeStateAsUpdate(doc);
        if (latest.length !== state.length || !latest.every((byte, index) => byte === state[index]))
          throw new Error("正文已变化，请重新查看历史版本");
        const preparedAction = {
          ...action,
          targetVersion: entries.versionKey,
          targetOperationId: entries.entry(id, action.sequence).operationId,
          resourceProofs: proofs,
        };
        pendingAction = { key, state, update, action: preparedAction };
        await commit(update, preparedAction);
        pendingAction = undefined;
      } finally {
        writing = false;
      }
    },
  };
}
