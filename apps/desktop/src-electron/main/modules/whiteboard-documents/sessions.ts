import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import {
  WhiteboardModel,
  DocumentWriteQueue,
  collectWhiteboardRelations,
  type DocumentProtocol,
  WHITEBOARD_LIMITS,
} from "@tau/collaboration";
import { alternateWhiteboardDatabaseName } from "@/types/whiteboard-document";
import type {
  WhiteboardDocumentOpen,
  WhiteboardDocumentReceipt,
  WhiteboardDocumentEvent,
} from "@/types/whiteboard-document";
import type { AgentBoardRequest } from "../../../../shared/whiteboard-agent";
import { agentContracts, editAgentCandidate, identifyAgentBatch } from "./agent";
import { mindError, mindErrorDetails } from "../../../../shared/whiteboard-mindmap";
import { ContentIdentityTable } from "../tables/content-identity";
import { WhiteboardJournal, journalKey, stateHash, type JournalDocument } from "./journal";
import { WhiteboardDocumentRepository, type WhiteboardRelationCounter } from "./repository";
import { IdleWhiteboardReclaims, reclaimThreshold } from "./idle-reclaim";
import { repairWhiteboardDocument } from "./repair";
import { dirname, join } from "node:path";
import { WhiteboardAppendWorker } from "./append-worker";
import { prepareAppend, type PreparedAppend, type AppendInput } from "./prepare-append";
import type { PreparedProjection } from "./projection";
import { tmpdir } from "node:os";

/** 修复备份与日志同目录；内存日志（测试）落到系统临时目录 */
const journalDirectory = (journal: WhiteboardJournal) =>
  journal.db.memory ? join(tmpdir(), "tau-whiteboard-documents") : dirname(journal.db.name);

function prepareDocumentAppend(input: AppendInput, session: Session): Promise<PreparedAppend> {
  if (input.state.byteLength < 128 * 1024) {
    session.appendWorker?.dispose();
    session.appendWorker = undefined;
    return prepareAppend(input);
  }
  if (!session.appendWorker || session.appendWorker.isClosed)
    session.appendWorker = new WhiteboardAppendWorker();
  return session.appendWorker.prepare(input);
}

interface Session {
  value: JournalDocument;
  model: WhiteboardModel;
  db: Database.Database;
  shared: boolean;
  appendWorker?: WhiteboardAppendWorker;
  uncleanRelease?: boolean;
  error?: string;
}
interface Lease {
  id: string;
  owner: number;
  viewId: string;
  key: string;
  pageId: string;
  seals: Set<string>;
}
export class WhiteboardDocumentSessions {
  private sessions = new Map<string, Session>();
  private opening = new Map<string, Promise<Session>>();
  private readonly reclaims: IdleWhiteboardReclaims;
  private leases = new Map<string, Lease>();
  private queue = new DocumentWriteQueue(16 * 1024 * 1024);
  private pendingWrites = new Map<string, number>();
  private async run<T>(key: string, bytes: number, action: () => Promise<T>): Promise<T> {
    this.pendingWrites.set(key, (this.pendingWrites.get(key) ?? 0) + 1);
    try {
      return await this.queue.run(key, bytes, action);
    } finally {
      const count = (this.pendingWrites.get(key) ?? 1) - 1;
      if (count) this.pendingWrites.set(key, count);
      else this.pendingWrites.delete(key);
      this.evict(key);
    }
  }
  constructor(
    readonly journal: WhiteboardJournal,
    private readonly database: (name: string) => Database.Database | undefined,
    private readonly emit: (owner: number, event: WhiteboardDocumentEvent) => void = () => {},
    private readonly counts?: WhiteboardRelationCounter,
    private readonly projected: (
      databaseName: string,
      documentId: string,
      bodyOnly?: boolean
    ) => void = () => {},
    private readonly blocked: (
      databaseName: string,
      documentId: string,
      action?: "reclaim" | "shared-reclaim"
    ) => boolean = () => false,
    private readonly repairs = join(journalDirectory(journal), "repairs"),
    private readonly discarded = join(journalDirectory(journal), "discarded"),
    private readonly replicated: (name: string) => boolean = () => false
  ) {
    this.reclaims = new IdleWhiteboardReclaims(
      journal,
      job =>
        job.db.open &&
        journal.db.open &&
        this.database(job.databaseName) === job.db &&
        !this.isActive(job.databaseName, job.documentId) &&
        !this.isActive(alternateWhiteboardDatabaseName(job.databaseName), job.documentId) &&
        !this.pendingWrites.has(job.key) &&
        !this.blocked(
          job.databaseName,
          job.documentId,
          job.confirmed ? "shared-reclaim" : "reclaim"
        ) &&
        !this.replicated(job.databaseName)
    );
  }
  private repository(name: string): WhiteboardDocumentRepository {
    const db = this.database(name);
    if (!db?.open) throw new Error("原数据库连接已关闭");
    return new WhiteboardDocumentRepository(db, name, this.counts);
  }
  private connection(session: Session): WhiteboardDocumentRepository {
    const repo = this.repository(session.value.databaseName);
    if (repo.db !== session.db) throw new Error("数据库连接代次已变化，旧会话禁止写入");
    const current = repo.read(session.value.documentId);
    if (
      !current ||
      current.sourceId !== session.value.sourceId ||
      current.baselineId !== session.value.baselineId ||
      current.epoch !== session.value.epoch
    )
      throw new Error("白板来源或代次已变化");
    return repo;
  }
  private receipt(session: Session): WhiteboardDocumentReceipt {
    return {
      revision: session.value.revision,
      projectedRevision: session.value.projectedRevision,
      ...(session.value.state.length >= reclaimThreshold ? { checkDraftsOnRelease: true } : {}),
      ...(session.error ? { error: session.error } : {}),
    };
  }
  private project(session: Session, prepared?: PreparedProjection, bodyOnly = false): void {
    try {
      const previous = session.value.projectedRevision;
      const repo = this.connection(session);
      if (
        this.replicated(session.value.databaseName) &&
        !session.shared &&
        session.value.hash === session.value.projectedHash
      )
        repo.acknowledgeReplica(session.value);
      else repo.project(session.value, session.model, prepared);
      this.journal.markProjected(session.value);
      session.value = {
        ...session.value,
        projectedRevision: session.value.revision,
        projectedHash: session.value.hash,
      };
      session.error = undefined;
      if (previous < session.value.revision) {
        try {
          this.projected(
            session.value.databaseName,
            session.value.documentId,
            bodyOnly && previous + 1 === session.value.revision
          );
        } catch {
          // 查询通知失败不能撤销已经提交的投影。
        }
      }
    } catch (error) {
      session.error = error instanceof Error ? error.message : String(error);
    }
  }
  private notify(session: Session, update?: Uint8Array, origin?: Lease): void {
    for (const owner of new Set(
      [...this.leases.values()]
        .filter(lease => lease.key === journalKey(session.value))
        .map(lease => lease.owner)
    )) {
      try {
        this.emit(owner, {
          databaseName: session.value.databaseName,
          documentId: session.value.documentId,
          sourceId: session.value.sourceId,
          baselineId: session.value.baselineId,
          epoch: session.value.epoch,
          ...this.receipt(session),
          ...(update ? { update } : {}),
          ...(origin?.owner === owner ? { originViewId: origin.viewId } : {}),
        });
      } catch {
        /* 通知失败不能撤销已经耐久接纳的更新。 */
      }
    }
  }
  private async mergeReplica(session: Session): Promise<boolean> {
    if (session.shared || !this.replicated(session.value.databaseName)) return false;
    const repo = this.connection(session),
      observed = repo.read(session.value.documentId),
      previous = session.value;
    if (!observed) throw new Error("复制白板已不存在，原日志保留");
    if (
      (observed.revision === previous.projectedRevision &&
        observed.hash === previous.projectedHash) ||
      (observed.revision === previous.revision && observed.hash === previous.hash)
    )
      return false;
    const revision = Math.max(previous.revision, observed.revision) + 1;
    if (!Number.isSafeInteger(revision)) throw new Error("白板复制修订超出范围");
    const prepared = await prepareDocumentAppend(
      { identity: observed, state: previous.state, revision, update: observed.state },
      session
    );
    const current = this.connection(session).read(observed.documentId);
    if (
      session.model.doc.isDestroyed ||
      session.value !== previous ||
      this.blocked(previous.databaseName, previous.documentId) ||
      current?.revision !== observed.revision ||
      current.hash !== observed.hash
    )
      throw new Error("复制白板在合入期间已变化，原日志保留");
    const candidate = new Y.Doc({ gc: false });
    let update: Uint8Array;
    try {
      Y.applyUpdate(candidate, prepared.projection.state);
      if (candidate.share.has("meta")) throw new Error("个人库复制不能接管共享白板");
      update = Y.encodeStateAsUpdate(candidate, Y.encodeStateVector(session.model.doc));
    } finally {
      candidate.destroy();
    }
    const next = this.journal.rebaseReplica(
      previous,
      observed,
      update,
      prepared.projection.state,
      prepared.retained
    );
    Y.applyUpdate(session.model.doc, update, "replica-persisted");
    session.value = next;
    this.project(session, prepared.projection);
    this.notify(session, update);
    return true;
  }
  async refreshReplica(databaseName: string) {
    const results: {
      documentId: string;
      status: "merged" | "unchanged" | "failed";
      error?: string;
    }[] = [];
    for (const [key, session] of this.sessions) {
      if (
        session.value.databaseName.replace(/\.db$/, "") !== databaseName.replace(/\.db$/, "") ||
        session.shared
      )
        continue;
      try {
        const changed = await this.run(key, 0, async () => {
          const changed = await this.mergeReplica(session);
          if (!changed && session.error) this.project(session);
          if (session.error) throw new Error(session.error);
          return changed;
        });
        results.push({
          documentId: session.value.documentId,
          status: changed ? "merged" : "unchanged",
        });
      } catch (error) {
        session.error = error instanceof Error ? error.message : String(error);
        this.notify(session);
        results.push({
          documentId: session.value.documentId,
          status: "failed",
          error: session.error,
        });
      }
    }
    return results;
  }
  installSharedCheckpoint(
    leaseId: string,
    owner: number,
    expected: WhiteboardDocumentOpen,
    confirmed: WhiteboardModel,
    recovery: WhiteboardModel | undefined,
    keepOriginal: boolean
  ) {
    const { lease, session } = this.require(leaseId, owner);
    const previous = session.value;
    if (
      !lease.seals.size ||
      !session.shared ||
      previous.revision !== expected.revision ||
      previous.hash !== previous.projectedHash ||
      previous.revision !== previous.projectedRevision ||
      journalKey(expected.identity) !== lease.key
    )
      throw new Error("原白板尚未完成保存确认");
    const repo = this.connection(session);
    const stored = repo.read(previous.documentId);
    if (!stored || stored.hash !== previous.hash || stored.revision !== previous.revision)
      throw new Error("原白板保存修订已变化");
    const hash = stateHash(Y.encodeStateAsUpdate(confirmed.doc));
    const epoch = this.journal.nextSharedEpoch(previous);
    if (keepOriginal || !this.journal.prepareReclaim(previous, hash, epoch))
      this.journal.cancelReclaim(previous);
    return repo.db.transaction(() => {
      const copy = recovery && repo.create(randomUUID(), recovery, "board");
      repo.installBaseline(
        confirmed,
        { documentId: previous.documentId, hash: previous.hash, epoch: previous.epoch },
        {
          documentId: previous.documentId,
          epoch,
          boardId: stored.boardId,
          pages: [],
        },
        previous.revision
      );
      return copy?.documentId;
    })();
  }

  async create(
    databaseName: string,
    documentId: string,
    state: Uint8Array,
    owner: "board" | "standalone"
  ): Promise<{ documentId: string; boardId: number | null; contentIds: number[] }> {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(documentId) ||
      !["board", "standalone"].includes(owner)
    )
      throw new Error("白板创建参数无效");
    const repo = this.repository(databaseName),
      doc = new Y.Doc({ gc: false }),
      model = new WhiteboardModel(doc);
    try {
      if ((await model.receive(new Uint8Array(state))).status !== "applied")
        throw new Error("白板基线缺少依赖");
      if (this.repository(databaseName).db !== repo.db) throw new Error("创建期间切换了数据库连接");
      const created = repo.create(documentId, model, owner);
      return {
        documentId,
        boardId: created.boardId,
        contentIds: (
          repo.db
            .prepare(
              "SELECT content_id FROM whiteboard_document_pages WHERE document_id=? AND visible=1 ORDER BY page_index"
            )
            .all(documentId) as { content_id: number }[]
        ).map(row => row.content_id),
      };
    } finally {
      model.dispose();
      doc.destroy();
    }
  }
  async open(
    databaseName: string,
    contentId: number,
    owner: number,
    viewId: string
  ): Promise<WhiteboardDocumentOpen> {
    if (
      !Number.isSafeInteger(contentId) ||
      contentId <= 0 ||
      typeof viewId !== "string" ||
      !viewId ||
      viewId.length > 128
    )
      throw new Error("白板会话目标无效");
    const repo = this.repository(databaseName);
    await this.heal(repo, contentId);
    const mapping = repo.byPage(contentId);
    if (!mapping) throw new Error("白板页面尚未接入文档会话");
    const key = journalKey(mapping.document);
    let session = this.sessions.get(key);
    if (!session) {
      let pending = this.opening.get(key);
      if (!pending) {
        pending = this.restore(repo, mapping.document);
        this.opening.set(key, pending);
      }
      try {
        session = await pending;
      } finally {
        if (this.opening.get(key) === pending) this.opening.delete(key);
      }
    }
    this.connection(session);
    const existing = [...this.leases.values()].find(
      lease => lease.owner === owner && lease.viewId === viewId
    );
    if (existing && existing.key !== key) throw new Error("视图身份不能跨文档复用");
    const lease = existing ?? {
      id: randomUUID(),
      owner,
      viewId,
      key,
      pageId: mapping.pageId,
      seals: new Set<string>(),
    };
    if (lease.seals.size) throw new Error("视图正在关闭或切库");
    lease.pageId = mapping.pageId;
    this.leases.set(lease.id, lease);
    return {
      identity: {
        databaseName,
        documentId: session.value.documentId,
        sourceId: session.value.sourceId,
        baselineId: session.value.baselineId,
        epoch: session.value.epoch,
      },
      leaseId: lease.id,
      pageId: lease.pageId,
      state: Y.encodeStateAsUpdate(session.model.doc),
      ...this.receipt(session),
    };
  }
  private async restore(
    repo: WhiteboardDocumentRepository,
    source: NonNullable<ReturnType<WhiteboardDocumentRepository["read"]>>
  ): Promise<Session> {
    if (this.blocked(source.databaseName, source.documentId))
      throw new Error("白板共享提交尚未完成，请重试");
    const key = journalKey(source);
    this.journal.finishReclaim(source, () => {
      const model = new WhiteboardModel(new Y.Doc({ gc: false }));
      try {
        Y.applyUpdate(model.doc, source.state);
        return collectWhiteboardRelations(model, true).map(ref => ref.target);
      } finally {
        model.doc.destroy();
      }
    });
    let cached: JournalDocument | null;
    try {
      cached = this.journal.load(key);
      if (cached && journalKey(cached) !== key) throw new Error("白板日志身份损坏");
    } catch (error) {
      // 读不出的本机日志：备份后丢弃，按主库重建（主库是权威，日志可重建）
      this.journal.quarantine(key, this.discarded, String(error));
      cached = null;
    }
    if (
      cached &&
      !this.replicated(source.databaseName) &&
      !(
        (source.revision === cached.projectedRevision && source.hash === cached.projectedHash) ||
        (source.revision === cached.revision && source.hash === cached.hash)
      )
    ) {
      // 与主库对不上的日志：主库已被别处改写（整库替换、同步下载），日志改动无法安全合入。
      // 备份后按主库打开；备份里保有日志全部字节，不静默丢失
      this.journal.quarantine(key, this.discarded, "主库快照与本机日志分叉");
      cached = null;
    }
    const value = cached ?? {
      ...source,
      projectedRevision: source.revision,
      projectedHash: source.hash,
    };
    const doc = new Y.Doc({ gc: false }),
      model = new WhiteboardModel(doc);
    try {
      if ((await model.receive(value.state)).status !== "applied")
        throw new Error("白板日志缺少依赖，材料已保留");
      if (this.repository(source.databaseName).db !== repo.db)
        throw new Error("恢复期间数据库连接已变化");
      if (!cached)
        this.journal.seed(
          value,
          collectWhiteboardRelations(model, true).map(ref => ref.target)
        );
      const session: Session = { value, model, db: repo.db, shared: doc.share.has("meta") };
      await this.mergeReplica(session);
      this.project(session);
      if (session.value.state.byteLength >= 128 * 1024 && !session.appendWorker)
        session.appendWorker = new WhiteboardAppendWorker();
      this.sessions.set(key, session);
      return session;
    } catch (error) {
      model.dispose();
      doc.destroy();
      throw error;
    }
  }
  /** 页读取（white-board-content:get-by-id）前调用，与打开会话同一份检查点修复 */
  async healPage(databaseName: string, contentId: number): Promise<void> {
    if (!Number.isSafeInteger(contentId) || contentId <= 0) return;
    await this.heal(this.repository(databaseName), contentId);
  }
  /** 打开前修复主库检查点（摘要不符、字节读不出）；有内存会话时以会话为准，不修复 */
  private async heal(repo: WhiteboardDocumentRepository, contentId: number): Promise<void> {
    const row = repo.db
      .prepare("SELECT document_id FROM whiteboard_document_pages WHERE content_id=?")
      .get(contentId) as { document_id: string } | undefined;
    if (!row) return;
    this.reclaims.cancel(repo.databaseName, row.document_id);
    const live = [...this.sessions.values()].some(
      session => session.value.documentId === row.document_id && session.db === repo.db
    );
    if (live || this.replicated(repo.databaseName)) return;
    await repairWhiteboardDocument(repo.db, row.document_id, this.repairs);
  }
  private require(
    leaseId: string,
    owner: number,
    write = false
  ): { lease: Lease; session: Session } {
    const lease = this.leases.get(leaseId),
      session = lease && this.sessions.get(lease.key);
    if (!lease || lease.owner !== owner || !session) throw new Error("白板会话持有已失效");
    if (write && this.blocked(session.value.databaseName, session.value.documentId))
      throw new Error("白板共享提交尚未完成，旧代次禁止写入");
    if (write && lease.seals.size) throw new Error("白板视图已完成关闭屏障");
    this.connection(session);
    return { lease, session };
  }
  async append(
    leaseId: string,
    owner: number,
    batchId: string,
    input: Uint8Array,
    source?: "renderer"
  ): Promise<WhiteboardDocumentReceipt> {
    const { lease, session } = this.require(leaseId, owner, true);
    if (
      typeof batchId !== "string" ||
      !batchId ||
      batchId.startsWith("agent:") ||
      batchId.length > 128 ||
      !(input instanceof Uint8Array) ||
      input.byteLength > WHITEBOARD_LIMITS.documentBytes
    )
      throw new Error("白板批次无效或超限");
    const update = new Uint8Array(input);
    return this.run(lease.key, update.byteLength, async () => {
      this.connection(session);
      await this.mergeReplica(session);
      if (this.blocked(session.value.databaseName, session.value.documentId))
        throw new Error("白板共享提交尚未完成");
      if (lease.seals.size) throw new Error("白板视图已经封存");
      if (this.journal.receipt(lease.key, batchId, update) !== null) {
        this.project(session);
        return this.receipt(session);
      }
      const { databaseName, documentId, sourceId, baselineId, epoch, revision, state } =
        session.value;
      const prepared = await prepareDocumentAppend(
        {
          identity: { databaseName, documentId, sourceId, baselineId, epoch },
          state,
          revision: revision + 1,
          update,
        },
        session
      );
      this.connection(session);
      if (
        session.value.revision !== revision ||
        session.value.epoch !== epoch ||
        lease.seals.size ||
        this.blocked(databaseName, documentId)
      )
        throw new Error("白板提交期间会话已变化");
      this.commitCandidate(
        session,
        batchId,
        update,
        prepared.projection.state,
        prepared.retained,
        prepared.projection,
        source === "renderer" ? lease : undefined
      );
      return this.receipt(session);
    });
  }
  private commitCandidate(
    session: Session,
    batchId: string,
    update: Uint8Array,
    state: Uint8Array,
    retained: PreparedAppend["retained"],
    prepared?: PreparedProjection,
    origin?: Lease
  ) {
    const next = this.journal.append(session.value, batchId, update, state, retained);
    let bodyOnly = false;
    const classify = (transaction: Y.Transaction) => {
      bodyOnly =
        transaction.changed.size > 0 &&
        [...transaction.changed.keys()].every(type => {
          let root = type;
          if (!(type instanceof Y.XmlText)) return false;
          while (root.parent) root = root.parent;
          return Y.findRootTypeKey(root).startsWith("node-tree:roots:");
        });
    };
    session.model.doc.once("afterTransaction", classify);
    try {
      Y.applyUpdate(session.model.doc, update, "durable-main");
    } finally {
      session.model.doc.off("afterTransaction", classify);
    }
    session.value = next;
    this.project(session, prepared, bodyOnly);
    this.notify(session, update, origin);
  }
  async applyAgent(
    leaseId: string,
    owner: number,
    request: AgentBoardRequest,
    signal?: AbortSignal
  ) {
    let commitAttempted = false;
    let alreadySaved = false;
    try {
      const { lease } = this.require(leaseId, owner, true);
      if (request.domain === "mindmap" && request.pageId !== lease.pageId)
        mindError("PAGE_MISMATCH", "请求页面与当前写入租约不一致", {
          path: "target",
          expected: lease.pageId,
          actual: request.pageId,
          retry: "refresh_context",
          suggestion: "重新获取当前白板目标，不要复用其他页的句柄。",
        });
      const batch = identifyAgentBatch(request);
      const contracts = await agentContracts();
      return await this.run(lease.key, batch.bytes, async () => {
        const { session } = this.require(leaseId, owner, true);
        await this.mergeReplica(session);
        signal?.throwIfAborted();
        let revision = this.journal.agentReceipt(lease.key, batch.prefix, batch.batchId);
        alreadySaved = revision !== undefined;
        if (revision === undefined) {
          for (const op of request.operations)
            if (op.kind === "delete" && op.beforeRevision !== session.value.revision)
              throw new Error("删除目标可能已变化，请重新读取");
          const doc = new Y.Doc({ gc: false });
          const candidate = new WhiteboardModel(doc);
          try {
            Y.applyUpdate(doc, session.value.state);
            const vector = Y.encodeStateVector(doc);
            try {
              await editAgentCandidate(candidate, request, batch.ids, contracts, {
                reference: contentId =>
                  ContentIdentityTable.reference(session.db, "content", contentId),
                resolve: entity => {
                  const id = ContentIdentityTable.resolve(session.db, entity);
                  if (id === null || entity.kind === "content") return id;
                  const tables: Partial<Record<typeof entity.kind, string>> = {
                    card: "cards",
                    article: "articles",
                    "project-item": "project_item",
                    "diary-moment": "diary_segments",
                  };
                  const table = tables[entity.kind];
                  if (!table) return null;
                  const row = session.db
                    .prepare(`SELECT content_id FROM ${table} WHERE id=?`)
                    .get(id) as { content_id: number | null } | undefined;
                  return row?.content_id ?? null;
                },
              });
              await candidate.validate(session.model);
            } catch (error) {
              if (request.domain !== "mindmap" || mindErrorDetails(error)) throw error;
              mindError(
                "CANDIDATE_VALIDATION_FAILED",
                error instanceof Error ? error.message : String(error),
                {
                  path: "operations",
                  suggestion:
                    "本批未提交。检查节点层级、契约、内容长度和文档容量；重新读取涉及的导图后修正。",
                  retry: "reread",
                }
              );
            }
            this.require(leaseId, owner, true);
            signal?.throwIfAborted();
            const state = Y.encodeStateAsUpdate(doc);
            if (state.byteLength > WHITEBOARD_LIMITS.documentBytes) throw new Error("白板文档超限");
            commitAttempted = true;
            this.commitCandidate(
              session,
              batch.batchId,
              Y.encodeStateAsUpdate(doc, vector),
              state,
              collectWhiteboardRelations(candidate, true).map(ref => ref.target)
            );
            revision = session.value.revision;
            alreadySaved = true;
          } finally {
            candidate.dispose();
            doc.destroy();
          }
        } else if (session.value.projectedRevision < revision) {
          this.project(session);
          this.notify(session);
        }
        return {
          ...this.receipt(session),
          operationRevision: revision,
          ids: Object.fromEntries(batch.ids),
        };
      });
    } catch (error) {
      if (request?.domain !== "mindmap" || mindErrorDetails(error)) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (commitAttempted || alreadySaved)
        mindError(alreadySaved ? "PROJECTION_PENDING" : "WRITE_OUTCOME_UNKNOWN", message, {
          commitStatus: alreadySaved ? "saved" : "unknown",
          retry: "same_request",
          suggestion:
            "保留原 requestId、preconditions 和 operations 原样重试，恢复已有回执或投影；不要重新创建节点。",
        });
      const reused = message.includes("同一请求"),
        expired = /会话.*(失效|无效|关闭)|租约/.test(message),
        forbidden = /只读|权限/.test(message),
        limit = /超限|预算|容量/.test(message);
      mindError(
        reused
          ? "REQUEST_ID_REUSED"
          : expired
            ? "TARGET_EXPIRED"
            : forbidden
              ? "CANVAS_NOT_WRITABLE"
              : limit
                ? "BATCH_LIMIT_EXCEEDED"
                : "BATCH_REJECTED",
        message,
        {
          path: reused ? "requestId" : expired || forbidden ? "target" : "operations",
          retry:
            reused || limit
              ? "fix_arguments"
              : expired
                ? "refresh_context"
                : forbidden
                  ? "request_permission"
                  : "reread",
          ...(limit
            ? {
                expected: WHITEBOARD_LIMITS,
                actual: { operationCount: request.operations?.length },
              }
            : {}),
          suggestion: reused
            ? "相同 requestId 只能重试完全相同的原请求；修改操作或读前提后使用新的 requestId。"
            : expired
              ? "重新打开目标白板并获取目标句柄，再读取导图。"
              : forbidden
                ? "确认当前白板具有编辑权限后再操作。"
                : limit
                  ? "按分支缩小批次或内容大小，修正后使用新的 requestId；本批没有写入。"
                  : "本批未写入。根据原始原因检查参数或重新读取受影响导图，修正后使用新的 requestId。",
        }
      );
    }
  }
  async flush(leaseId: string, owner: number): Promise<WhiteboardDocumentReceipt> {
    const { lease, session } = this.require(leaseId, owner);
    return this.run(lease.key, 0, async () => {
      await this.mergeReplica(session);
      this.project(session);
      this.notify(session);
      if (session.error) throw new Error(session.error);
      return this.receipt(session);
    });
  }
  snapshot(leaseId: string, owner: number): WhiteboardDocumentOpen {
    const { lease, session } = this.require(leaseId, owner);
    return {
      identity: {
        databaseName: session.value.databaseName,
        documentId: session.value.documentId,
        sourceId: session.value.sourceId,
        baselineId: session.value.baselineId,
        epoch: session.value.epoch,
      },
      leaseId,
      pageId: lease.pageId,
      state: Y.encodeStateAsUpdate(session.model.doc),
      ...this.receipt(session),
    };
  }
  async release(
    leaseId: string,
    owner: number,
    draftsDrained = false,
    confirmed?: DocumentProtocol
  ): Promise<void> {
    await this.flush(leaseId, owner);
    const { lease, session } = this.require(leaseId, owner);
    this.leases.delete(leaseId);
    this.evict(lease.key);
    if (
      draftsDrained &&
      !lease.seals.size &&
      !session.uncleanRelease &&
      !this.sessions.has(lease.key) &&
      (!session.shared || confirmed !== undefined) &&
      session.value.state.length >= reclaimThreshold
    ) {
      this.reclaims.schedule(session.db, session.value, session.shared ? confirmed : undefined);
    }
  }
  private evict(key: string): void {
    const session = this.sessions.get(key);
    if (
      session &&
      !this.pendingWrites.has(key) &&
      !session.error &&
      ![...this.leases.values()].some(lease => lease.key === key)
    ) {
      session.appendWorker?.dispose();
      session.model.dispose();
      session.model.doc.destroy();
      this.sessions.delete(key);
    }
  }
  holders(
    filter: { owner?: number; databaseName?: string } = {}
  ): { leaseId: string; owner: number; databaseName: string; scope: string }[] {
    return [...this.leases.values()].flatMap(lease => {
      const session = this.sessions.get(lease.key);
      if (!session) return [];
      if (filter.owner !== undefined && lease.owner !== filter.owner) return [];
      if (filter.databaseName && session.value.databaseName !== filter.databaseName) return [];
      return [
        {
          leaseId: lease.id,
          owner: lease.owner,
          databaseName: session.value.databaseName,
          scope: lease.key,
        },
      ];
    });
  }
  seal(leaseId: string, owner: number, requestId: string, sealed: boolean): void {
    const { lease } = this.require(leaseId, owner);
    if (sealed) lease.seals.add(requestId);
    else lease.seals.delete(requestId);
  }
  abandon(owner: number): void {
    for (const lease of [...this.leases.values()])
      if (lease.owner === owner) {
        const session = this.sessions.get(lease.key);
        if (session) session.uncleanRelease = true;
        this.leases.delete(lease.id);
        this.evict(lease.key);
      }
  }
  isActive(databaseName: string, documentId: string): boolean {
    return (
      [...this.sessions.values()].some(
        session =>
          session.value.databaseName === databaseName && session.value.documentId === documentId
      ) ||
      [...this.opening.keys()].some(key => {
        const identity = JSON.parse(key);
        return identity[0] === databaseName && identity[3] === documentId;
      })
    );
  }
  retire(databaseName: string, documentId: string): void {
    if (this.isActive(databaseName, documentId)) throw new Error("白板仍有活跃编辑，不能回收");
    const repo = this.repository(databaseName),
      stored = repo.read(documentId);
    if (!stored) return;
    const saved = this.journal.load(journalKey(stored));
    if (saved && (saved.hash !== stored.hash || saved.revision !== stored.revision))
      throw new Error("白板主库与日志不一致，不能回收");
    repo.db.transaction(() => {
      repo.retire(documentId);
      this.journal.retire(stored);
    })();
  }
  async flushDatabase(databaseName: string): Promise<void> {
    const repo = this.repository(databaseName);
    const rows = repo.db.prepare("SELECT document_id FROM whiteboard_documents").all() as {
      document_id: string;
    }[];
    for (const row of rows) {
      await this.flushDocument(databaseName, row.document_id);
    }
  }
  async flushDocument(databaseName: string, documentId: string): Promise<void> {
    const repo = this.repository(databaseName),
      stored = repo.read(documentId);
    if (!stored) throw new Error("白板文档已不存在");
    const key = journalKey(stored);
    await this.run(key, 0, async () => {
      let session = this.sessions.get(key);
      if (!session) {
        let pending = this.opening.get(key);
        if (!pending) {
          pending = this.restore(repo, stored);
          this.opening.set(key, pending);
        }
        try {
          session = await pending;
        } finally {
          if (this.opening.get(key) === pending) this.opening.delete(key);
        }
      }
      await this.mergeReplica(session);
      this.project(session);
      if (session.error) throw new Error(session.error);
      this.evict(key);
    });
  }
  async releaseDatabase(databaseName: string, owner?: number): Promise<void> {
    for (const view of this.holders({ databaseName, owner }))
      await this.release(view.leaseId, view.owner);
    for (const [key, session] of this.sessions)
      if (
        session.value.databaseName === databaseName &&
        ![...this.leases.values()].some(lease => lease.key === key)
      ) {
        await this.mergeReplica(session);
        this.project(session);
        if (session.error) throw new Error(session.error);
        this.evict(key);
      }
  }
  /** 资料库文件被整体替换前调用：先排空关库流程已完成，这里只释放旧库的内存会话与本机日志。 */
  releaseLibrary(databaseName: string): number {
    const owned = [...this.sessions].filter(
      ([, session]) => session.value.databaseName === databaseName
    );
    if (owned.some(([key]) => [...this.leases.values()].some(lease => lease.key === key)))
      throw new Error("白板仍在编辑，不能替换资料库");
    if (owned.some(([key]) => this.pendingWrites.has(key) || this.opening.has(key)))
      throw new Error("白板仍在保存，不能替换资料库");
    const released = this.journal.releaseLibrary(databaseName);
    for (const [key, session] of owned) {
      session.appendWorker?.dispose();
      session.model.dispose();
      session.model.doc.destroy();
      this.sessions.delete(key);
    }
    return released;
  }
  detach(leaseId: string, owner: number): void {
    const lease = this.leases.get(leaseId);
    if (!lease || lease.owner !== owner) return;
    const session = this.sessions.get(lease.key);
    if (session) session.uncleanRelease = true;
    this.leases.delete(leaseId);
    this.evict(lease.key);
  }
  dispose(): void {
    this.reclaims.clear();
    for (const session of this.sessions.values()) {
      session.appendWorker?.dispose();
      session.model.dispose();
      session.model.doc.destroy();
    }
    this.sessions.clear();
    this.leases.clear();
  }
}
