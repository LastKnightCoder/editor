import type Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import {
  VIDEO_SOURCE_RELATION_SLOT,
  isContentEntityReference,
  type ContentEntityReference,
} from "@tau/db-schema/content-identities";
import type { EntityRef } from "@/entity/ref";
import type {
  VideoNoteSharing,
  VideoSourcePlace,
  VideoSourceStatus,
  VideoSourceUsage,
  VideoDeleteTarget,
  VideoDeleteImpact,
} from "@/types/video-source";
import { isLocalVideoMeta, isRemoteVideoMeta, type VideoMetaInfo } from "@/types";
import { ContentIdentityTable } from "./content-identity";
import EntitySearchTable from "./entity-search";
import VideoNoteTable from "./video-note";
import Operation from "./operation";
import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import type { WhiteboardSnapshot, WhiteboardElementSnapshot } from "@tau/collaboration";

const parseMeta = (raw: unknown): VideoMetaInfo | null => {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : null;
    return value && typeof value === "object" && typeof value.type === "string" ? value : null;
  } catch {
    return null;
  }
};

const fileName = (value: string) => basename(value.split(/[?#]/)[0]) || value;

function videoTitle(meta: VideoMetaInfo, itemTitle: string | undefined) {
  if (itemTitle) return itemTitle;
  const own = (meta as { title?: unknown }).title;
  if (typeof own === "string" && own) return own;
  if (isLocalVideoMeta(meta)) return fileName(meta.filePath);
  if (isRemoteVideoMeta(meta)) return fileName(meta.url);
  return "";
}

/** 视频的所在位置：项目条目优先，其次白板；都找不到时为 null */
export function videoSourcePlace(db: Database.Database, videoNoteId: number) {
  const item = db
    .prepare(
      "SELECT id,title,projects FROM project_item WHERE project_item_type='video-note' AND ref_id=? ORDER BY id LIMIT 1"
    )
    .get(videoNoteId) as { id: number; title: string; projects: string } | undefined;
  if (item) {
    let projectId = 0;
    try {
      projectId = Number(JSON.parse(item.projects || "[]")[0]) || 0;
    } catch {
      projectId = 0;
    }
    if (projectId)
      return {
        title: item.title,
        place: { kind: "project", projectId, itemId: item.id } as VideoSourcePlace,
      };
  }
  const reference = ContentIdentityTable.reference(db, "video-note", videoNoteId);
  const boards = db
    .prepare(
      `SELECT d.board_id AS boardId, d.document_id AS documentId, d.snapshot, r.node_id AS elementId FROM whiteboard_entity_relations r
       JOIN whiteboard_documents d ON d.document_id=r.document_id
       WHERE r.source_id=? AND r.entity_kind='video-note' AND r.entity_id=? AND r.slot='entity'
         AND d.board_id IS NOT NULL`
    )
    .all(reference.sourceId, reference.entityId) as {
    boardId: number;
    documentId: string;
    snapshot: string;
    elementId: string;
  }[];
  for (const board of boards) {
    const snapshot = JSON.parse(board.snapshot) as WhiteboardSnapshot;
    const contains = (nodes: readonly WhiteboardElementSnapshot[]): boolean =>
      nodes.some(node => node.id === board.elementId || contains(node.children));
    const page = snapshot.pages.find(page => contains([...page.children, ...page.recovery]));
    if (!page) continue;
    const mapped = db
      .prepare(
        "SELECT content_id AS id FROM whiteboard_document_pages WHERE document_id=? AND page_id=? AND visible=1"
      )
      .get(board.documentId, page.id) as { id: number } | undefined;
    if (mapped)
      return {
        title: undefined,
        place: {
          kind: "whiteboard",
          boardId: board.boardId,
          pageId: mapped.id,
          elementId: board.elementId,
        } as VideoSourcePlace,
      };
  }
  return { title: undefined, place: null };
}

/** 音频笔记的来源状态：只在项目里，位置即项目条目 */
function audioStatusOf(
  db: Database.Database,
  reference: ContentEntityReference
): VideoSourceStatus {
  const id = ContentIdentityTable.resolve(db, reference);
  const row =
    id === null
      ? undefined
      : (db.prepare("SELECT meta_info, title FROM audio_note_sources WHERE id=?").get(id) as
          | { meta_info: string; title?: string }
          | undefined);
  let meta: (VideoMetaInfo & { filePath?: string; title?: string }) | null = null;
  try {
    meta = row ? JSON.parse(row.meta_info) : null;
  } catch {
    meta = null;
  }
  if (id === null || !meta) return { state: "deleted" };
  const item = db
    .prepare(
      "SELECT id,title,projects FROM project_item WHERE project_item_type='audio-note' AND ref_id=? ORDER BY id LIMIT 1"
    )
    .get(id) as { id: number; title: string; projects: string } | undefined;
  let projectId = 0;
  try {
    projectId = Number(JSON.parse(item?.projects || "[]")[0]) || 0;
  } catch {
    projectId = 0;
  }
  return {
    state: "available",
    media: "audio",
    videoNoteId: id,
    title: row?.title?.trim() || item?.title || meta.title || "",
    metaInfo: meta,
    localMissing: meta.type === "local" ? !meta.filePath || !existsSync(meta.filePath) : false,
    place: item && projectId ? { kind: "project", projectId, itemId: item.id } : null,
    notes: db
      .prepare(
        "SELECT id,content_id AS contentId FROM audio_note_entries WHERE source_id=? ORDER BY id"
      )
      .all(id) as { id: number; contentId: number }[],
  };
}

function statusOf(db: Database.Database, reference: ContentEntityReference): VideoSourceStatus {
  if (reference.kind === "audio-note") return audioStatusOf(db, reference);
  const videoNoteId =
    reference.kind === "video-note" ? ContentIdentityTable.resolve(db, reference) : null;
  const row =
    videoNoteId === null
      ? undefined
      : (db.prepare("SELECT meta_info, title FROM video_notes WHERE id=?").get(videoNoteId) as
          | { meta_info: string; title?: string }
          | undefined);
  const meta = row ? parseMeta(row.meta_info) : null;
  if (videoNoteId === null || !meta) return { state: "deleted" };
  const { title, place } = videoSourcePlace(db, videoNoteId);
  return {
    state: "available",
    videoNoteId,
    title: videoTitle(meta, row?.title?.trim() || title),
    metaInfo: meta,
    localMissing: isLocalVideoMeta(meta) ? !meta.filePath || !existsSync(meta.filePath) : false,
    place,
    notes: db
      .prepare(
        "SELECT id,content_id AS contentId FROM video_note_item WHERE video_note_id=? ORDER BY id"
      )
      .all(videoNoteId) as { id: number; contentId: number }[],
  };
}

/** 引用这个视频的正文数（正文与白板富文本各算一份文档），不含视频自己笔记的正文 */
function referenceDocuments(db: Database.Database, videoNoteId: number): Set<string> {
  const reference = ContentIdentityTable.reference(db, "video-note", videoNoteId);
  const body = db
    .prepare(
      `SELECT DISTINCT r.document_id AS documentId FROM content_entity_relations r
       JOIN content_documents d ON d.document_id=r.document_id
       WHERE r.slot=? AND r.source_id=? AND r.entity_kind='video-note' AND r.entity_id=?
       AND d.content_id NOT IN (SELECT content_id FROM video_note_item WHERE video_note_id=?)`
    )
    .all(VIDEO_SOURCE_RELATION_SLOT, reference.sourceId, reference.entityId, videoNoteId) as {
    documentId: string;
  }[];
  const boards = db
    .prepare(
      `SELECT DISTINCT document_id AS documentId FROM whiteboard_entity_relations
       WHERE slot=? AND source_id=? AND entity_kind='video-note' AND entity_id=?`
    )
    .all(VIDEO_SOURCE_RELATION_SLOT, reference.sourceId, reference.entityId) as {
    documentId: string;
  }[];
  return new Set([
    ...body.map(row => `content:${row.documentId}`),
    ...boards.map(row => `whiteboard:${row.documentId}`),
  ]);
}

const referenceCount = (db: Database.Database, videoNoteId: number) =>
  referenceDocuments(db, videoNoteId).size;

function holderTitle(db: Database.Database, ref: EntityRef): { title: string; meta: string } {
  if (ref.kind === "article") {
    const row = db.prepare("SELECT title FROM articles WHERE id=?").get(ref.id) as
      | { title: string }
      | undefined;
    return { title: row?.title ?? "", meta: "" };
  }
  if (ref.kind === "project-item") {
    const row = db
      .prepare(
        `SELECT i.title AS title, p.title AS project FROM project_item i
         LEFT JOIN project p ON p.id = CAST(json_extract(i.projects,'$[0]') AS INTEGER) WHERE i.id=?`
      )
      .get(ref.id) as { title: string; project: string | null } | undefined;
    return { title: row?.title ?? "", meta: row?.project ?? "" };
  }
  return { title: "", meta: "" };
}

export default class VideoSourceTable {
  static getListenEvents() {
    return {
      "video-source:reference": this.reference.bind(this),
      "video-source:status": this.status.bind(this),
      "video-source:infer": this.infer.bind(this),
      "video-source:relink-local": this.relinkLocal.bind(this),
      "video-source:usage": this.usage.bind(this),
      "video-source:note-sharing": this.noteSharing.bind(this),
      "video-source:delete-impact": this.deleteImpact.bind(this),
    };
  }

  /** 视频的稳定身份：插入时间戳与截图时写进节点 */
  static reference(db: Database.Database, videoNoteId: number): ContentEntityReference {
    if (!Number.isSafeInteger(videoNoteId) || videoNoteId <= 0) throw new Error("视频 ID 无效");
    return ContentIdentityTable.reference(db, "video-note", videoNoteId);
  }

  /** 批量解析来源状态；只读本机数据，不联网 */
  static status(db: Database.Database, references: unknown): VideoSourceStatus[] {
    if (!Array.isArray(references) || references.length > 200) throw new Error("来源列表无效");
    return references.map(reference =>
      isContentEntityReference(reference) ? statusOf(db, reference) : { state: "deleted" }
    );
  }

  /** 旧节点没有来源时的推断：正文恰好只被一个视频持有才返回它 */
  static infer(db: Database.Database, contentId: number): ContentEntityReference | null {
    if (!Number.isSafeInteger(contentId) || contentId <= 0) return null;
    const rows = db
      .prepare("SELECT DISTINCT video_note_id AS id FROM video_note_item WHERE content_id=?")
      .all(contentId) as { id: number }[];
    if (rows.length !== 1) return null;
    try {
      return ContentIdentityTable.reference(db, "video-note", rows[0].id);
    } catch {
      return null;
    }
  }

  /** 重新选择本地文件：改写视频的 filePath，返回引用它的文档数 */
  static relinkLocal(
    db: Database.Database,
    payload: { source: unknown; filePath: string },
    ctx: CommandContext = fallbackCommandContext
  ): { references: number } {
    if (!isContentEntityReference(payload?.source) || payload.source.kind !== "video-note")
      throw new Error("来源无效");
    if (typeof payload.filePath !== "string" || !payload.filePath || !existsSync(payload.filePath))
      throw new Error("文件不存在");
    const videoNoteId = ContentIdentityTable.resolve(db, payload.source);
    if (videoNoteId === null) throw new Error("来源视频已删除");
    const note = VideoNoteTable.getVideoNoteById(db, videoNoteId);
    if (!isLocalVideoMeta(note.metaInfo)) throw new Error("只有本地视频可以重新选择文件");
    const now = Date.now();
    const metaInfo = { ...note.metaInfo, filePath: payload.filePath };
    const references = db.transaction(() => {
      db.prepare("UPDATE video_notes SET update_time=?, meta_info=? WHERE id=?").run(
        now,
        JSON.stringify(metaInfo),
        videoNoteId
      );
      Operation.insertOperation(db, "video-note", "update", videoNoteId, now);
      return referenceCount(db, videoNoteId);
    })();
    ctx.broadcastAll("video-source:updated", {
      databaseName: basename(db.name),
      videoNoteId,
      source: payload.source,
      metaInfo,
    });
    return { references };
  }

  /** 删除视频前的提示数据：被别处使用的笔记数、引用这个视频的文档数 */
  static usage(db: Database.Database, videoNoteId: number): VideoSourceUsage {
    const contents = db
      .prepare("SELECT content_id FROM video_note_item WHERE video_note_id=?")
      .all(videoNoteId)
      .map(row => (row as { content_id: number }).content_id);
    const located = EntitySearchTable.locateAll(db, contents);
    return {
      sharedNotes: contents.filter(id => (located.get(id)?.length ?? 0) > 0).length,
      references: referenceCount(db, videoNoteId),
    };
  }

  static deleteImpact(db: Database.Database, target: VideoDeleteTarget): VideoDeleteImpact {
    if (!Number.isSafeInteger(target?.id) || target.id <= 0) throw new Error("删除对象无效");
    const contents = new Set<number>(),
      videos = new Set<number>();
    if (target.kind === "content") contents.add(target.id);
    else if (target.kind === "video") {
      const ids = target.videoIds ?? [target.id];
      if (
        !Array.isArray(ids) ||
        ids.length > 50_000 ||
        ids.some(id => !Number.isSafeInteger(id) || id <= 0)
      )
        throw new Error("视频删除对象无效");
      ids.forEach(id => videos.add(id));
    } else if (target.kind === "project-item") {
      const pending = [target.id],
        seen = new Set<number>();
      while (pending.length) {
        const id = pending.pop();
        if (id === undefined || seen.has(id)) continue;
        seen.add(id);
        if (seen.size > 50_000) throw new Error("项目删除范围超过预算");
        const row = db
          .prepare(
            "SELECT content_id,project_item_type,ref_id,children FROM project_item WHERE id=?"
          )
          .get(id) as
          | { content_id: number; project_item_type: string; ref_id: number; children: string }
          | undefined;
        if (!row) continue;
        if (row.content_id > 0) contents.add(row.content_id);
        if (row.project_item_type === "video-note") videos.add(row.ref_id);
        pending.push(...JSON.parse(row.children || "[]"));
      }
    } else if (target.kind === "whiteboard" || target.kind === "whiteboard-page") {
      const row =
        target.kind === "whiteboard"
          ? db.prepare("SELECT snapshot FROM whiteboard_documents WHERE board_id=?").get(target.id)
          : db
              .prepare(
                "SELECT d.snapshot,p.page_id FROM whiteboard_document_pages p JOIN whiteboard_documents d ON d.document_id=p.document_id WHERE p.content_id=?"
              )
              .get(target.id);
      const stored = row as { snapshot: string; page_id?: string } | undefined;
      if (stored) {
        const snapshot = JSON.parse(stored.snapshot) as WhiteboardSnapshot;
        const visit = (nodes: readonly WhiteboardElementSnapshot[]) => {
          for (const node of nodes) {
            if (node.entity?.kind === "video-note") {
              const id = ContentIdentityTable.resolve(db, node.entity);
              if (id !== null) videos.add(id);
            }
            visit(node.children);
          }
        };
        for (const page of snapshot.pages)
          if (!stored.page_id || page.id === stored.page_id)
            visit([...page.children, ...page.recovery]);
      }
    } else throw new Error("删除对象类型无效");
    const retainedContents = [...contents].filter(id =>
      db.prepare("SELECT 1 FROM video_note_item WHERE content_id=? LIMIT 1").get(id)
    ).length;
    let sharedNotes = 0;
    const referencedDocuments = new Set<string>();
    for (const id of videos) {
      const usage = this.usage(db, id);
      sharedNotes += usage.sharedNotes;
      referenceDocuments(db, id).forEach(key => referencedDocuments.add(key));
    }
    return { retainedContents, sharedNotes, references: referencedDocuments.size };
  }

  /** 一篇笔记的其他持有者（卡片、文章、项目文档），供「在别处使用」菜单与删除提示 */
  static noteSharing(db: Database.Database, contentId: number): VideoNoteSharing {
    const refs = EntitySearchTable.locateAll(db, [contentId]).get(contentId) ?? [];
    return {
      holders: refs
        .filter(ref => ref.kind === "card" || ref.kind === "article" || ref.kind === "project-item")
        .map(ref => ({ ref, ...holderTitle(db, ref) })),
    };
  }
}
