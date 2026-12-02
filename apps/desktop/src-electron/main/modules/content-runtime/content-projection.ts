import { basename } from "node:path";
import {
  NODE_DOCUMENT_VERSION,
  readNodeDocument,
  readDocumentIdentity,
  validateNodeDocument,
  type ContentNode,
} from "@tau/collaboration";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import databaseModule from "../database";
import { findCollaborationBinding } from "../collaboration-guard";
import type { projectContentTitle } from "../collaboration/content-sessions";
import {
  ContentDocumentStateTable,
  type ContentDocumentState,
} from "../tables/content-document-state";
import {
  reportContentSaveComplete,
  reportContentSaveIssue,
} from "../collaboration/persistence-diagnostics";
import { emitContentWritten } from "../content-events";
import { desktopContentMetrics } from "../../../../shared/content-metrics";
import { getContentLength } from "@/utils/helper";
import type { RuntimeSession } from "../collaboration/types";
import type { ContentSessionRuntime } from "./index";
import { reconcileContentState } from "./reconcile-content-state";
import { refreshReplicaSession } from "./replication";
import { prepareReplicaSessionResources } from "./resource-preparation";

export interface ContentProjectionHead {
  documentId: string;
  revision: string;
  formatVersion: number | null;
  stateHash?: string;
}

export type ContentProjectionWrite = {
  documentId: string;
  contracts: ContentContractDictionary;
  title: string;
  checkpoint?: ContentDocumentState;
  expectedStateHash?: string;
} & (
  | { kind: "state"; expectedRevision: string }
  | {
      kind: "blocks";
      expectedRevision: string;
      blocks: ContentNode[];
      order?: readonly string[];
      count: (content: ContentNode[]) => number;
      countRules: string;
    }
  | {
      kind: "snapshot";
      expectedRevision: string | undefined;
      content: ContentNode[];
      count: number;
      changes?: { content: boolean; contracts: boolean };
    }
);

export interface ContentProjectionStore {
  readHead(): ContentProjectionHead;
  commit(write: ContentProjectionWrite): {
    changed: boolean;
    writtenBlocks: number;
    titles: ReturnType<typeof projectContentTitle>;
  };
}

export function project(
  runtime: ContentSessionRuntime,
  session: RuntimeSession,
  checkScope?: () => void
): Promise<void> {
  if (session.doc.getMap("meta").get("version") !== NODE_DOCUMENT_VERSION) return Promise.resolve();
  const pending = runtime.projecting.get(session);
  if (pending) return pending;
  const task = runtime.projectSession(session, checkScope).finally(() => {
    runtime.projecting.delete(session);
  });
  runtime.projecting.set(session, task);
  return task;
}

export async function projectSession(
  runtime: ContentSessionRuntime,
  session: RuntimeSession,
  checkScope?: () => void
) {
  const started = performance.now();
  let stage = "checkpoint",
    path = "idle",
    selectedBlocks = 0,
    writtenBlocks = 0;
  let committed = false;
  let storageBefore: number | null | undefined;
  let expectedRevision: string | undefined, actualRevision: string | undefined;
  try {
    // 异步补存期间收到的新更新仍须触发下一轮投影。
    session.projectionDirty = false;
    if (session.cacheWriteFailed) {
      runtime.store.compact(session.info.id, session.doc);
      session.cacheWriteFailed = false;
      session.dirty = false;
    }
    const source = session.info.source;
    const database = source && databaseModule.getDatabase(source.databaseName);
    stage = "assets";
    await runtime.sharedEffects?.preserveOwnerImages(session);
    checkScope?.();
    if (
      !source ||
      !database?.open ||
      databaseModule.getDatabase(source.databaseName) !== database ||
      runtime.sessions.get(session.info.id) !== session ||
      session.info.source !== source
    ) {
      session.projectionDirty = true;
      return;
    }
    const local = session.info.mode === "local";
    if (local && findCollaborationBinding(database, source.contentId)) {
      session.projectionDirty = true;
      reportContentSaveIssue(session, "binding-changed");
      return;
    }
    stage = "identity";
    const repository = runtime.storage.source(database, source.databaseName, source.contentId);
    if (local && repository.pendingIntents().length) {
      const assertCurrent = () => {
        checkScope?.();
        if (
          databaseModule.getDatabase(source.databaseName) !== database ||
          runtime.sessions.get(session.info.id) !== session ||
          session.info.source !== source ||
          repository.shared()
        )
          throw new Error("正文在处理改名期间已变化，原输入已保留");
      };
      const titles = await reconcileContentState(repository, assertCurrent, async state => {
        const original = ContentDocumentStateTable.restore(state);
        try {
          const expected = readDocumentIdentity(original),
            actual = readDocumentIdentity(session.doc);
          if (
            actual.documentId !== expected.documentId ||
            actual.baselineId !== expected.baselineId ||
            actual.epoch !== expected.epoch
          )
            throw new Error("CONTENT_STATE_CONFLICT: 初始化锚与本机基线不同，原输入已保留");
          await validateNodeDocument(session.doc, expected, undefined, {
            allowLocalResources: true,
          });
          assertCurrent();
        } finally {
          original.destroy();
        }
      });
      assertCurrent();
      const checkpoint = repository.checkpoint();
      if (!checkpoint) throw new Error("正文改名缺少原始检查点");
      await runtime.contentUpdates().apply(session, checkpoint.state, assertCurrent);
      assertCurrent();
      source.projectionRevision = checkpoint.projectionRevision;
      for (const entry of titles ?? [])
        runtime.broadcast(entry.channel, {
          databaseName: basename(database.name),
          [entry.field]: entry.id,
        });
    }
    expectedRevision = source.projectionRevision;
    const projection = runtime.storage.projection(database, source, session.info);
    let head = projection.readHead();
    if (
      local &&
      expectedRevision &&
      expectedRevision !== head.revision &&
      databaseModule.replicaIncludes(source.databaseName, "content_document_states")
    ) {
      await refreshReplicaSession(runtime, { db: database, name: source.databaseName }, session);
      checkScope?.();
      expectedRevision = source.projectionRevision;
      head = projection.readHead();
    }
    actualRevision = head.revision;
    if (local)
      await prepareReplicaSessionResources(runtime, session, () => {
        checkScope?.();
        if (databaseModule.getDatabase(source.databaseName) !== database)
          throw new Error("资源准备期间资料库连接已变化");
      });
    storageBefore = head.formatVersion;
    if (!local && expectedRevision && expectedRevision !== head.revision)
      throw new Error("共享正文投影修订已变化，原共享会话仍保留");
    // 只确认本轮快照的代次，异步期间到达的新事务留给下一轮。
    const version = session.projectionVersion && { ...session.projectionVersion };
    const confirmed = session.projectedVersion;
    const changes =
      version && confirmed
        ? {
            content: version.content !== confirmed.content,
            contracts: version.contracts !== confirmed.contracts,
          }
        : undefined;
    const title = session.doc.getText("title").toString();
    const checkpoint =
      local && (!version || !confirmed || version.state !== confirmed.state)
        ? ContentDocumentStateTable.capture(session.doc)
        : undefined;
    const contracts = session.doc
      .getMap("node-tree:contracts")
      .toJSON() as ContentContractDictionary;
    const common = {
      documentId: head.documentId,
      contracts,
      title,
      checkpoint,
      expectedStateHash: head.stateHash,
    };
    if (changes && head.revision !== expectedRevision)
      throw new Error("正文投影修订冲突，已保留原缓存并暂停写入");
    let changed = false;
    let titles: ReturnType<typeof projectContentTitle> = [];
    if (!changes || changes.content || changes.contracts) {
      const tree = session.projectionTree;
      const incrementalScope =
        changes && confirmed && version && tree ? { changes, confirmed, version, tree } : undefined;
      const structural = Boolean(
        incrementalScope &&
        incrementalScope.changes.content &&
        (session.projectionStructure ?? 0) > incrementalScope.confirmed.content
      );
      path = !incrementalScope
        ? "reconcile"
        : structural
          ? "structure"
          : incrementalScope.changes.content
            ? "blocks"
            : "contracts";
      let content: ContentNode[];
      if (changes && !changes.content) content = [];
      else if (incrementalScope && !structural) {
        const roots = new Set<string>();
        for (const [id, changedAt] of session.projectionNodes ?? []) {
          if (
            changedAt <= incrementalScope.confirmed.content ||
            changedAt > incrementalScope.version.content
          )
            continue;
          const root = incrementalScope.tree.rootBlockId(id);
          if (root) roots.add(root);
        }
        content = [...roots].map(id => incrementalScope.tree.nodeSnapshot(id));
      } else
        content = tree ? (tree.snapshot() as ContentNode[]) : readNodeDocument(session.doc).content;
      if (content.length) {
        stage = "localize";
        const meta = session.doc.getMap("meta");
        const value = await runtime.assets.localizeDocument(
          session.info.serverUrl,
          session.info.id,
          {
            title,
            bannerBg: String(meta.get("bannerBg")),
            bannerPosition: String(meta.get("bannerPosition")),
            content,
          },
          contracts
        );
        content = value.content;
      }
      selectedBlocks = content.length;
      checkScope?.();
      if (
        databaseModule.getDatabase(source.databaseName) !== database ||
        !database.open ||
        runtime.sessions.get(session.info.id) !== session ||
        session.info.source !== source
      ) {
        session.projectionDirty = true;
        reportContentSaveIssue(session, "target-changed");
        return;
      }
      stage = "commit";
      // 资源本地化期间，其他入口可能已提交并推进会话观察到的修订。
      let result: ReturnType<ContentProjectionStore["commit"]>;
      if (incrementalScope) {
        if (!expectedRevision) throw new Error("增量投影缺少基准修订");
        result = projection.commit({
          kind: "blocks",
          ...common,
          expectedRevision,
          blocks: content,
          order: structural ? content.map(node => String(node.collabId)) : undefined,
          count: blocks => getContentLength(blocks as import("slate").Descendant[]),
          countRules: JSON.stringify(desktopContentMetrics.rules),
        });
      } else {
        result = projection.commit({
          kind: "snapshot",
          ...common,
          expectedRevision,
          content,
          count: getContentLength(content as import("slate").Descendant[]),
          changes,
        });
      }
      changed = result.changed;
      writtenBlocks = result.writtenBlocks;
      titles = result.titles;
      committed = true;
    } else {
      path = "state";
      stage = "commit";
      titles = projection.commit({
        ...common,
        kind: "state",
        expectedRevision: head.revision,
      }).titles;
      committed = true;
    }
    stage = "acknowledge";
    const saved = projection.readHead();
    source.projectionRevision = saved.revision;
    session.projectedVersion = version;
    const pendingNodes = session.projectionNodes;
    if (pendingNodes)
      for (const [id, changedAt] of pendingNodes)
        if (version && changedAt <= version.content) pendingNodes.delete(id);
    runtime.store.metadata(session.info);
    stage = "notify";
    for (const entry of titles)
      runtime.broadcast(entry.channel, {
        databaseName: basename(database.name),
        [entry.field]: entry.id,
      });
    if (changed) {
      runtime.broadcast("content:updated", {
        databaseName: basename(database.name),
        contentId: source.contentId,
      });
      emitContentWritten(database, source.contentId, "update");
    }
    session.info.title = session.doc.getText("title").toString();
    if ((local || session.info.error?.startsWith("正文缓存尚未保存：")) && session.info.error) {
      session.info.error = undefined;
      runtime.changed(session);
    }
    if (version && session.projectionVersion)
      session.projectionDirty =
        version.content !== session.projectionVersion.content ||
        version.contracts !== session.projectionVersion.contracts ||
        version.state !== session.projectionVersion.state;
    reportContentSaveComplete(session, {
      path,
      changed,
      selectedBlocks,
      writtenBlocks,
      elapsedMs: Math.round(performance.now() - started),
      storageBefore,
      storageAfter: saved.formatVersion,
    });
  } catch (error) {
    session.projectionDirty = true;
    reportContentSaveIssue(session, stage, error, {
      elapsedMs: Math.round(performance.now() - started),
      committed,
      expectedRevision,
      actualRevision,
    });
    throw error;
  }
}
