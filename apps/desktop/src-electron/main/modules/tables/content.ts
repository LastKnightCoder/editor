import { asynchronousDatabaseCommand } from "../database-command";
import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { releaseContentDeferred } from "./content-release";
import { ContentIdentityTable } from "./content-identity";
import { getContentLength } from "@/utils/helper.ts";
import { IContent, ICreateContent, IUpdateContent } from "@/types";
import { Descendant } from "slate";
import { basename } from "node:path";

import Operation from "./operation";
import { readContentImportOrigin } from "./content-import-origin";
import { assertContentIsLocal, findCollaborationBinding } from "../collaboration-guard";
import { emitContentWritten } from "../content-events";
import {
  contentSession,
  contentRevision,
  patchSessionNodes,
  readLocalSessionContent,
} from "../collaboration/content-sessions";
import {
  nodeText,
  patchParagraph,
  type NodeAttributePatcher,
  type TextPatcher,
  type ParagraphPatcher,
  type PatchNode,
} from "../content-node-patches";
import { type ContentNode } from "@tau/collaboration";
import { createTaskIdPatcher } from "@tau/editor/extensions/list/task-ids";
import { ensureNewContentTaskIds } from "@/utils/content-task-ids";
import { getNextTaskEntityId } from "./module-entity-id";
import { ContentDocumentTable } from "./content-document";
import { bindContentReplacement } from "./content-replacement";
import { NODE_CONTRACT_PROPERTY } from "@tau/db-schema/content-contracts";
import { isSupportedContentStorageVersion } from "@tau/db-schema";
import { ContentCreation } from "../content-ownership/content-creation";
import { readContractDictionaries, readContractDictionary } from "../content-contract-store";
import type { SqliteRow } from "../../types/table";

/** 数据表与白板页引用归零后的回收宽限期。 */
export const CONTENT_RELEASE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export default class ContentTable {
  static ensureTaskIds(db: Database.Database, contentId: number): number {
    const session = contentSession(db, contentId);
    if (
      session?.info.frozen ||
      session?.info.leaving ||
      (session && session.info.status !== "active")
    )
      return 0;
    if (session && session.doc.getMap("meta").get("version") !== 2) return 0;
    if (session && session.info.mode !== "local" && session.info.role !== "owner") return 0;
    return this.patchNodes(db, contentId, createTaskIdPatcher(), { silent: !session });
  }
  static getListenEvents() {
    return {
      "content:update": asynchronousDatabaseCommand(this.writeContent.bind(this)),
      "content:create": this.createContent.bind(this),
      "content:create-pending": this.createPendingContent.bind(this),
      "content:get-by-id": asynchronousDatabaseCommand(this.readContent.bind(this)),
      "content:delete": this.deleteContent.bind(this),
      "content:delete-safety": this.deleteSafety.bind(this),
      "content:increment-ref-count": this.incrementRefCount.bind(this),
      "content:decrement-ref-count": this.decrementRefCount.bind(this),
    };
  }
  static parseContent(content: SqliteRow): IContent {
    return {
      id: content.id as number,
      createTime: content.create_time as number,
      updateTime: content.update_time as number,
      content: JSON.parse(content.content as string),
      count: content.count as number,
      refCount: content.ref_count as number,
      ...(content.contracts
        ? {
            contracts: JSON.parse(content.contracts as string),
            revision: content.revision as string,
          }
        : {}),
    };
  }

  static deleteSafety(db: Database.Database, contentIds: number[]) {
    if (
      !Array.isArray(contentIds) ||
      contentIds.length > 50_000 ||
      contentIds.some(id => !Number.isSafeInteger(id) || id <= 0)
    )
      throw new Error("正文范围无效");
    return {
      collaborativeContentIds: [...new Set(contentIds)].filter(id =>
        findCollaborationBinding(db, id)
      ),
    };
  }

  /** 渲染端读取正文：不合格的正文先自愈（备份原文、补身份与契约）再返回，读到的总能编辑与写回 */
  static async readContent(db: Database.Database, contentId: number): Promise<IContent | null> {
    if (!findCollaborationBinding(db, contentId)) {
      const { repairContentForOpen } = await import("../content-repair");
      await repairContentForOpen(db, basename(db.name, ".db"), contentId, () => db.open);
    }
    return this.getContentById(db, contentId);
  }

  static getContentById(db: Database.Database, contentId: number | bigint): IContent | null {
    const stmt = db.prepare("SELECT * FROM content_snapshots WHERE id = ?");
    const content = stmt.get(contentId) as SqliteRow | undefined;
    if (!content) {
      return null;
    }
    const stored = ContentDocumentTable.read(db, Number(contentId));
    const parsed = {
      ...this.parseContent(content),
      importOrigin: readContentImportOrigin(db, Number(contentId)),
      ...(stored ? { revision: stored.revision, contracts: stored.contracts } : {}),
    };
    const session = contentSession(db, Number(contentId));
    return session?.doc.getMap("meta").get("version") === 2
      ? {
          ...parsed,
          content: readLocalSessionContent(session).content as Descendant[],
          revision: contentRevision(session),
          ...(session.doc.getMap("meta").get("version") === 2
            ? {
                contracts: session.doc
                  .getMap("node-tree:contracts")
                  .toJSON() as import("@tau/db-schema/content-contracts").ContentContractDictionary,
              }
            : {}),
        }
      : parsed;
  }

  static getAllContents(db: Database.Database): IContent[] {
    const stmt = db.prepare(
      "SELECT c.*,d.contract_ids,d.revision FROM content_snapshots c LEFT JOIN content_documents d ON d.content_id=c.id ORDER BY c.create_time DESC"
    );
    const contents = stmt.all() as SqliteRow[];
    return this.parseContents(db, contents);
  }

  static getContentByIds(db: Database.Database, contentIds: number[]): IContent[] {
    if (contentIds.length === 0) return [];

    const placeholders = contentIds.map(() => "?").join(",");
    const stmt = db.prepare(
      `SELECT c.*,d.contract_ids,d.revision FROM content_snapshots c LEFT JOIN content_documents d ON d.content_id=c.id WHERE c.id IN (${placeholders})`
    );
    const contents = stmt.all(contentIds) as SqliteRow[];
    return this.parseContents(db, contents);
  }

  private static parseContents(db: Database.Database, rows: SqliteRow[]): IContent[] {
    const dictionaries = readContractDictionaries(
      db,
      rows.map(row => (row.contract_ids as string | null) ?? "[]")
    );
    return rows.map((row, index) =>
      this.parseContent({
        ...row,
        ...(row.contract_ids ? { contracts: JSON.stringify(dictionaries[index]) } : {}),
      })
    );
  }

  static createContent(db: Database.Database, contentData: Partial<ICreateContent>): number {
    return this.creation(db).create(contentData);
  }

  static createOwnedContent<T>(
    db: Database.Database,
    contentData: Partial<ICreateContent>,
    insertOwner: (contentId: number) => T
  ): T {
    return this.creation(db).createOwned(contentData, insertOwner);
  }

  /** 正文与契约在同一次读取中取得，调用方只消费转换后的文本。 */
  static async readText(
    db: Database.Database,
    contentId: number,
    title = "",
    whole = false,
    sections = true,
    signal?: AbortSignal
  ): Promise<import("../index-content-protocol").IndexContentResult> {
    if (signal?.aborted) throw new Error("正文转换已结束");
    const document = db
      .prepare(
        "SELECT c.content, d.contract_ids, d.format_version FROM content_snapshots c LEFT JOIN content_documents d ON d.content_id=c.id WHERE c.id=?"
      )
      .get(contentId) as
      | { content: string; contract_ids: string | null; format_version: number | null }
      | undefined;
    if (!document) return { content: "", sections: sections ? [] : undefined };
    if (
      document.format_version !== null &&
      !isSupportedContentStorageVersion(document.format_version)
    )
      throw new Error("正文数据格式不兼容");
    const session = contentSession(db, contentId);
    const active = session?.doc.getMap("meta").get("version") === 2;
    const raw = active
      ? JSON.stringify(readLocalSessionContent(session).content)
      : document.content;
    const contracts = active
      ? (session.doc
          .getMap("node-tree:contracts")
          .toJSON() as import("@tau/db-schema/content-contracts").ContentContractDictionary)
      : document.contract_ids
        ? readContractDictionary(db, document.contract_ids)
        : undefined;
    const { prepareContentNodes } = await import("../../services/content-conversion");
    return prepareContentNodes(raw, title, whole, contracts, sections, signal);
  }

  /** 以待回收状态创建正文（ref_count 0 + 登记待回收），首次保存进表时由差集 retain（D-136） */
  static createPendingContent(db: Database.Database, contentData: Partial<ICreateContent>): number {
    return this.creation(db).createPending(contentData);
  }

  private static creation(db: Database.Database): ContentCreation {
    return new ContentCreation(
      {
        transaction: apply => db.transaction(apply)(),
        insertContent: (body, refCount) => this.insertContent(db, body, refCount),
        registerPendingRelease: id => {
          db.prepare(
            "INSERT INTO content_pending_releases (content_id, released_at) VALUES (?, ?)"
          ).run(id, Date.now());
        },
        notifyCreated: id => emitContentWritten(db, id, "create"),
      },
      randomUUID
    );
  }

  private static insertContent(
    db: Database.Database,
    { content, contracts }: Pick<ICreateContent, "content" | "contracts">,
    initialRefCount: 0 | 1
  ): number {
    ensureNewContentTaskIds(content);
    const count = getContentLength(content);
    const now = Date.now();
    const id = getNextTaskEntityId(db, "contents");
    db.prepare(
      "INSERT INTO contents (id,create_time,update_time,content,count,ref_count) VALUES (?,?,?,?,?,?)"
    ).run(id, now, now, JSON.stringify(content), count, initialRefCount);
    if (contracts) {
      ContentIdentityTable.establishBaseline(db);
      ContentDocumentTable.commit(
        db,
        id,
        { documentId: randomUUID(), content: content as ContentNode[], contracts },
        { installDocument: true, count }
      );
    }
    Operation.insertOperation(db, "content", "insert", id, now);
    return id;
  }

  static async writeContent(
    db: Database.Database,
    contentId: number,
    value: Partial<IUpdateContent> & { content: Descendant[]; expectedRevision?: string },
    ctx: CommandContext = fallbackCommandContext
  ): Promise<IContent | null> {
    const activeWrite = bindContentReplacement(db, ctx).replace(contentId, value);
    if (activeWrite) await activeWrite;
    return this.getContentById(db, contentId);
  }

  static updateContent(
    db: Database.Database,
    contentId: number,
    contentData: Partial<IUpdateContent> & { content: Descendant[]; expectedRevision?: string },
    ctx: CommandContext = fallbackCommandContext
  ): IContent | null {
    bindContentReplacement(db, ctx).replaceCold(contentId, contentData);
    return this.getContentById(db, contentId);
  }

  /**
   * 就地修改正文（勾选、补身份、改写 `#项目` 文字等），不整篇替换；返回改动的元素 / 文本段数，
   * 正文不存在为 0。patcher 看元素属性；text 看每段同格式的连续文字，返回改后的文字。
   * 有编辑会话时在会话文档上做增量修改（文字只删改差异的一段），由会话投影落库；否则改 JSON 后写库。
   *
   * silent 仅维护关闭正文的身份，不改时间及操作记录，通知视图刷新但不发写入事件。
   * canonical 元信息不计用户操作；有视图编辑时暂缓文字规范化，实际改文字仍重算字数并发事件。
   */
  static patchNodes(
    db: Database.Database,
    contentId: number,
    patcher: NodeAttributePatcher,
    options: {
      silent?: boolean;
      canonical?: boolean;
      text?: TextPatcher;
      paragraph?: ParagraphPatcher;
    } = {},
    ctx: CommandContext = fallbackCommandContext
  ): number {
    const session = contentSession(db, contentId);
    if (options.canonical && session?.info.mode !== "local" && session?.info.role === "editor")
      return 0;
    if (session) {
      const editing =
        options.canonical &&
        [...session.awareness.getStates().values()].some(state => state.activity === "editing");
      return options.silent
        ? 0
        : patchSessionNodes(
            session,
            patcher,
            options.text,
            editing ? undefined : options.paragraph
          );
    }
    if (options.silent) {
      if (findCollaborationBinding(db, contentId)) return 0;
    } else assertContentIsLocal(db, contentId);

    const row = db.prepare("SELECT content FROM content_snapshots WHERE id = ?").get(contentId) as
      | { content: string }
      | undefined;
    if (!row) return 0;
    const content = JSON.parse(row.content) as Descendant[];
    const stored = ContentDocumentTable.read(db, contentId);
    let patched = 0;
    let textChanged = false;
    const walk = (node: PatchNode, parent: Record<string, unknown>, index: number) => {
      const leaf = node as { text?: unknown };
      // 文本叶子也带 type（formatted），与会话路径一致：叶子只交给文本补丁
      if (typeof leaf.text === "string") {
        const next = options.text?.(leaf.text);
        if (next != null && next !== leaf.text) {
          leaf.text = next;
          textChanged = true;
          patched++;
        }
        return;
      }
      const patch = patcher(node as unknown as Record<string, unknown>, {
        get firstText() {
          return nodeText(node.children?.[0]);
        },
      });
      if (patch) {
        if (stored) {
          const data = node as unknown as ContentNode;
          const contractId = data[NODE_CONTRACT_PROPERTY];
          const contract =
            typeof contractId === "string" ? stored.contracts[contractId] : undefined;
          if (!contract) throw new Error("正文节点契约缺失");
          if (
            ["children", "collabId", "text", NODE_CONTRACT_PROPERTY, ...contract.textFields].some(
              key => Object.hasOwn(patch, key)
            ) ||
            (Object.hasOwn(patch, "type") && patch.type !== data.type)
          )
            throw new Error("节点身份、结构或文本字段不能通过属性补丁改写");
        }
        Object.assign(node, patch);
        patched++;
      }
      node.children?.forEach((child, childIndex) =>
        walk(child, node as unknown as Record<string, unknown>, childIndex)
      );
      if (node.type === "paragraph" && options.paragraph) {
        const changed = patchParagraph(node, options.paragraph(nodeText(node), parent, index));
        textChanged ||= changed > 0;
        patched += changed;
      }
    };
    content.forEach((node, index) => walk(node as PatchNode, {}, index));
    if (patched === 0) return 0;

    if (stored) {
      db.transaction(() => {
        const previous = db
          .prepare("SELECT update_time FROM content_snapshots WHERE id=?")
          .get(contentId) as { update_time: number };
        ContentDocumentTable.commit(
          db,
          contentId,
          { ...stored, content: content as ContentNode[] },
          {
            expectedRevision: stored.revision,
            count: getContentLength(content),
            history:
              options.silent || (options.canonical && !textChanged)
                ? undefined
                : { actorId: "local", actorName: "本机", source: "正文写入" },
          }
        );
        if (options.silent || (options.canonical && !textChanged))
          db.prepare("UPDATE contents SET update_time=? WHERE id=?").run(
            previous.update_time,
            contentId
          );
        else Operation.insertOperation(db, "content", "update", contentId, Date.now());
      })();
      ctx.broadcastAll("content:updated", { databaseName: basename(db.name), contentId });
      if (!options.silent) emitContentWritten(db, contentId, "update");
      return patched;
    }

    if (options.silent || (options.canonical && !textChanged)) {
      db.prepare("UPDATE contents SET content = ? WHERE id = ?").run(
        JSON.stringify(content),
        contentId
      );
      ctx.broadcastAll("content:updated", { databaseName: basename(db.name), contentId });
      if (!options.silent) emitContentWritten(db, contentId, "update");
      return patched;
    }
    const now = Date.now();
    db.prepare("UPDATE contents SET update_time = ?, content = ?, count = ? WHERE id = ?").run(
      now,
      JSON.stringify(content),
      getContentLength(content),
      contentId
    );
    Operation.insertOperation(db, "content", "update", contentId, now);
    ctx.broadcastAll("content:updated", { databaseName: basename(db.name), contentId });
    emitContentWritten(db, contentId, "update");
    return patched;
  }

  /** 只释放持有；引用归零后保留正文及关联数据，不执行物理删除。 */
  static deleteContent(db: Database.Database, contentId: number): number {
    assertContentIsLocal(db, contentId);
    db.transaction(() => this.releaseDeferred(db, contentId))();
    return 0;
  }

  static incrementRefCount(db: Database.Database, contentId: number): void {
    this.retain(db, contentId);
  }

  static decrementRefCount(db: Database.Database, contentId: number): void {
    const stmt = db.prepare(
      "UPDATE contents SET ref_count = ref_count - 1 WHERE id = ? AND ref_count > 0"
    );
    stmt.run(contentId);
  }

  /** 重新引用并撤销待释放登记。 */
  static retain(db: Database.Database, contentId: number): void {
    db.prepare("UPDATE contents SET ref_count = ref_count + 1 WHERE id = ?").run(contentId);
    db.prepare("DELETE FROM content_pending_releases WHERE content_id = ?").run(contentId);
  }

  /** 延迟释放：引用减 1（不低于 0），归零只登记待回收不删正文；已登记则保留更早的 released_at */
  static releaseDeferred = releaseContentDeferred;

  static searchContentByText(db: Database.Database, text: string, limit = 100): IContent[] {
    const stmt = db.prepare(
      `SELECT * FROM content_snapshots WHERE content LIKE ? ORDER BY update_time DESC LIMIT ?`
    );
    const contents = stmt.all(`%${text}%`, limit) as SqliteRow[];
    return contents.map(content => this.parseContent(content));
  }

  static getTotalCount(db: Database.Database): number {
    const stmt = db.prepare("SELECT COUNT(*) as count FROM content_snapshots");
    const result = stmt.get() as { count: number };
    return result.count;
  }

  static getStatistics(db: Database.Database): {
    totalCount: number;
    totalCharacters: number;
  } {
    const countStmt = db.prepare("SELECT COUNT(*) as count FROM content_snapshots");
    const totalCountResult = countStmt.get() as { count: number };

    const charsStmt = db.prepare("SELECT SUM(count) as totalChars FROM content_snapshots");
    const totalCharsResult = charsStmt.get() as { totalChars: number };

    return {
      totalCount: totalCountResult.count || 0,
      totalCharacters: totalCharsResult.totalChars || 0,
    };
  }
}
