import { matchingInputDrafts, nodeRetentions } from "../features/collaboration/core/retention";
import * as Y from "yjs";
import * as tauri from "../services/tauri";
import { commitLocalHistoryUpdate } from "../services/commit-local-history";
import {
  bytesToBase64,
  canMergeHistoryEntry,
  readNodeDocument,
  validateNodeDocument,
} from "@tau/collaboration";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Descendant } from "slate";
import { NodeTree, isCollaborationResource, type ContentNode } from "@tau/collaboration";
import { createNodeTreeDocument } from "@tau/editor-collab";
import { createValueDocument, type EditorDocument, type EditorKit } from "@tau/editor";
import { mapNodeResources } from "@tau/db-schema/content-resources";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { IEditorNodeViews } from "@tau/editor/source-contracts";
import { IResourceService } from "@tau/shared/host-services";
import { mobileContentPlugins } from "../app/plugins/content";
import { getMobileContentKit } from "../services/editorKit";
import type { ContentDetailResponse } from "../types";
import { toast } from "../components/toast";
import { usePageResourceEffect } from "../router/PageResourceScope";
import { flushRetiredLocalContent, retireLocalContent } from "../services/localContentRetirement";
import { localHistoryApi, type HistoryApi } from "../features/collaboration/core/document-history";
import {
  loadLocalContent,
  localContentCacheId,
  projectLocalContent,
} from "../services/load-local-content";
import { captureContentWriteContext } from "../services/content-write-context";
import {
  LocalContentCheckpoint,
  type ContentCheckpointBinding,
  type LocalContentSaveTransport,
} from "../services/local-content-checkpoint";
import {
  localizeFragmentResources,
  registerContentResourceSource,
} from "../features/collaboration/core/resources";

import {
  activeDatabase,
  databaseReplacementState,
  subscribeDatabaseReplacement,
} from "../services/database-runtime";

export type LocalContentDocument = EditorDocument & {
  flush(): Promise<void>;
  prepareResource(path: string): Promise<string>;
  editHistory?: HistoryApi;
  checkpoint?: ContentCheckpointBinding;
};

export const contentLineage = (contentId?: number) => `content:${contentId ?? 0}`;

export default function useLocalContentDocument(options: {
  contentId?: number;
  content: Descendant[];
  metadata?: ContentDetailResponse;
  version: number;
  kit?: EditorKit;
  guard?: () => void;
  canWrite?: () => boolean;
  storage?: {
    load(contentId: number): Promise<ContentDetailResponse>;
    save: LocalContentSaveTransport;
  };
  onInitialized?: (detail: ContentDetailResponse) => void;
  onStateChange?: () => void;
  onChange: (value: Descendant[], contracts?: ContentContractDictionary) => void;
}): LocalContentDocument | undefined {
  const latest = useRef(options);
  latest.current = options;
  const databaseName = activeDatabase();
  const replacement = useSyncExternalStore(subscribeDatabaseReplacement, () =>
    databaseReplacementState(databaseName)
  );
  const assertStorageActive = () => {
    const current = databaseReplacementState(databaseName);
    if (
      current.active ||
      current.version !== replacement.version ||
      activeDatabase() !== databaseName
    )
      throw new Error("DATABASE_REPLACED: 当前正文已重新下载");
  };
  const assertActive = () => {
    assertStorageActive();
    latest.current.guard?.();
  };
  const canWrite = () => {
    try {
      assertActive();
      return latest.current.canWrite?.() !== false;
    } catch {
      return false;
    }
  };
  const writable = canWrite();
  const identity = (value: typeof options) =>
    JSON.stringify([value.contentId, value.metadata?.librarySourceId, value.metadata?.documentId]);
  const key = identity(options);
  const revision = useSyncExternalStore(
    mobileContentPlugins.subscribe,
    mobileContentPlugins.getRevision,
    mobileContentPlugins.getRevision
  );
  const [loaded, setLoaded] = useState<{
    key: string;
    tree: NodeTree;
    paths: Map<string, string>;
    importResource: (path: string) => Promise<string>;
    resolveResource: (reference: string) => Promise<string>;
    metadata: tauri.CachedContentSession;
    views: Record<string, Record<string, unknown>>;
    persist: (update?: Uint8Array) => Promise<void>;
    preserveDraft: NonNullable<
      import("@tau/editor-collab").ContentCollaborationBinding["preserveInputDraft"]
    >;
    flush: () => Promise<void>;
    history: HistoryApi;
    checkpoint: LocalContentCheckpoint;
    map: (
      nodes: ContentNode[],
      transform: (url: string) => string,
      contracts?: ContentContractDictionary
    ) => ContentNode[];
  }>();
  const [storageError, setStorageError] = useState<string>();
  const [prepared, setPrepared] = useState<{
    key: string;
    tree: NodeTree;
    document: LocalContentDocument;
    revision: number;
  }>();
  usePageResourceEffect(() => {
    const current = latest.current;
    if (replacement.active) {
      setLoaded(undefined);
      setPrepared(undefined);
      return;
    }
    if (!current.contentId || !current.metadata?.contracts) {
      setLoaded(undefined);
      return;
    }
    let cancelled = false,
      tree: NodeTree | undefined;
    let dispose = () => {};
    let releaseResourceSource = () => {};
    let flush = async () => {};
    let retirementKey = "";
    let checkpoint: LocalContentCheckpoint | undefined;
    let ready = false;
    setStorageError(undefined);
    const paths = new Map<string, string>();
    const contracts = current.metadata.contracts;
    const map = (
      nodes: ContentNode[],
      transform: (url: string) => string,
      dictionary = (tree?.contracts.toJSON() as ContentContractDictionary) ?? contracts
    ): ContentNode[] =>
      nodes.map(node => {
        if (!Array.isArray(node.children)) return node;
        const contract = dictionary[String(node.tauContract)];
        return {
          ...mapNodeResources(node, contract?.resources, transform),
          children: map(node.children, transform, dictionary),
        };
      });
    void (async () => {
      assertActive();
      if (
        !current.metadata?.documentId ||
        !current.metadata.librarySourceId ||
        !current.metadata.revision
      )
        throw new Error("正文来源身份尚未建立");
      const context = await captureContentWriteContext(databaseName);
      const check = () => {
        assertActive();
        if (cancelled) throw new Error("CONTENT_SESSION_CHANGED: 正文视图已变化");
      };
      check();
      const cacheId = localContentCacheId(current.metadata, context);
      retirementKey = JSON.stringify([databaseName, replacement.version, cacheId]);
      await flushRetiredLocalContent(retirementKey);
      check();
      const load = async () => {
        check();
        const detail = await (latest.current.storage?.load ?? tauri.getContentDetail)(
          current.contentId!
        );
        check();
        return detail;
      };
      const { doc, metadata, cached, base, source } = await loadLocalContent({
        source: current.metadata,
        context,
        cacheId,
        check,
        load,
        project: projectLocalContent,
      });
      for (const [reference, path] of Object.entries(metadata.resourcePaths ?? {}))
        paths.set(reference, path);
      let tail = Promise.resolve();
      const pendingUpdates: Uint8Array[] = [];
      const historicalOrigin = {};

      // 本次打开内最新一条编辑记录；重新打开正文时清空，即自动封口
      let historyHead:
        | {
            operationId: string;
            startTime: number;
            time: number;
            state: Uint8Array;
          }
        | undefined;
      const inputDrafts = new Map(
        (cached?.inputDrafts ?? []).map(draft => [
          JSON.stringify([draft.viewId, draft.nodeId, draft.field]),
          draft,
        ])
      );
      try {
        metadata.resourcePaths = Object.fromEntries(paths);
        assertActive();
        check();
        const persist = (update: Uint8Array = new Uint8Array()) => {
          if (update.byteLength) pendingUpdates.push(Uint8Array.from(update));
          tail = tail
            .catch(() => undefined)
            .then(async () => {
              assertStorageActive();
              const updates = pendingUpdates.slice();
              const observed = updates.length ? Y.snapshot(doc) : undefined;
              const drafts = [...inputDrafts.values()];
              const confirmedDrafts = matchingInputDrafts(doc, drafts);
              const merged = updates.length ? Y.mergeUpdates(updates) : new Uint8Array();
              const state = bytesToBase64(merged);
              const now = Date.now();
              let mergeHead =
                updates.length &&
                historyHead &&
                canMergeHistoryEntry(
                  {
                    kind: "edit",
                    actorId: "local",
                    time: historyHead.time,
                    startTime: historyHead.startTime,
                  },
                  { kind: "edit", actorId: "local", time: now }
                )
                  ? historyHead
                  : undefined;
              let mergedState = mergeHead && Y.mergeUpdates([mergeHead.state, merged]);
              const operationId = crypto.randomUUID();
              await validateNodeDocument(
                doc,
                {
                  documentId: String(doc.getMap("meta").get("documentId")),
                  baselineId: metadata.baselineId,
                  epoch: metadata.epoch,
                },
                undefined,
                { allowLocalResources: true }
              );
              for (const draft of drafts) {
                assertStorageActive();
                await tauri.collabInputDraft({
                  ...draft,
                  documentId: cacheId,
                  baselineId: metadata.baselineId,
                  epoch: metadata.epoch,
                });
              }
              assertStorageActive();
              metadata.resourcePaths = Object.fromEntries(paths);
              const write = (checkpoint?: string) =>
                tauri.collabWriteCache({
                  documentId: cacheId,
                  ...nodeRetentions(doc),
                  metadata,
                  state,
                  confirmedDrafts,
                  history: updates.length
                    ? {
                        operationId,
                        checkpoint,
                        mergeInto: mergeHead?.operationId,
                        strictGroup: true,
                        mergedState: mergedState && bytesToBase64(mergedState),
                      }
                    : undefined,
                });
              let checkpoint: string | undefined;
              for (;;) {
                try {
                  await write(checkpoint);
                  break;
                } catch (error) {
                  if (mergeHead && String(error).includes("HISTORY_GROUP_CHANGED")) {
                    mergeHead = undefined;
                    mergedState = undefined;
                    checkpoint = undefined;
                  } else if (
                    observed &&
                    !checkpoint &&
                    String(error).includes("HISTORY_CHECKPOINT_REQUIRED")
                  ) {
                    const frozen = Y.createDocFromSnapshot(doc, observed);
                    try {
                      checkpoint = bytesToBase64(Y.encodeStateAsUpdate(frozen));
                    } finally {
                      frozen.destroy();
                    }
                  } else throw error;
                }
              }
              assertStorageActive();
              pendingUpdates.splice(0, updates.length);
              if (updates.length) {
                historyHead = checkpoint
                  ? undefined
                  : {
                      operationId,
                      startTime: mergeHead?.startTime ?? now,
                      time: now,
                      state: mergedState ?? merged,
                    };
              }
              for (const draft of confirmedDrafts) {
                const key = JSON.stringify([draft.viewId, draft.nodeId, draft.field]);
                if (inputDrafts.get(key)?.sequence === draft.sequence) inputDrafts.delete(key);
              }
              if (!cancelled) setStorageError(undefined);
            });
          void tail.catch(failure => {
            if (!cancelled) {
              const message =
                failure instanceof Error ? failure.message : "本机保存失败，当前输入仍在内存中";
              setStorageError(message);
              toast.error(message);
            }
          });
          return tail;
        };
        const update = (bytes: Uint8Array, origin: unknown) => {
          if (origin === historicalOrigin) {
            metadata.pending = true;
            if (ready) latest.current.onStateChange?.();
            return;
          }
          metadata.pending = true;
          void persist(bytes).catch(() => {});
          if (ready) latest.current.onStateChange?.();
        };
        doc.on("update", update);
        dispose = () => doc.off("update", update);
        assertActive();
        const views = await tauri.collabNodeViews(cacheId);
        assertActive();
        if (cancelled) {
          dispose();
          doc.destroy();
          return;
        }
        tree = new NodeTree(doc);
        const viewId = crypto.randomUUID();
        let sequence = 0;
        const preserveDraft: NonNullable<
          import("@tau/editor-collab").ContentCollaborationBinding["preserveInputDraft"]
        > = (nodeId, field, draft) => {
          assertActive();
          if (!canWrite()) throw new Error("当前正文不可编辑");
          const payload = {
            documentId: cacheId,
            baselineId: metadata.baselineId,
            epoch: metadata.epoch,
            viewId,
            nodeId,
            field,
            ...draft,
            sequence: ++sequence,
          };
          inputDrafts.set(JSON.stringify([viewId, nodeId, field]), payload);
          void persist().catch(() => {});
        };
        releaseResourceSource = registerContentResourceSource(cacheId, {
          doc,
          localize: async references =>
            Object.fromEntries(
              references.map(reference => {
                const path = paths.get(reference) ?? reference;
                if (isCollaborationResource(path)) throw new Error("来源附件缺少本地映射");
                return [reference, path];
              })
            ),
        });
        flush = () => tail.catch(() => persist());
        const history = localHistoryApi(
          cacheId,
          doc,
          () => {
            if (!canWrite()) throw new Error("当前正文不可编辑");
          },
          flush,
          async (bytes, action) => {
            tail = tail
              .catch(() => undefined)
              .then(async () => {
                check();
                await commitLocalHistoryUpdate(doc, bytes, {
                  check,
                  origin: historicalOrigin,
                  write: async (state, checkpoint, candidate) =>
                    tauri.collabWriteCache({
                      documentId: cacheId,
                      ...nodeRetentions(candidate),
                      metadata: {
                        ...metadata,
                        title: candidate.getText("title").toString(),
                        pending: true,
                      },
                      state,
                      history: {
                        operationId: action.operationId,
                        kind: action.kind,
                        targetVersion: action.targetVersion,
                        targetOperationId: action.targetOperationId,
                        resourceProofs: action.resourceProofs,
                        strictGroup: true,
                        checkpoint,
                      },
                    }),
                });
                historyHead = undefined;
              });
            await tail;
          },
          entry => {
            if (historyHead?.operationId === entry.operationId) historyHead = undefined;
          },
          check
        );
        checkpoint = new LocalContentCheckpoint(doc, source, base, context, {
          assertActive: check,
          load,
          read: detail => tauri.readContentState(detail, context),
          flush,
          paths,
          initialMetadata: metadata,
          hasDrafts: () => inputDrafts.size > 0,
          observed: async (_detail, revision, pending) => {
            assertStorageActive();
            if (!metadata.source) throw new Error("正文日志来源缺失");
            metadata.source.projectionRevision = revision;
            metadata.pending = pending;
            metadata.title = doc.getText("title").toString();
            await persist();
          },
        });
        if (canWrite()) {
          const initialized = await checkpoint.save(
            latest.current.storage?.save ?? tauri.updateContent
          );
          check();
          latest.current.onInitialized?.(initialized);
        } else await checkpoint.receive(source);
        check();
        ready = true;
        setLoaded({
          key,
          tree,
          paths,
          importResource: async reference => {
            check();
            const sourceId = metadata.source?.librarySourceId;
            if (!sourceId) throw new Error("CONTENT_SOURCE_CONFLICT: 附件来源身份缺失");
            const prepared = await tauri.prepareLibraryResource(context, sourceId, reference);
            check();
            return prepared;
          },
          resolveResource: async reference => {
            check();
            const sourceId = metadata.source?.librarySourceId;
            if (!sourceId) throw new Error("CONTENT_SOURCE_CONFLICT: 附件来源身份缺失");
            const path = await tauri.resolveLibraryResource(reference, { context, sourceId });
            check();
            return path;
          },
          map,
          metadata,
          views,
          persist,
          preserveDraft,
          flush,
          history,
          checkpoint,
        });
        const restored = map(
          readNodeDocument(doc).content,
          reference => paths.get(reference) ?? reference
        );
        if (JSON.stringify(restored) !== JSON.stringify(current.content))
          current.onChange(
            restored as Descendant[],
            tree.contracts.toJSON() as ContentContractDictionary
          );
      } catch (failure) {
        checkpoint?.dispose();
        releaseResourceSource();
        dispose();
        tree?.dispose();
        doc.destroy();
        tree = undefined;
        throw failure;
      }
    })().catch(failure => {
      if (!cancelled) {
        const message =
          failure instanceof Error ? failure.message : "正文契约无法读取，已保留原数据";
        setStorageError(message);
        toast.error(message);
      }
    });
    return () => {
      cancelled = true;
      const session = tree;
      if (!session) return;
      retireLocalContent(retirementKey, async () => {
        await checkpoint?.settle();
        await flush();
        checkpoint?.dispose();
        releaseResourceSource();
        dispose();
        session.dispose();
        session.doc.destroy();
      });
    };
  }, [key, databaseName, replacement.version, replacement.active]);

  usePageResourceEffect(() => {
    if (!loaded || loaded.key !== key) return;
    let cancelled = false;
    const kit = options.kit ?? getMobileContentKit();
    void mobileContentPlugins
      .prepareEditorContracts(kit.extensions)
      .then(async catalog => {
        if (cancelled) return;
        assertActive();
        if (canWrite())
          await loaded.tree.installContracts(
            catalog.additionalContracts(loaded.tree.contracts.toJSON()),
            null
          );
        if (cancelled) return;
        assertActive();
        const source = createNodeTreeDocument(loaded.tree, {
          clipboardDocumentId: loaded.metadata.id,
          flushFragmentWrites: loaded.flush,
          prepareFragment: async (sourceId, content, contracts) => {
            assertActive();
            const result = await localizeFragmentResources(sourceId, content, contracts);
            assertActive();
            if (cancelled || loaded.key !== identity(latest.current) || !canWrite())
              throw new Error("粘贴目标已变化");
            const { prepareLibraryContentResources } =
              await import("../services/library-content-resources");
            return (
              await prepareLibraryContentResources(result, contracts, {
                prepare: reference => loaded.importResource(reference),
                check: () => {
                  assertActive();
                  if (cancelled || !canWrite()) throw new Error("粘贴目标已变化");
                },
              })
            ).content;
          },
          lineage: contentLineage(options.contentId),
          versions: catalog,
          cursors: false,
          normalizeOnConnect: false,
          readonly: !!storageError || !canWrite(),
          canWrite,
          preserveInputDraft: loaded.preserveDraft,
          onChange: value => {
            if (identity(latest.current) !== key || !canWrite()) return;
            const content = loaded.map(
              value as ContentNode[],
              reference => loaded.paths.get(reference) ?? reference
            ) as Descendant[];
            const contracts = loaded.tree.contracts.toJSON() as ContentContractDictionary;
            if (identity(latest.current) === key) latest.current.onChange(content, contracts);
          },
        });
        const resources = kit.registry.get(IResourceService);
        const document: LocalContentDocument = {
          ...source,
          flush: loaded.flush,
          editHistory: loaded.history,
          checkpoint: loaded.checkpoint,
          prepareResource: path => {
            assertActive();
            if (cancelled || !canWrite()) throw new Error("当前正文不可编辑");
            return loaded.importResource(path);
          },
          services: register => {
            source.services?.(register);
            register(IEditorNodeViews, {
              read: nodeId => loaded.views[nodeId] ?? {},
              write: async (nodeId, patch) => {
                assertActive();
                if (!canWrite()) throw new Error("当前正文不可编辑");
                const owner = loaded.tree.contract(nodeId)?.owner;
                if (!owner || loaded.tree.isDeleted(nodeId)) throw new Error("节点已失效");
                const value = await tauri.collabUpdateNodeView(
                  loaded.metadata.id,
                  nodeId,
                  owner,
                  patch
                );
                assertActive();
                if (!canWrite()) throw new Error("当前正文不可编辑");
                loaded.views[nodeId] = value;
                return value;
              },
            });
            register(IResourceService, {
              ...resources,
              remoteResourceToLocal: async reference => {
                if (reference.startsWith("tau-resource:")) return loaded.resolveResource(reference);
                const path = loaded.paths.get(reference) ?? reference;
                if (isCollaborationResource(path)) throw new Error("来源附件缺少本地映射");
                return /^https?:\/\//i.test(path) && resources.remoteResourceToLocal
                  ? resources.remoteResourceToLocal(path)
                  : path;
              },
              upload: async file => {
                assertActive();
                if (!canWrite()) throw new Error("当前正文不可编辑");
                const path = await resources.upload(file);
                assertActive();
                if (!canWrite()) throw new Error("当前正文不可编辑");
                return loaded.importResource(path);
              },
            });
          },
        };
        setPrepared({ key, tree: loaded.tree, document, revision });
      })
      .catch(failure => {
        if (!cancelled)
          toast.error(failure instanceof Error ? failure.message : "节点声明无法装配");
      });
    return () => {
      cancelled = true;
    };
  }, [loaded, key, revision, options.contentId, options.kit, storageError, writable]);
  useEffect(() => {
    if (!loaded || loaded.key !== key || !options.metadata?.revision) return;
    let cancelled = false;
    void loaded.checkpoint.receive(options.metadata).catch(error => {
      if (!cancelled) {
        const message = error instanceof Error ? error.message : "正文状态无法接收，原输入已保留";
        setStorageError(message);
        toast.error(message);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    loaded,
    key,
    options.metadata?.revision,
    options.metadata?.stateHash,
    options.metadata?.stateIntent,
    options.metadata?.documentTitle,
  ]);
  useEffect(() => {
    if (prepared?.key === key && loaded?.checkpoint.dirty) latest.current.onStateChange?.();
  }, [prepared, loaded, key]);
  const preview = useMemo(
    () =>
      options.contentId
        ? {
            ...createValueDocument(
              options.metadata?.contracts
                ? options.content
                : [
                    {
                      type: "paragraph",
                      children: [
                        {
                          type: "formatted",
                          text: "此文档格式不受支持，无法编辑。",
                        },
                      ],
                    },
                  ],
              undefined,
              {
                lineage: contentLineage(options.contentId),
                readonly: true,
              }
            ),
            flush: async () => {},
            prepareResource: async (): Promise<string> => {
              throw new Error("当前正文尚未就绪");
            },
          }
        : undefined,
    [key]
  );
  return prepared?.key === key && prepared.tree === loaded?.tree && prepared.revision === revision
    ? prepared.document
    : preview;
}
