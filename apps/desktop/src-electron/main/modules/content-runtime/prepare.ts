import type { ContentDatabase, ContentSessionRuntime } from ".";
import { scheduleIdleClose } from "./removal";
import { prepareContentHistory } from "./prepare-history";
import databaseModule from "../database";

export type ContentPreparationResult =
  | {
      status: "prepared";
      contentId: number;
      documentId: string;
      revision: string;
      stateHash: string;
      pending: boolean;
    }
  | { status: "deleted" | "shared" | "pending"; contentId: number };

export interface ContentPreparationOptions {
  after?: number;
  limit?: number;
  check?: () => void;
  pendingOnly?: boolean;
  includeUnprepared?: boolean;
}

/** 返回本轮已保存的检查点；异步保存期间的新输入仍属于下一轮。 */
export async function prepareContent(
  runtime: ContentSessionRuntime,
  binding: ContentDatabase,
  contentId: number,
  checkScope?: () => void
): Promise<ContentPreparationResult> {
  if (!Number.isSafeInteger(contentId) || contentId <= 0) throw new Error("内容 ID 不合法");
  const { db, name } = binding;
  if (db.inTransaction) throw new Error("正文准备不能在业务事务内执行");
  const active = runtime.lifecycle.guard({ databaseName: name });
  const check = () => {
    checkScope?.();
    runtime.databaseForEvent(binding);
    active();
  };
  check();
  const repository = runtime.storage.source(db, name, contentId);
  const original = repository.head();
  if (!original) return { status: "deleted", contentId };
  if (repository.shared()) return { status: "shared", contentId };
  repository.checkpoint();
  let session = runtime.findContent(name.replace(/\.db$/, ""), contentId);
  const assertCurrent = () => {
    check();
    const latest = repository.head();
    const source = session?.info.source;
    if (
      !latest ||
      latest.createdAt !== original.createdAt ||
      (original.documentId && latest.documentId !== original.documentId) ||
      (original.librarySourceId && latest.librarySourceId !== original.librarySourceId)
    )
      throw new Error("正文准备期间来源已变化，原输入已保留");
    if (
      session &&
      (!source ||
        source.contentCreatedAt !== latest.createdAt ||
        (source.librarySourceId && source.librarySourceId !== latest.librarySourceId) ||
        (source.contentDocumentId && source.contentDocumentId !== latest.documentId))
    )
      throw new Error("正文缓存对应旧来源，原输入及待处理意图已保留");
    if (
      session &&
      (runtime.activeSession(session.info.id) !== session ||
        session.info.frozen ||
        session.info.leaving ||
        runtime.draining.has(session))
    )
      throw new Error("正文会话正在关闭或已更换，原输入已保留");
  };
  const borrowed = Boolean(session);
  try {
    if (!session) {
      const opened = await runtime.open(binding, { contentId });
      check();
      if (opened.mode !== "local" || repository.shared()) return { status: "shared", contentId };
      session = runtime.requireSession(opened.documentId);
    }
    if (
      session.info.mode !== "local" ||
      session.info.frozen ||
      session.info.leaving ||
      runtime.draining.has(session)
    )
      return { status: "pending", contentId };
    assertCurrent();
    if (repository.shared()) return { status: "shared", contentId };
    await runtime.project(session, assertCurrent);
    assertCurrent();
    if (repository.shared()) return { status: "shared", contentId };
    const head = repository.head();
    const checkpoint = repository.checkpoint();
    if (
      !head?.documentId ||
      !head.revision ||
      !checkpoint ||
      checkpoint.projectionRevision !== head.revision ||
      repository.pendingIntents().length
    )
      return { status: "pending", contentId };
    const historyPrepared = prepareContentHistory(
      runtime,
      db,
      session,
      head.documentId,
      contentId,
      checkpoint
    );
    return {
      status: "prepared",
      contentId,
      documentId: head.documentId,
      revision: head.revision,
      stateHash: checkpoint.hash,
      pending: Boolean(
        !historyPrepared ||
        session.projectionDirty ||
        session.cacheWriteFailed ||
        runtime.contentState.hasPendingDrafts(session.info.id)
      ),
    };
  } finally {
    if (session && !borrowed) scheduleIdleClose(runtime, session, check);
  }
}

export async function prepareContentPage(
  runtime: ContentSessionRuntime,
  binding: ContentDatabase,
  options: ContentPreparationOptions = {}
) {
  const after = options.after ?? 0;
  const limit = options.limit ?? 16;
  if (!Number.isSafeInteger(after) || after < 0) throw new Error("正文准备游标不合法");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64)
    throw new Error("正文准备批次超过预算");
  const active = runtime.lifecycle.guard({ databaseName: binding.name });
  const check = () => {
    options.check?.();
    runtime.databaseForEvent(binding);
    active();
  };
  check();
  if (binding.db.inTransaction) throw new Error("正文准备不能在业务事务内执行");
  const rows = binding.db
    .prepare(
      options.pendingOnly && options.includeUnprepared
        ? `SELECT content_id AS id FROM (
            SELECT content_id FROM content_document_intents
            UNION SELECT d.content_id FROM content_documents d LEFT JOIN content_document_states s ON s.content_id=d.content_id
              WHERE d.state_established=0 AND s.content_id IS NULL
            UNION SELECT s.content_id FROM content_document_states s LEFT JOIN content_document_history_receipts h USING(content_id)
              WHERE h.state_hash IS NOT s.state_hash
            UNION SELECT d.content_id FROM content_documents d JOIN content_history_versions v USING(document_id)
              WHERE json_extract(v.metadata,'$.kind')='edit' AND json_extract(v.metadata,'$.sealed') IS NOT 1
            ${databaseModule.replicaIncludes(binding.name, "content_history_resources") ? "UNION SELECT d.content_id FROM content_documents d JOIN content_history_versions v USING(document_id) LEFT JOIN content_history_resources r ON r.version_id=v.id WHERE r.version_id IS NULL" : ""}
          ) WHERE content_id>? ORDER BY content_id LIMIT ?`
        : options.pendingOnly
          ? "SELECT DISTINCT content_id AS id FROM content_document_intents WHERE content_id>? ORDER BY content_id LIMIT ?"
          : "SELECT id FROM contents WHERE id>? ORDER BY id LIMIT ?"
    )
    .all(after, limit + 1) as { id: number }[];
  const results: (
    | ContentPreparationResult
    | { status: "failed"; contentId: number; error: string }
  )[] = [];
  for (const { id } of rows.slice(0, limit)) {
    check();
    try {
      results.push(await prepareContent(runtime, binding, id, check));
    } catch (error) {
      check();
      results.push({
        status: "failed",
        contentId: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return {
    results,
    after: results.at(-1)?.contentId ?? after,
    hasMore: rows.length > limit,
  };
}

/** 持久意图才是重启后的任务来源；内存只保留分页位置和当前在途任务。 */
export class PendingContentPreparation {
  private readonly cursors = new WeakMap<ContentDatabase["db"], number>();
  private nextLibrary = 0;
  private task?: ReturnType<typeof prepareContentPage>;

  constructor(private readonly runtime: ContentSessionRuntime) {}

  flush(
    databases: ReadonlyMap<string, ContentDatabase["db"]>,
    includeUnprepared: (name: string) => boolean = () => false
  ) {
    if (this.task) return this.task;
    const libraries = [...databases].filter(([, db]) => db.open && !db.inTransaction);
    if (!libraries.length) return Promise.resolve(undefined);
    const library = libraries[this.nextLibrary % libraries.length];
    this.nextLibrary = (this.nextLibrary + 1) % libraries.length;
    const [name, db] = library;
    const task = this.runtime
      .prepareContentPage(
        { db, name },
        {
          pendingOnly: true,
          includeUnprepared: includeUnprepared(name),
          after: this.cursors.get(db),
          limit: 8,
        }
      )
      .then(page => {
        this.cursors.set(db, page.hasMore ? page.after : 0);
        return page;
      })
      .finally(() => {
        this.task = undefined;
      });
    this.task = task;
    return task;
  }
}
