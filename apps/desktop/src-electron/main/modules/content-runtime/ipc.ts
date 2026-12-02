import databaseModule from "../database";
import { captureLibraryHistory, LibraryHistory } from "./library-history";
import { readDocumentHistoryPreview, readDocumentIdentity } from "@tau/collaboration";
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import { localContentCommands } from "@/commands/contracts/collaboration";
import * as Y from "yjs";
import { applyAwarenessUpdate } from "y-protocols/awareness";
import {
  memberColor,
  NODE_DOCUMENT_VERSION,
  NodeTree,
  createNodeDocument,
  collectNodeDocumentResources,
  isSafeResource,
  ASSET_PREFIX,
  LOCAL_ASSET_PREFIX,
  buildDocumentHistoryUpdate,
  validateDocumentHistoryAction,
  type DocumentHistoryEntry,
  type DocumentHistoryPreview,
  type ContentNode,
  type ContentInputDraft,
} from "@tau/collaboration";
import type { CollaborationIpcContext, RuntimeSession } from "../collaboration/types";
import { validateContentContractsSync } from "@tau/db-schema/content-contracts-node";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { saveSourceInput } from "./recovery";
import { contentRevision } from "../collaboration/content-sessions";
import { localContentHistoryId } from "../collaboration/session-identity";
import { prepareReplicaResourceReference } from "./resource-preparation";
import { RESOURCE_REFERENCE_PREFIX } from "@tau/db-schema/replication";
import { HistoryResourceSets } from "./history-resources";
import { mapContractDocumentResources } from "@tau/collaboration";
import type { LibraryIpcRegistration } from "../../services/library-storage/ipc-router";

type Commands = Omit<typeof localContentCommands, "openContent">;
export type ContentIpcContext = Pick<
  CollaborationIpcContext,
  | "nodeUpdates"
  | "store"
  | "contentState"
  | "assets"
  | "views"
  | "findSession"
  | "requireSession"
  | "databaseForEvent"
  | "changed"
  | "removeView"
  | "acknowledgeFreeze"
  | "presenceSnapshot"
> & {
  user(): { id: string; nickname: string };
  client?: CollaborationIpcContext["client"];
  openRoom?: CollaborationIpcContext["openRoom"];
  checkLocalSubscribe?(event: IpcMainInvokeEvent, windowId: number, session?: RuntimeSession): void;
  flushResources?(): Promise<void>;
};
type CommandHandler<Key extends keyof Commands> = (
  event: IpcMainInvokeEvent,
  ...args: Parameters<Commands[Key]["call"]>
) => Awaited<ReturnType<Commands[Key]["call"]>> | ReturnType<Commands[Key]["call"]>;

type OpenContentHandler = (
  event: IpcMainInvokeEvent,
  ...args: Parameters<typeof localContentCommands.openContent.call>
) => ReturnType<typeof localContentCommands.openContent.call>;

export function registerContentIpc(
  context: ContentIpcContext,
  commands: Commands,
  register: typeof ipcMain.handle = (channel, handler) => ipcMain.handle(channel, handler)
) {
  const { nodeUpdates } = context;
  const handle = <Key extends keyof Commands>(key: Key, fn: NoInfer<CommandHandler<Key>>) =>
    register(commands[key].channel, fn);
  const historySession = (event: IpcMainInvokeEvent, id: string) => {
    const session = context.requireSession(id);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || session.info.status !== "active") throw new Error("正文会话已失效");
    context.checkLocalSubscribe?.(event, window.id, session);
    return session;
  };
  const sharedHistory = (session: RuntimeSession) => {
    if (!context.client) throw new Error("共享服务尚未就绪");
    return {
      client: context.client,
      url: session.info.serverUrl,
      path: `/v1/documents/${encodeURIComponent(session.info.id)}/history`,
    };
  };
  const localHistoryId = (session: RuntimeSession) => {
    const id = localContentHistoryId(session.info.source);
    if (!id) throw new Error("正文历史来源失效");
    return id;
  };
  const libraryHistorySource = (session: RuntimeSession) => {
    const source = session.info.source;
    const db = source && databaseModule.getDatabase(source.databaseName);
    const id = source?.contentDocumentId;
    if (
      !db ||
      !id ||
      !db
        .prepare(
          "SELECT 1 FROM library_identity l JOIN content_documents d ON d.document_id=? WHERE l.id=1 AND l.source_id=? AND d.content_id=?"
        )
        .get(id, source.librarySourceId, source.contentId)
    )
      throw new Error("正文历史来源已变化");
    return { db, id };
  };
  const libraryHistory = (session: RuntimeSession, preview?: number) => {
    const { db, id } = libraryHistorySource(session);
    captureLibraryHistory(db, context.store, id, false, preview);
    return { archive: new LibraryHistory(db), id, db };
  };
  handle("historyList", (event, id, before) => {
    const session = historySession(event, id);
    if (session.info.mode === "local") {
      const { archive, id: documentId } = libraryHistory(session);
      return archive.list(documentId, before);
    }
    const { client, url, path } = sharedHistory(session);
    return client.request<DocumentHistoryEntry[]>(
      url,
      before === undefined ? path : `${path}?before=${before}`
    );
  });
  handle("historyPreview", async (event, id, sequence, compare) => {
    const session = historySession(event, id);
    if (session.info.mode !== "local") {
      const { client, url, path } = sharedHistory(session);
      const preview = await client.request<DocumentHistoryPreview>(
        url,
        `${path}/${sequence}${compare ? "?compare=current" : ""}`
      );
      preview.value = await (session.assets ?? context.assets).localizeDocument(
        url,
        id,
        preview.value,
        preview.contracts
      );
      if (historySession(event, id) !== session) throw new Error("正文会话已变化");
      return preview;
    }
    const { archive, id: documentId } = libraryHistory(session, sequence);
    const preview = readDocumentHistoryPreview(
      archive,
      documentId,
      sequence,
      contentRevision(session),
      "local",
      true,
      compare ? session.doc : undefined,
      session.doc
    );
    if (
      databaseModule.replicaIncludes(
        session.info.source?.databaseName ?? "",
        "content_history_resources"
      )
    ) {
      const source = session.info.source,
        db = source && databaseModule.getDatabase(source.databaseName);
      if (!source || !db) throw new Error("历史资料库来源已变化");
      const sets = new HistoryResourceSets(db),
        version = JSON.stringify([documentId, archive.versionKey(documentId, sequence)]),
        resources = sets.prepareVersion(version);
      let previousUnavailable = false;
      if (preview.canUndo) {
        const previous = archive.previousVersion(documentId, sequence);
        libraryHistory(session, previous.sequence);
        previousUnavailable =
          sets.prepareVersion(JSON.stringify([documentId, previous.versionKey])).unresolved.length >
          0;
      }
      let pending = 0;
      const check = () => {
        if (
          historySession(event, id) !== session ||
          databaseModule.getDatabase(source.databaseName) !== db
        )
          throw new Error("历史资料库来源已变化");
      };
      preview.value = await mapContractDocumentResources(
        preview.value,
        preview.contracts,
        async (reference, field) => {
          check();
          if (reference.startsWith(RESOURCE_REFERENCE_PREFIX)) {
            const local = await databaseModule.resolveReplicaResource(
              source.databaseName,
              reference,
              check
            );
            if (!local) {
              pending++;
              return "";
            }
            return local;
          }
          if (!reference.startsWith("tau-collab") && isSafeResource(reference, field))
            return reference;
          return "";
        }
      );
      preview.unavailableResourceCount = resources.unresolved.length;
      preview.pendingResourceCount = pending;
      if (resources.unresolved.length) {
        preview.canRestore = false;
        preview.canUndo = false;
      }
      if (previousUnavailable) preview.canUndo = false;
    } else
      preview.value = await context.assets.localizeDocument(
        session.info.serverUrl,
        id,
        preview.value,
        preview.contracts
      );
    if (historySession(event, id) !== session) throw new Error("正文会话已变化");
    return preview;
  });
  handle("historyApply", async (event, id, action) => {
    validateDocumentHistoryAction(action);
    const session = historySession(event, id);
    if (session.info.frozen || session.info.leaving) throw new Error("正文正在切换");
    if (session.info.mode !== "local") {
      const { client, url, path } = sharedHistory(session);
      if (session.info.pending || session.provider?.hasUnsyncedChanges)
        throw new Error("请等待当前编辑同步后重试");
      await client.request(url, `${path}/apply`, "POST", action);
      return;
    }
    const scope = libraryHistorySource(session);
    const localId = localHistoryId(session);
    const saved = context.store.history.operation(localId, action.operationId);
    if (saved) {
      const version = scope.db
        .prepare(
          "SELECT version_key FROM content_history_versions WHERE document_id=? AND sequence=?"
        )
        .pluck()
        .get(scope.id, action.sequence);
      if (
        saved.kind !== action.kind ||
        saved.targetVersion !== version ||
        (action.versionKey !== undefined && action.versionKey !== version)
      )
        throw new Error("同一历史操作不能更改");
      return;
    }
    const { archive, id: historyId, db } = libraryHistory(session);
    const targetVersion = archive.versionKey(historyId, action.sequence);
    const confirmed = () => {
      const record = context.store.history.operation(localId, action.operationId);
      if (!record) return false;
      if (
        record.kind !== action.kind ||
        record.targetVersion !== targetVersion ||
        (action.versionKey !== undefined && action.versionKey !== targetVersion)
      )
        throw new Error("同一历史操作不能更改");
      return true;
    };
    const nativeTarget = context.store.db
      .prepare(`SELECT sequence FROM document_history_entries
      WHERE document_id=? AND operation_id=? AND (
        json_extract(metadata,'$.kind')!='baseline' OR 'base:'||revision=?
      )`)
      .get(localId, archive.entry(historyId, action.sequence).operationId, targetVersion) as
      | { sequence: number }
      | undefined;
    await nodeUpdates.apply(
      session,
      {
        bytes: 0,
        history: {
          operationId: action.operationId,
          actor: { actorId: "local", actorName: "本机" },
          kind: action.kind,
          target: nativeTarget?.sequence,
          targetVersion,
        },
        build: async () => {
          if (confirmed()) return null;
          // 在取得写队列后读取已提交的撤销目标；另一窗口可能刚刚撤销了同一版本。
          const latest = libraryHistory(session, action.sequence);
          if (
            databaseModule.replicaIncludes(
              session.info.source?.databaseName ?? "",
              "content_history_resources"
            )
          ) {
            const source = session.info.source,
              db = source && databaseModule.getDatabase(source.databaseName);
            if (!db) throw new Error("历史资料库来源已变化");
            const sets = new HistoryResourceSets(db),
              version = JSON.stringify([
                historyId,
                latest.archive.versionKey(historyId, action.sequence),
              ]);
            if (sets.prepareVersion(version).unresolved.length)
              throw new Error("该版本的部分附件没有可验证的历史副本，原正文保留");
            if (action.kind === "undo") {
              const previous = latest.archive.previousVersion(historyId, action.sequence);
              libraryHistory(session, previous.sequence);
              if (
                sets.prepareVersion(JSON.stringify([historyId, previous.versionKey])).unresolved
                  .length
              )
                throw new Error("前一版本的部分附件没有可验证的历史副本，原正文保留");
            }
          }
          return buildDocumentHistoryUpdate(
            latest.archive,
            historyId,
            session.doc,
            { ...action, versionKey: action.versionKey ?? targetVersion },
            contentRevision(session),
            "local",
            true,
            { allowLocalResources: true }
          );
        },
      },
      () => {
        if (historySession(event, id) !== session || session.info.frozen || session.info.leaving)
          throw new Error("正文会话已变化");
        if (libraryHistorySource(session).db !== db) throw new Error("正文历史来源已变化");
        if (!confirmed() && archive.versionKey(historyId, action.sequence) !== targetVersion)
          throw new Error("历史版本已变化");
      }
    );
    context.changed(session);
  });
  handle(
    "prepareFragment",
    async (
      event,
      viewId: string,
      sourceId: string,
      content: ContentNode[],
      inputContracts: ContentContractDictionary
    ) => {
      const view = context.views.get(viewId);
      if (!view || view.windowId !== BrowserWindow.fromWebContents(event.sender)?.id)
        throw new Error("粘贴视图已失效");
      const target = context.requireSession(view.documentId);
      if (target.info.frozen) throw new Error("正文正在切换");
      const contracts = validateContentContractsSync(inputContracts);
      const value = { title: "", bannerBg: "", bannerPosition: "center", content };
      const candidate = await createNodeDocument(
        { documentId: "clipboard", baselineId: "clipboard", epoch: 0 },
        value,
        contracts,
        { allowLocalResources: true }
      );
      const references = collectNodeDocumentResources(candidate).filter(
        reference =>
          reference.startsWith(ASSET_PREFIX) ||
          reference.startsWith(LOCAL_ASSET_PREFIX) ||
          (!isSafeResource(reference) && !reference.startsWith("data:"))
      );
      candidate.destroy();
      if (!references.length && target.info.mode === "local") return content;
      const source = context.findSession(sourceId);
      if (references.length) {
        if (!source) throw new Error("附件的原文档尚未打开，请打开后重新复制");
        const allowed = new Set(collectNodeDocumentResources(source.doc));
        if (references.some(reference => !allowed.has(reference)))
          throw new Error("附件不属于复制来源，不能读取");
      }
      const localized = source
        ? await (source.assets ?? context.assets).localizeDocument(
            source.info.serverUrl,
            source.info.id,
            value,
            contracts
          )
        : value;
      const prepared =
        target.info.mode === "local"
          ? await context.assets.prepareLocalDocument(target.info.id, localized, contracts)
          : await context.assets.shareDocument(
              target.info.serverUrl,
              target.info.id,
              target.info.id,
              localized,
              contracts
            );
      if (
        context.views.get(viewId) !== view ||
        context.findSession(target.info.id) !== target ||
        target.info.frozen
      )
        throw new Error("粘贴视图已切换");
      return prepared.content;
    }
  );
  handle("freezeAck", (event, viewId: string, requestId?: string) => {
    const view = context.views.get(viewId);
    if (view?.windowId === BrowserWindow.fromWebContents(event.sender)?.id)
      context.acknowledgeFreeze(viewId, requestId);
  });
  handle("subscribe", async (event, id: string, viewId: string) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) throw new Error("窗口已关闭");
    if (context.openRoom) await context.openRoom(id);
    if (window.isDestroyed()) throw new Error("窗口已关闭");
    context.checkLocalSubscribe?.(event, window.id);
    const session = context.requireSession(id);
    if (
      session.info.mode === "local" &&
      context.databaseForEvent(event).name !== session.info.source?.databaseName
    )
      throw new Error("内容不属于当前数据库");
    if (session.info.mode === "local") context.checkLocalSubscribe?.(event, window.id, session);
    let workspaceId = session.info.source?.databaseName;
    if (!workspaceId) {
      try {
        workspaceId = context.databaseForEvent(event).name;
      } catch {
        workspaceId = "application";
      }
    }
    const { documentId, baselineId, epoch } = readDocumentIdentity(session.doc);
    context.views.set(viewId, {
      // 视图绑定当前会话身份，换源后由渲染端重新订阅。
      documentId: session.info.id,
      windowId: window.id,
      clientIds: [],
      inputIdentity: {
        workspaceId,
        documentId: session.info.id,
        baselineId,
        epoch,
      },
    });
    const user = context.user();
    const deviceId = user.id;
    const nodeViews: Record<string, Record<string, unknown>> = {};
    const rows = context.contentState.db
      .prepare("SELECT node_id,value FROM node_views WHERE workspace_id=? AND document_id=?")
      .all(workspaceId, session.info.source?.contentDocumentId ?? session.info.id) as {
      node_id: string;
      value: string;
    }[];
    for (const row of rows) {
      try {
        nodeViews[row.node_id] = JSON.parse(row.value);
      } catch {
        console.warn("[content] 已跳过不可读取的节点视图状态");
      }
    }
    return {
      documentIdentity: { documentId, baselineId, epoch },
      nodeViews,
      state: Y.encodeStateAsUpdate(session.doc),
      awareness: context.presenceSnapshot(session),
      session: session.info,
      user: {
        id: deviceId,
        name: user.nickname,
        color: memberColor(deviceId),
      },
    };
  });
  handle(
    "updateNodeView",
    (event, viewId: string, nodeId: string, patch: Record<string, unknown>) => {
      const view = context.views.get(viewId);
      if (!view || view.windowId !== BrowserWindow.fromWebContents(event.sender)?.id)
        throw new Error("编辑视图已失效");
      const session = context.requireSession(view.documentId);
      if (session.doc.getMap("meta").get("version") !== NODE_DOCUMENT_VERSION)
        throw new Error("正文格式不受支持");
      const tree = new NodeTree(session.doc);
      try {
        const contract = tree.contract(nodeId);
        if (!contract) throw new Error("节点已失效");
        const key = {
          workspaceId: view.inputIdentity.workspaceId,
          documentId: session.info.source?.contentDocumentId ?? session.info.id,
          nodeId,
          owner: contract.owner,
        };
        return context.contentState.db.transaction(() => {
          const previous = context.contentState.readView(key);
          const value = { ...previous?.value, ...patch };
          context.contentState.writeView(key, value, previous?.revision ?? null);
          return value;
        })();
      } finally {
        tree.dispose();
      }
    }
  );
  handle("inputDraft", (event, viewId: string, draft: ContentInputDraft) => {
    const view = context.views.get(viewId);
    if (!view || view.windowId !== BrowserWindow.fromWebContents(event.sender)?.id)
      throw new Error("输入副本的编辑视图已失效");
    const session = context.requireSession(view.documentId);
    if (session.info.mode === "local")
      saveSourceInput(context.store, context.contentState, view.inputIdentity, viewId, draft);
    else context.contentState.saveInputDraft(view.inputIdentity, viewId, draft);
    try {
      const cached = context.store.load(view.inputIdentity.documentId);
      try {
        nodeUpdates.confirmDrafts(cached.doc, view.inputIdentity.documentId);
      } finally {
        cached.doc.destroy();
      }
    } catch {
      /* 未确认输入独立保存，只有匹配的耐久正文回执可以清除。 */
    }
  });
  handle(
    "documentDraft",
    (event, viewId: string, draft: { state: Uint8Array; sequence: number }) => {
      const view = context.views.get(viewId);
      if (!view || view.windowId !== BrowserWindow.fromWebContents(event.sender)?.id)
        throw new Error("文档副本的编辑视图已失效");
      context.contentState.saveDocumentDraft(view.inputIdentity, viewId, draft);
      try {
        const cached = context.store.load(view.inputIdentity.documentId);
        try {
          nodeUpdates.confirmDrafts(cached.doc, view.inputIdentity.documentId);
        } finally {
          cached.doc.destroy();
        }
      } catch {
        /* 未能核对的文档副本继续保留。 */
      }
    }
  );
  handle("unsubscribe", (event, viewId: string) => {
    const view = context.views.get(viewId);
    if (view?.windowId === BrowserWindow.fromWebContents(event.sender)?.id)
      context.removeView(viewId);
  });
  handle("update", async (event, id: string, update: Uint8Array, viewId?: string) => {
    const session = context.requireSession(id);
    const view = viewId && context.views.get(viewId);
    if (
      (session.info.mode === "local" && !viewId) ||
      (viewId &&
        (!view ||
          view.documentId !== session.info.id ||
          view.windowId !== BrowserWindow.fromWebContents(event.sender)?.id))
    )
      throw new Error("编辑视图已失效");
    if (session.info.frozen && (!viewId || !session.drainingViews?.has(viewId)))
      throw new Error("内容正在切换，请稍后重试");
    if (session.info.status !== "active") throw new Error("共享已结束，请先另存内容");
    if (update.byteLength > 8 * 1024 * 1024) throw new Error("编辑更新超过大小限制");
    const bytes = new Uint8Array(update);
    if (session.doc.getMap("meta").get("version") === NODE_DOCUMENT_VERSION) {
      await nodeUpdates.apply(session, bytes, () => {
        const active = context.requireSession(id),
          currentView = viewId && context.views.get(viewId);
        if (
          active !== session ||
          (viewId &&
            (!currentView ||
              currentView.documentId !== session.info.id ||
              currentView.windowId !== BrowserWindow.fromWebContents(event.sender)?.id))
        )
          throw new Error("编辑视图已失效");
        if (
          session.info.status !== "active" ||
          (session.info.frozen && (!viewId || !session.drainingViews?.has(viewId)))
        )
          throw new Error("内容正在切换，请稍后重试");
      });
      context.changed(session);
      return;
    }
    throw new Error("正文格式不受支持，禁止写入");
  });
  handle("awareness", (event, id: string, viewId: string, update: Uint8Array, clientId: number) => {
    const session = context.findSession(id);
    const view = context.views.get(viewId);
    if (
      !session ||
      !view ||
      view.documentId !== session.info.id ||
      view.windowId !== BrowserWindow.fromWebContents(event.sender)?.id ||
      update.byteLength > 16384
    )
      return;
    if (!view.clientIds.includes(clientId)) view.clientIds.push(clientId);
    applyAwarenessUpdate(session.awareness, new Uint8Array(update), "renderer");
  });
  const resourceView = (event: IpcMainInvokeEvent, viewId: string) => {
    const view = context.views.get(viewId);
    if (!view || view.windowId !== BrowserWindow.fromWebContents(event.sender)?.id)
      throw new Error("资源上传视图已失效");
    const session = context.requireSession(view.documentId);
    const check = () => {
      if (
        context.views.get(viewId) !== view ||
        context.findSession(view.documentId) !== session ||
        session.info.frozen ||
        session.info.leaving ||
        session.info.status !== "active"
      )
        throw new Error("资源上传会话已变化");
    };
    check();
    return { session, check };
  };
  handle("prepareResource", async (event, viewId: string, reference: string) => {
    const { session, check } = resourceView(event, viewId);
    if (typeof reference !== "string" || !reference) throw new Error("上传未返回资源地址");
    if (session.info.mode === "local")
      return prepareReplicaResourceReference(context, session, reference, check);
    if (session.info.role !== "owner" && session.info.role !== "editor")
      throw new Error("当前成员没有编辑权限");
    const prepared = await context.assets.prepareReference(
      session.info.serverUrl,
      session.info.id,
      reference,
      true
    );
    check();
    if (context.assets.hasPending(session.info.id)) {
      session.provider?.detach();
      session.info.pending = true;
      context.changed(session);
      void context.flushResources?.();
    }
    return prepared;
  });
  handle("resolveResource", async (event, id: string, reference: string) => {
    const session = context.requireSession(id);
    if (reference.startsWith(RESOURCE_REFERENCE_PREFIX)) {
      const source = session.info.source;
      if (!source || session.info.mode !== "local") throw new Error("资料库资源没有本机会话来源");
      const windowId = BrowserWindow.fromWebContents(event.sender)?.id;
      if (windowId === undefined) throw new Error("资源读取窗口已关闭");
      context.checkLocalSubscribe?.(event, windowId, session);
      const path = await databaseModule.resolveReplicaResource(
        source.databaseName,
        reference,
        () => {
          if (
            context.findSession(id) !== session ||
            session.info.source !== source ||
            session.info.leaving
          )
            throw new Error("资源读取会话已变化");
        }
      );
      if (!path) throw new Error("附件仍在同步，请稍后重试");
      return path;
    }
    return context.assets.resolveReference(session.info.serverUrl, session.info.id, reference);
  });
}
export function registerLocalContentIpc(
  context: ContentIpcContext & {
    openContent: OpenContentHandler;
  },
  registration: LibraryIpcRegistration = ipcMain
): () => void {
  const channels: string[] = [];
  const register: typeof ipcMain.handle = (channel, handler) => {
    registration.handle(channel, handler);
    channels.push(channel);
  };
  const remove = () => {
    for (const channel of channels) registration.removeHandler(channel);
  };
  try {
    register(localContentCommands.openContent.channel, context.openContent);
    registerContentIpc(context, localContentCommands, register);
    return remove;
  } catch (error) {
    remove();
    throw error;
  }
}
