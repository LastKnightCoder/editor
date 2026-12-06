import { startTransition, useEffect, useInsertionEffect, useRef, useState } from "react";
import { useCreation } from "ahooks";
import { flushSync } from "react-dom";
import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import {
  isCollaborationResource,
  readNodeDocument,
  NodeTree,
  NODE_DOCUMENT_VERSION,
  validateNodeDocument,
  type SharedContent,
  type ContentInputDraft,
} from "@tau/collaboration";
import type { ContentCollaborationBinding } from "@tau/editor-collab";
import { useHooksFeedbackI18n } from "@/hooks/i18n";
import { on, off } from "@/electron";
import { collaborationCommands, localContentCommands } from "@/commands/contracts/collaboration";
import { uploadResource } from "@/hooks/useUploadResource";
import { measurePerfPhase } from "@/utils/perf-trace";

const IPC_ORIGIN = Symbol("main-process");

export default function useCollaborationDocument(
  documentId?: string,
  mode?: "local" | "shared",
  contentId?: number
) {
  const { t } = useHooksFeedbackI18n();
  const [binding, setBinding] = useState<ContentCollaborationBinding>();
  const [article, setArticle] = useState<SharedContent>();
  const [error, setError] = useState<string>();
  const [frozen, setFrozen] = useState(false);
  const [generation, setGeneration] = useState(0);
  const currentView = useRef<string | undefined>(undefined);
  const lifetime = useCreation(
    () => ({ dispose: undefined as (() => void) | undefined }),
    [documentId, mode, generation, contentId]
  );
  // Activity 恢复会先重连缓存的编辑器，正文视图只能在真正卸载或换源时释放。
  useInsertionEffect(() => () => lifetime.dispose?.(), [lifetime]);
  useEffect(() => {
    if (lifetime.dispose) return;
    setBinding(undefined);
    setArticle(undefined);
    setError(undefined);
    setFrozen(false);
    if (!documentId) return;
    const id = documentId;
    const local = mode === "local";
    const commands = local ? localContentCommands : collaborationCommands;
    const viewId = crypto.randomUUID();
    currentView.current = viewId;
    const doc = new Y.Doc({ guid: id });
    const awareness = new Awareness(doc);
    const updates: Uint8Array[] = [];
    const states: Uint8Array[] = [];
    let ready = false;
    let disposed = false;
    let removed = false;
    let pending: Uint8Array[] = [];
    let sending: Promise<void> | undefined;
    let activeBinding: ContentCollaborationBinding | undefined;
    let projection: NodeTree | undefined;
    let publishTimer: ReturnType<typeof setTimeout> | undefined;
    // 输入草稿独立排队并在失败时重试，确保最终送达主进程。
    const pendingDrafts = new Map<string, ContentInputDraft>();
    let draftSequence = 0;
    let documentDraftSequence = 0;
    const preserveDocument = () =>
      commands.documentDraft.call(viewId, {
        state: Y.encodeStateAsUpdate(doc),
        sequence: ++documentDraftSequence,
      });
    let sendingDrafts: Promise<void> | undefined;
    const sendDrafts = (): Promise<void> => {
      if (sendingDrafts) return sendingDrafts;
      sendingDrafts = (async () => {
        while (pendingDrafts.size) {
          for (const [key, draft] of [...pendingDrafts]) {
            await commands.inputDraft.call(viewId, draft);
            if (pendingDrafts.get(key) === draft) pendingDrafts.delete(key);
          }
        }
      })()
        .catch(failure => {
          if (!disposed)
            setError(failure instanceof Error ? failure.message : t("collab.draftNotSaved"));
          throw failure;
        })
        .finally(() => {
          sendingDrafts = undefined;
        });
      return sendingDrafts;
    };
    const publish = () => {
      if (!disposed) {
        const value = measurePerfPhase(
          "editor.snapshot",
          () => readNodeDocument(doc, projection),
          undefined,
          { contentId }
        );
        setArticle(value);
      }
    };
    const schedulePublish = () => {
      if (publishTimer !== undefined || disposed) return;
      // 主进程同步不等待快照；合并外部预览更新，避免每次按键都重建整篇正文。
      publishTimer = setTimeout(() => {
        publishTimer = undefined;
        startTransition(publish);
      }, 100);
    };
    const sendUpdates = (): Promise<void> => {
      if (sending) return sending;
      sending = (async () => {
        while (pending.length) {
          const batch = pending;
          pending = [];
          try {
            await commands.update.call(id, Y.mergeUpdates(batch), viewId);
            if (!disposed) setError(undefined);
          } catch (failure) {
            pending.unshift(...batch);
            await preserveDocument();
            if (!disposed)
              setError(failure instanceof Error ? failure.message : t("collab.localSaveFailed"));
            throw failure;
          }
        }
      })().finally(() => {
        sending = undefined;
      });
      return sending;
    };
    const onFreeze = (
      _event: unknown,
      payload: { documentId: string; frozen: boolean; requestId?: string }
    ) => {
      if (payload.documentId !== id) return;
      if (payload.frozen) {
        try {
          activeBinding?.flushLocal?.();
        } catch (failure) {
          if (!disposed)
            setError(failure instanceof Error ? failure.message : t("collab.localSaveFailed"));
          return;
        }
        if (!disposed) flushSync(() => setFrozen(true));
        // 只有编辑确认进入主进程会话才回执；失败时副本已另存，不回执让冻结方超时并恢复编辑。
        void Promise.all([sendUpdates(), sendDrafts()])
          .then(() => commands.freezeAck.call(viewId, payload.requestId))
          .catch(error => {
            // 冻结方只会看到超时，这里留下是哪篇正文、哪次请求没有确认
            console.warn(
              "[collab-doc] 冻结确认失败，冻结方将超时并恢复编辑",
              { documentId: id, requestId: payload.requestId },
              error
            );
          });
      } else if (!disposed) flushSync(() => setFrozen(false));
    };
    const onFlush = (event: unknown, payload: { documentId: string }) =>
      onFreeze(event, { ...payload, frozen: true });
    const onSessionError = (_event: unknown, payload: { documentId: string; error?: string }) => {
      if (payload.documentId === id && !disposed) setError(payload.error);
    };
    const onRemoved = (_event: unknown, payload: { documentId: string; replaced?: boolean }) => {
      if (payload.documentId !== id) return;
      removed = true;
      // off 经 contextBridge 可能注销失败，documentId 切换后旧监听器仍会收到
      // removed 事件，若不守卫会清掉新订阅刚设置的 binding。
      if (disposed) return;
      disposed = true;
      setBinding(undefined);
      setArticle(undefined);
      setError(undefined);
      if (payload.replaced) setGeneration(value => value + 1);
    };
    const onUpdate = (_event: unknown, payload: { documentId: string; update: Uint8Array }) => {
      if (payload.documentId !== id) return;
      if (!ready) updates.push(payload.update);
      else Y.applyUpdate(doc, new Uint8Array(payload.update), IPC_ORIGIN);
    };
    const onAwareness = (_event: unknown, payload: { documentId: string; update: Uint8Array }) => {
      if (payload.documentId !== id) return;
      if (!ready) states.push(payload.update);
      else applyAwarenessUpdate(awareness, new Uint8Array(payload.update), IPC_ORIGIN);
    };
    on("collaboration:update", onUpdate);
    on("collaboration:awareness", onAwareness);
    on("collaboration:freeze", onFreeze);
    on("collaboration:flush", onFlush);
    on("collaboration:session-error", onSessionError);
    on("collaboration:removed", onRemoved);
    void commands.subscribe
      .call(id, viewId)
      .then(async snapshot => {
        if (disposed) {
          void commands.unsubscribe.call(viewId).catch(() => {});
          return;
        }
        Y.applyUpdate(doc, new Uint8Array(snapshot.state), IPC_ORIGIN);
        for (const update of updates) Y.applyUpdate(doc, new Uint8Array(update), IPC_ORIGIN);
        updates.length = 0;
        await validateNodeDocument(doc, snapshot.documentIdentity, undefined, {
          allowLocalResources: snapshot.session.mode === "local",
        });
        if (disposed) return;
        for (const update of updates) Y.applyUpdate(doc, new Uint8Array(update), IPC_ORIGIN);
        updates.length = 0;
        if (snapshot.awareness)
          applyAwarenessUpdate(awareness, new Uint8Array(snapshot.awareness), IPC_ORIGIN);
        for (const state of states)
          applyAwarenessUpdate(awareness, new Uint8Array(state), IPC_ORIGIN);
        ready = true;
        // 跟随文档释放，复用未改动节点的投影缓存。
        projection = new NodeTree(doc);
        doc.on("update", (update: Uint8Array, origin: unknown) => {
          schedulePublish();
          if (origin !== IPC_ORIGIN) {
            pending.push(update);
            void sendUpdates().catch(() => {});
          }
        });
        awareness.on(
          "update",
          (
            { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
            origin: unknown
          ) => {
            if (origin !== IPC_ORIGIN)
              void commands.awareness
                .call(
                  id,
                  viewId,
                  encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed]),
                  doc.clientID
                )
                .catch(() => {});
          }
        );
        awareness.setLocalStateField("activity", "viewing");
        awareness.setLocalStateField("user", {
          ...snapshot.user,
          viewId,
        });
        setFrozen(Boolean(snapshot.session.frozen));
        const checkResourceView = () => {
          if (disposed || currentView.current !== viewId) throw new Error("资源上传视图已失效");
        };
        const prepareResource = async (reference: string) => {
          checkResourceView();
          const prepared = await commands.prepareResource.call(viewId, reference);
          checkResourceView();
          return prepared;
        };
        activeBinding = {
          prepareFragment: (sourceId, content, contracts) =>
            commands.prepareFragment.call(viewId, sourceId, content, contracts),
          flushFragmentWrites: sendUpdates,
          nodeViews: {
            read: nodeId => snapshot.nodeViews?.[nodeId],
            write: async (nodeId, patch) => {
              await sendUpdates();
              return commands.updateNodeView.call(viewId, nodeId, patch);
            },
          },
          mode: snapshot.session.mode || "shared",
          role: snapshot.session.role,
          viewId,
          doc,
          awareness,
          origin: {},
          preserveInputDraft: (nodeId, field, draft) => {
            pendingDrafts.set(JSON.stringify([nodeId, field]), {
              ...draft,
              nodeId,
              field,
              sequence: ++draftSequence,
            });
            void sendDrafts().catch(() => {});
          },
          uploadResource: async file => {
            checkResourceView();
            return prepareResource(await uploadResource(file));
          },
          prepareResource,
          resolveResource: async url =>
            isCollaborationResource(url) ? commands.resolveResource.call(id, url) : url,
        };
        setBinding(activeBinding);
        publish();
      })
      .catch(failure => {
        if (!disposed)
          setError(failure instanceof Error ? failure.message : t("collab.articleLoadFailed"));
      });
    const retry = setInterval(() => {
      if (pending.length) void sendUpdates().catch(() => {});
      if (pendingDrafts.size) void sendDrafts().catch(() => {});
    }, 1000);
    lifetime.dispose = () => {
      if (currentView.current === viewId) currentView.current = undefined;
      try {
        activeBinding?.flushLocal?.();
      } catch {
        // 后续重试仍会发送已经进入 Y 文档的更新。
      }
      disposed = true;
      if (publishTimer !== undefined) clearTimeout(publishTimer);
      clearInterval(retry);
      off("collaboration:update", onUpdate);
      off("collaboration:awareness", onAwareness);
      off("collaboration:session-error", onSessionError);
      off("collaboration:removed", onRemoved);
      awareness.setLocalState(null);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        off("collaboration:freeze", onFreeze);
        off("collaboration:flush", onFlush);
        awareness.destroy();
        doc.destroy();
      };
      // 编辑确认进入主进程会话后才注销；未送达时保留视图并重试，冻结方会等待而不是放行。
      let attempts = 0;
      const finish = () => {
        attempts += 1;
        void Promise.all([
          !removed && pending.length ? sendUpdates() : Promise.resolve(),
          sendDrafts(),
        ])
          .then(() => commands.unsubscribe.call(viewId))
          .then(release)
          .catch(() => {
            setTimeout(finish, Math.min(30_000, attempts * 1000));
          });
      };
      finish();
    };
  }, [documentId, mode, generation, contentId, lifetime]);
  return {
    binding:
      binding && binding.doc.guid === documentId && binding.viewId === currentView.current
        ? binding
        : undefined,
    article,
    error,
    retry: () => setGeneration(current => current + 1),
    frozen:
      frozen ||
      Boolean(binding && binding.doc.getMap("meta").get("version") !== NODE_DOCUMENT_VERSION),
  };
}
