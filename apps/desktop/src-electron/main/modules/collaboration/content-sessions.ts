import { mapNodeResources } from "@tau/db-schema/content-resources";
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import isEqual from "lodash/isEqual";
import * as Y from "yjs";
import {
  replaceText,
  applyContentTitleIntents,
  NODE_DOCUMENT_VERSION,
  ASSET_PREFIX,
  isLocalAssetReference,
  NODE_DOCUMENT_MAX_BYTES,
  NodeTree,
  readNodeDocument,
  type ContentNode,
} from "@tau/collaboration";
import type { RuntimeSession } from "./types";
import { applySegmentEdits } from "@/entity/text-edits";
import type { NodeAttributePatcher, TextPatcher, ParagraphPatcher } from "../content-node-patches";
export { minimalTextEdit } from "@/entity/text-edits";
import { minimalTextEdit } from "@/entity/text-edits";
import { nodeText } from "../content-node-patches";
import { ContentIdentityTable } from "../tables/content-identity";
import { findCollaborationBinding } from "../collaboration-guard";
import { isSupportedContentStorageVersion } from "@tau/db-schema";
import { ContentDocumentStateTable } from "../tables/content-document-state";
import { ContentDocumentIntents } from "../tables/content-document-intents";
export type { NodeAttributePatcher, TextPatcher } from "../content-node-patches";

const sessions = new Map<Database.Database, Map<number, RuntimeSession>>();

export function registerContentSession(
  db: Database.Database,
  contentId: number,
  session: RuntimeSession
) {
  const entries = sessions.get(db) ?? new Map<number, RuntimeSession>();
  entries.set(contentId, session);
  sessions.set(db, entries);
}

export function unregisterContentSession(session: RuntimeSession) {
  for (const [db, entries] of sessions) {
    for (const [id, value] of entries) if (value === session) entries.delete(id);
    if (!entries.size) sessions.delete(db);
  }
}

export function contentSession(db: Database.Database, contentId: number) {
  const session = sessions.get(db)?.get(contentId);
  if (!session) return;
  const row = db.prepare("SELECT create_time FROM content_snapshots WHERE id=?").get(contentId) as
    | { create_time: number }
    | undefined;
  const binding = findCollaborationBinding(db, contentId);
  const matches =
    session.info.mode === "local"
      ? !binding
      : Boolean(
          binding &&
          binding.document_id === session.info.id &&
          binding.server_url === session.info.serverUrl
        );
  const source = session.info.source;
  let identityMatches =
    !source?.librarySourceId ||
    source.librarySourceId === ContentIdentityTable.library(db)?.sourceId;
  if (identityMatches && source?.contentDocumentId) {
    const document = db
      .prepare("SELECT document_id,format_version FROM content_documents WHERE content_id=?")
      .get(contentId) as { document_id: string; format_version: number } | undefined;
    if (document && !isSupportedContentStorageVersion(document.format_version))
      throw new Error("正文数据格式不兼容");
    identityMatches = source.contentDocumentId === document?.document_id;
  }
  if (
    !row ||
    !source ||
    row.create_time !== source.contentCreatedAt ||
    !matches ||
    !identityMatches
  ) {
    sessions.get(db)?.delete(contentId);
    return;
  }
  return session;
}

export function contentRevision(session: Pick<RuntimeSession, "doc">) {
  return createHash("sha256").update(Y.encodeStateAsUpdate(session.doc)).digest("hex");
}

export function readSessionContent(session: RuntimeSession) {
  return readNodeDocument(session.doc);
}

/** 正文读取优先返回本机资源路径；未就绪的附件保留引用，不阻断整篇正文。 */
export function readLocalSessionContent(session: RuntimeSession) {
  const value = readSessionContent(session);
  const contracts = session.doc
    .getMap("node-tree:contracts")
    .toJSON() as import("@tau/db-schema/content-contracts").ContentContractDictionary;
  const visit = (node: ContentNode): ContentNode => {
    if (!node.children) return node;
    const definition = contracts[String(node.tauContract)];
    return {
      ...mapNodeResources(node, definition?.resources, reference => {
        if (!isLocalAssetReference(reference) && !reference.startsWith(ASSET_PREFIX))
          return reference;
        try {
          const owned =
            session.info.mode !== "local" && session.info.role === "owner"
              ? session.assets?.ownerImageReference(session.info.id, reference)
              : undefined;
          return owned || session.assets?.resolveLocalFile(reference, session.info.id) || reference;
        } catch {
          // 附件解析失败只影响该附件，原引用保留以便资源恢复后重新加载。
          return reference;
        }
      }),
      children: node.children.map(visit),
    };
  };
  return { ...value, content: value.content.map(visit) };
}

function patchNodeSession(
  session: RuntimeSession,
  patcher: NodeAttributePatcher,
  textPatcher?: TextPatcher,
  paragraphPatcher?: ParagraphPatcher
): number {
  const candidate = new Y.Doc({ gc: false });
  Y.applyUpdate(candidate, Y.encodeStateAsUpdate(session.doc));
  const before = Y.encodeStateVector(candidate);
  const tree = new NodeTree(candidate);
  const origin = "content-patch";
  let patched = 0;
  const segmentsOf = (id: string) => {
    const segments: Array<{
      text: string;
      write: (index: number, remove: number, insert: string) => void;
    }> = [];
    let offset = 0;
    for (const span of tree.spans(id)) {
      const start = offset;
      offset += span.length;
      if (typeof span.value === "string") {
        segments.push({
          text: span.value,
          write: (index, remove, insert) => {
            if (remove) tree.deleteText(id, start + index, remove, origin);
            if (insert) tree.insertText(id, start + index, insert, origin, span.attributes);
          },
        });
      } else segments.push(...segmentsOf(span.value.node));
    }
    return segments;
  };
  const walk = (id: string, parent: Record<string, unknown>, childIndex: number) => {
    const node = tree.nodeSnapshot(id);
    const { children, collabId, ...attributes } = node;
    const patch = patcher(attributes, {
      identityKey: `node:${id}`,
      firstText: nodeText(children?.find(child => Array.isArray(child.children))),
    });
    if (
      patch &&
      Object.entries(patch).some(
        ([key, value]) => JSON.stringify(attributes[key]) !== JSON.stringify(value)
      )
    ) {
      tree.setProperties(id, patch, origin);
      patched++;
    }
    let index = 0;
    const edits: Array<() => void> = [];
    let offset = 0;
    for (const span of tree.spans(id)) {
      const start = offset;
      offset += span.length;
      if (typeof span.value !== "string") {
        walk(span.value.node, attributes, index++);
        continue;
      }
      const next = textPatcher?.(span.value);
      const edit = next == null ? null : minimalTextEdit(span.value, next);
      if (edit)
        edits.push(() => {
          if (edit.remove) tree.deleteText(id, start + edit.index, edit.remove, origin);
          if (edit.insert)
            tree.insertText(id, start + edit.index, edit.insert, origin, span.attributes);
          patched++;
        });
    }
    edits.reverse().forEach(write => write());
    if (node.type === "paragraph" && paragraphPatcher) {
      const segments = segmentsOf(id);
      patched += applySegmentEdits(
        segments,
        paragraphPatcher(segments.map(segment => segment.text).join(""), parent, childIndex)
      );
    }
  };
  try {
    candidate.transact(() => {
      let index = 0;
      for (const span of tree.spans(null))
        if (typeof span.value !== "string") walk(span.value.node, {}, index++);
    }, origin);
    if (patched) {
      if (Y.encodeStateAsUpdate(candidate).byteLength > NODE_DOCUMENT_MAX_BYTES)
        throw new Error("正文超过容量限制");
      if (!session.persistNodeUpdate) throw new Error("正文持久化服务尚未就绪");
      const update = Y.encodeStateAsUpdate(candidate, before);
      session.retainNodeState?.(candidate);
      session.persistNodeUpdate(update, candidate);
      Y.applyUpdate(session.doc, update, "renderer-persisted");
    }
    return patched;
  } finally {
    tree.dispose();
    candidate.destroy();
  }
}

function assertSessionWritable(session: RuntimeSession) {
  if (session.info.frozen || session.info.leaving || session.info.status !== "active")
    throw new Error("CONTENT_SESSION_LOCKED: 内容正在切换或已停止协作");
}

/**
 * 在会话文档上就地修改（一次事务，CRDT 增量操作），与正在进行的编辑合并；
 * 返回改动的元素 / 文本段数。不整篇替换，因此不打断光标与撤销栈。
 */
export function patchSessionNodes(
  session: RuntimeSession,
  patcher: NodeAttributePatcher,
  textPatcher?: TextPatcher,
  paragraphPatcher?: ParagraphPatcher
): number {
  assertSessionWritable(session);
  if (session.doc.getMap("meta").get("version") !== NODE_DOCUMENT_VERSION)
    throw new Error("CONTENT_FORMAT_UNSUPPORTED: 正文格式不受支持");
  return patchNodeSession(session, patcher, textPatcher, paragraphPatcher);
}

export function canonicalContentTitle(db: Database.Database, contentId: number) {
  // 协作标题为空时返回 undefined，让调用方回退到自己传入的标题，避免空串清空标题。
  const title = contentSession(db, contentId)?.doc.getText("title").toString();
  return title || undefined;
}

/** 先为主库选择标题，提交后再传播到同一个活跃会话。 */
export function prepareCanonicalContentTitle(
  db: Database.Database,
  contentId: number,
  title?: string,
  options: { allowEmpty?: boolean } = {}
): { title?: string; publish?: () => void } {
  const session = contentSession(db, contentId);
  const text = session?.doc.getText("title");
  const previous = text?.toString();
  if (
    title === undefined ||
    (!title && !options.allowEmpty) ||
    !session ||
    !text ||
    session.info.frozen ||
    session.info.leaving
  )
    return { title: previous || undefined };
  if (previous === title) return { title };
  return {
    title,
    publish: () => {
      if (
        !db.open ||
        contentSession(db, contentId) !== session ||
        session.info.frozen ||
        session.info.leaving ||
        text.toString() !== previous
      )
        return;
      const intents = ContentDocumentIntents.read(db, contentId);
      const checkpoint = intents.length ? ContentDocumentStateTable.read(db, contentId) : undefined;
      if (checkpoint) {
        const candidate = ContentDocumentStateTable.restore(checkpoint);
        try {
          applyContentTitleIntents(candidate, checkpoint.hash, intents);
          Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(candidate), "content-title-rename");
        } finally {
          candidate.destroy();
        }
      } else session.doc.transact(() => replaceText(text, title), "content-title-rename");
    },
  };
}

export function findContentTitle(db: Database.Database, contentId: number) {
  for (const table of ["articles", "project_item", "video_note_item", "audio_note_entries"]) {
    const row = db
      .prepare(`SELECT title FROM ${table} WHERE content_id=? ORDER BY id LIMIT 1`)
      .get(contentId) as { title: string } | undefined;
    if (row?.title) return row.title;
  }
  return "";
}

export function projectContentTitle(db: Database.Database, contentId: number, title: string) {
  const changed: { channel: string; field: string; id: number }[] = [];
  db.transaction(() => {
    for (const [table, entity, field] of [
      ["articles", "article", "articleId"],
      ["project_item", "project-item", "projectItemId"],
      ["video_note_item", "video-note-item", "videoNoteItemId"],
      ["audio_note_entries", "audio-note-item", "audioNoteItemId"],
    ]) {
      const rows = db
        .prepare(`SELECT id FROM ${table} WHERE content_id=? AND title<>?`)
        .all(contentId, title) as { id: number }[];
      if (!rows.length) continue;
      const now = Date.now();
      db.prepare(
        `INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)
         SELECT ?,id,?,'update' FROM ${table} WHERE content_id=? AND title<>?`
      ).run(now, entity, contentId, title);
      db.prepare(`UPDATE ${table} SET title=?,update_time=? WHERE content_id=? AND title<>?`).run(
        title,
        now,
        contentId,
        title
      );
      for (const { id } of rows) {
        changed.push({ channel: `${entity}:updated`, field, id });
      }
    }
  })();
  return changed;
}

// 重复设置同值也会产生 Yjs 事务，按本次触及的字段过滤空变化。
export function contentProjectionChanges(doc: Y.Doc, transaction: Y.Transaction) {
  const changed = (key: string): boolean => {
    const root = doc.share.get(key);
    const events = root && transaction.changedParentTypes.get(root);
    return (
      events?.some(event => {
        if (event instanceof Y.YMapEvent)
          return [...event.changes.keys].some(([field, change]) => {
            if (change.action !== "update") return true;
            const current = event.target.get(field);
            if (current instanceof Y.AbstractType || change.oldValue instanceof Y.AbstractType)
              return current !== change.oldValue;
            return !isEqual(change.oldValue, current);
          });
        if (event instanceof Y.YTextEvent) return event.delta.length > 0;
        return true;
      }) ?? false
    );
  };
  return {
    content: [
      "node-tree:nodes",
      "node-tree:root",
      "node-tree:creations",
      "node-tree:segments",
    ].some(changed),
    contracts: changed("node-tree:contracts"),
  };
}
