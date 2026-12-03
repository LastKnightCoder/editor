/**
 * 在线 PDF 与视频网页的一键送入（主进程）：
 * - PDF：查重、按远程链接或扩展上传字节（库内本地副本）写入 pdfs 表，并在 Tau PDF 阅读器打开；
 * - 视频：检测已启用视频插件或直链视频、查重、在所选项目下创建 video_note + project_item，
 *   可选同步页面笔记草稿为视频笔记正文，并在 Tau 项目详情打开。
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { basename, join } from "node:path";
import type Database from "better-sqlite3";
import {
  PDF_UPLOAD_MAX_BYTES,
  normalizeWebPageUrl as normalizeVideoIdentityUrl,
  type PdfExistingRecord,
  type PdfImportParams,
  type PdfImportResult,
  type PdfInspectParams,
  type PdfInspectResult,
  type PdfOpenParams,
  type PluginsOpenParams,
  type VideoExistingRecord,
  type VideoImportParams,
  type VideoImportResult,
  type VideoInspectParams,
  type VideoInspectResult,
  type VideoOpenParams,
} from "@tau/shared/browser-companion";
import { assertContentNodes } from "@tau/plugins/content-input";
import { toLibraryResourceReference } from "@tau/shared/resource-path";
import type { IContent, VideoMetaInfo } from "@/types";
import { EProjectItemType } from "@/types/project";
import { buildOnlineVideoMeta } from "@/types/online-video";
import { normalizeWebPageUrl, WEB_PAGE_LIMITS } from "@/entity/excerpt/web";
import type { SqliteRow } from "../../types/table";
import { showOrCreateMainWindow } from "../../windows/main-window";
import { libraryExecution, libraryRegistry } from "../../services/library-storage/host";
import { contentExecutor } from "../../services/content-execution";
import { pluginVideoRelay } from "../../services/plugin-video";
import databaseModule from "../database";
import ContentTable from "../tables/content";
import PdfTable from "../tables/pdf";
import ProjectTable from "../tables/project";
import VideoNoteTable from "../tables/video-note";
import VideoNoteItemTable from "../tables/video-note-item";
import WebPageTable from "../tables/web-page";
import { broadcastDatabaseChange } from "../database-notifications";
import { listClipProjects, parseIntArray, topRecentTags } from "./clip-targets";
import { enqueueHandoff } from "./handoff-navigation";

const PDF_MAX_TAGS = 20;
const PDF_TAG_MAX_CHARS = 50;
const VIDEO_NOTE_MAX_BYTES = 2 * 1024 * 1024;
const DIRECT_VIDEO_EXT = /\.(?:mp4|webm|mov|m4v|ogv|ogg|m3u8)$/i;
const VIDEO_MATCH_TIMEOUT_MS = 4000;
const VIDEO_RESOLVE_TIMEOUT_MS = 25_000;

function currentDatabase(): Database.Database {
  const db = databaseModule.getCurrentDatabase();
  if (!db?.open) throw new Error("Tau 还没有打开知识库");
  return db;
}

const connectionIdOf = (db: Database.Database) =>
  databaseModule.commandConnection(basename(db.name)).connectionId;

function assertConnection(db: Database.Database, expected: unknown): void {
  if (
    !db.open ||
    databaseModule.getCurrentDatabase() !== db ||
    typeof expected !== "string" ||
    expected !== connectionIdOf(db)
  ) {
    throw new Error("资料库已切换，请刷新页面后重试");
  }
}

const requirePageUrl = (raw: unknown): string => {
  const url = normalizeWebPageUrl(raw as string);
  if (!url) throw new Error("url 必须是 http(s) 地址");
  return url;
};

const sanitizeTags = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim().replace(/^#+/, "").trim().slice(0, PDF_TAG_MAX_CHARS);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    tags.push(clean);
    if (tags.length >= PDF_MAX_TAGS) break;
  }
  return tags;
};

const parseStoredTags = (raw: unknown): string[] => {
  if (typeof raw !== "string" || !raw) return [];
  try {
    return sanitizeTags(JSON.parse(raw));
  } catch {
    return [];
  }
};

const normalizePdfFileName = (rawName: unknown, url: string): string => {
  const custom =
    typeof rawName === "string"
      ? rawName
          .trim()
          .replace(/[\\/:*?"<>|]/g, " ")
          .replace(/\s+/g, " ")
          .slice(0, 180)
      : "";
  if (custom) return /\.pdf$/i.test(custom) ? custom : `${custom}.pdf`;
  try {
    const parsed = new URL(url);
    const idParam = parsed.searchParams.get("id");
    const last = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() ?? "");
    const candidate = last && last.toLowerCase() !== "pdf" ? last : idParam || parsed.hostname;
    const safe = candidate
      .replace(/[\\/:*?"<>|]/g, "_")
      .trim()
      .slice(0, 180);
    if (safe) return /\.pdf$/i.test(safe) ? safe : `${safe}.pdf`;
  } catch {
    // 兜底默认名
  }
  return "document.pdf";
};

// ———————— PDF 一键送到阅读器 ————————

export function inspectPdf(raw: unknown): PdfInspectResult {
  const params = (raw ?? {}) as Partial<PdfInspectParams>;
  const rawUrl = typeof params.url === "string" ? params.url.trim() : "";
  const url = requirePageUrl(rawUrl);
  const db = currentDatabase();
  const row = db
    .prepare(
      `SELECT p.id, p.file_name, p.is_local, p.page_count, p.last_page, p.tags,
              (SELECT COUNT(*) FROM pdf_annotations a WHERE a.pdf_id = p.id) AS annotation_count
         FROM pdfs p
        WHERE p.remote_url = ? OR p.remote_url = ?
        ORDER BY COALESCE(p.last_open_time, 0) DESC, p.update_time DESC
        LIMIT 1`
    )
    .get(url, rawUrl) as SqliteRow | undefined;

  const existing: PdfExistingRecord | null = row
    ? {
        id: Number(row.id),
        fileName: String(row.file_name ?? ""),
        isLocal: Boolean(row.is_local),
        pageCount: row.page_count == null ? null : Number(row.page_count),
        lastPage: row.last_page == null ? null : Number(row.last_page),
        annotationCount: Number(row.annotation_count ?? 0),
        tags: parseStoredTags(row.tags),
      }
    : null;

  return {
    connectionId: connectionIdOf(db),
    existing,
    recentTags: topRecentTags(db, "pdfs"),
  };
}

export async function importPdf(raw: unknown): Promise<PdfImportResult> {
  const params = (raw ?? {}) as Partial<PdfImportParams>;
  const url = requirePageUrl(params.url);
  const mode = params.mode === "upload" ? "upload" : "remote";
  const fileName = normalizePdfFileName(params.fileName, url);
  const tags = sanitizeTags(params.tags);
  const db = currentDatabase();
  const connectionId = connectionIdOf(db);
  assertConnection(db, params.connectionId);
  const dbName = basename(db.name);
  let bytes: Buffer | undefined;
  if (mode === "upload") {
    if (typeof params.dataBase64 !== "string" || !params.dataBase64.trim()) {
      throw new Error("未收到 PDF 文件内容");
    }
    if (params.dataBase64.length > Math.ceil(PDF_UPLOAD_MAX_BYTES / 3) * 4) {
      throw new Error("PDF 文件超过 40 MB，建议改用「直接以链接打开」");
    }
    bytes = Buffer.from(params.dataBase64, "base64");
    if (bytes.length === 0) throw new Error("PDF 文件为空");
    if (bytes.length > PDF_UPLOAD_MAX_BYTES) {
      throw new Error("PDF 文件超过 40 MB，建议改用「直接以链接打开」");
    }
    if (bytes.subarray(0, 1024).indexOf("%PDF-") === -1) {
      throw new Error("下载到的内容不是有效的 PDF 文件（可能需要登录或网站拦截）");
    }
  }
  const location = libraryRegistry.location(dbName);
  const created = await libraryExecution.run(dbName, location.locationId, async () => {
    let writtenAbsolutePath: string | undefined;
    try {
      let filePath = "";
      if (bytes) {
        const resourceDir = join(location.root, "resources");
        await fs.mkdir(resourceDir, { recursive: true });
        writtenAbsolutePath = join(resourceDir, `${randomUUID()}.pdf`);
        await fs.writeFile(writtenAbsolutePath, bytes, { flag: "wx" });
        filePath = toLibraryResourceReference(writtenAbsolutePath, location.root);
      }
      assertConnection(db, connectionId);
      libraryRegistry.location(dbName, location.locationId);
      return db.transaction(() =>
        PdfTable.createPdf(db, {
          fileName,
          filePath,
          isLocal: mode === "upload",
          remoteUrl: url,
          tags,
          category: "",
        })
      )();
    } catch (error) {
      if (writtenAbsolutePath) {
        await fs.unlink(writtenAbsolutePath).catch(cleanupError => {
          if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT")
            console.warn("[browser-companion] 清理未提交的 PDF 文件失败", cleanupError);
        });
      }
      throw error;
    }
  });

  databaseModule.notifyExternalWrite("create-pdf", dbName);
  broadcastDatabaseChange("pdf:updated", dbName, { pdfId: created.id });
  enqueueHandoff({ kind: "pdf", pdfId: created.id, connectionId });
  return {
    pdfId: created.id,
    connectionId,
    fileName: created.fileName,
    isLocal: created.isLocal,
  };
}

export function openPdf(raw: unknown): { ok: true } {
  const params = (raw ?? {}) as Partial<PdfOpenParams>;
  const pdfId = Number(params.pdfId);
  if (!Number.isSafeInteger(pdfId) || pdfId <= 0) throw new Error("PDF 编号无效");
  const db = currentDatabase();
  if (params.connectionId !== undefined && params.connectionId !== connectionIdOf(db)) {
    throw new Error("资料库已切换，请刷新页面后重试");
  }
  if (!db.prepare("SELECT 1 FROM pdfs WHERE id = ?").get(pdfId)) {
    throw new Error("该 PDF 已删除");
  }
  enqueueHandoff({ kind: "pdf", pdfId, connectionId: connectionIdOf(db) });
  return { ok: true };
}

// ———————— 视频网页一键送到视频笔记 ————————

const isDirectVideoUrl = (url: string): boolean => {
  try {
    return DIRECT_VIDEO_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
};

interface VideoIdentity {
  platform: "bilibili" | "youtube" | "direct";
  id: string;
  part?: string;
}

function videoIdentity(url: string): VideoIdentity {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  if (host === "bilibili.com" || host.endsWith(".bilibili.com")) {
    const id = parsed.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i)?.[1];
    if (id) return { platform: "bilibili", id, part: parsed.searchParams.get("p") ?? "1" };
  }
  if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be") {
    const id =
      host === "youtu.be"
        ? parsed.pathname.slice(1).split("/")[0]
        : parsed.searchParams.get("v") ||
          parsed.pathname.match(/^\/(?:shorts|live)\/([^/?]+)/i)?.[1];
    if (id) return { platform: "youtube", id };
  }
  return { platform: "direct", id: normalizeVideoIdentityUrl(url) ?? url };
}

async function matchVideoProvider(url: string): Promise<{ id: string; name: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VIDEO_MATCH_TIMEOUT_MS);
  try {
    if (!pluginVideoRelay.providers().ready) showOrCreateMainWindow();
    const state = await pluginVideoRelay.waitUntilReady(controller.signal);
    if (!state.providers.length) return null;
    const matchedId = await pluginVideoRelay.call({ kind: "match", url }, controller.signal);
    if (!matchedId) return null;
    const found = state.providers.find(item => item.id === matchedId);
    if (!found) throw new Error("视频插件状态已变化，请重新检查");
    return { id: matchedId, name: found.name };
  } finally {
    clearTimeout(timer);
  }
}

async function resolveVideo(provider: { id: string }, url: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VIDEO_RESOLVE_TIMEOUT_MS);
  try {
    const resolved = await pluginVideoRelay.call(
      { kind: "resolve", pluginId: provider.id, url },
      controller.signal
    );
    const preferred = resolved.defaultVariant ?? 0;
    const chosen =
      resolved.variants[preferred >= 0 && preferred < resolved.variants.length ? preferred : 0];
    if (!chosen) throw new Error("视频插件未返回可用清晰度");
    return {
      resolved,
      meta: buildOnlineVideoMeta(provider.id, chosen.ref, resolved.title, resolved.cover),
    };
  } finally {
    clearTimeout(timer);
  }
}

function findExistingVideoNotes(
  db: Database.Database,
  url: string,
  resolvedMeta?: VideoMetaInfo
): VideoExistingRecord[] {
  const lineageIds = new Set<number>(
    (
      db
        .prepare(
          `SELECT dst_id FROM entity_lineage
            WHERE src_kind = 'web-page' AND src_id = ?
              AND dst_kind = 'video-note' AND relation = 'saved_from'`
        )
        .all(url) as SqliteRow[]
    )
      .map(row => Number(row.dst_id))
      .filter(id => Number.isSafeInteger(id) && id > 0)
  );

  const identity = videoIdentity(url);
  const rows = db
    .prepare(
      `SELECT vn.id AS video_note_id, vn.meta_info, pi.id AS item_id, pi.title AS item_title,
              p.id AS project_id, p.title AS project_title,
              (SELECT COUNT(*) FROM video_note_item vni WHERE vni.video_note_id = vn.id) AS note_count
         FROM video_notes vn
         JOIN project_item pi ON pi.project_item_type = 'video-note' AND pi.ref_id = vn.id
         JOIN json_each(pi.projects) membership
         JOIN project p ON p.id = membership.value AND COALESCE(p.archived, 0) = 0
        WHERE vn.id IN (
          SELECT CAST(dst_id AS INTEGER) FROM entity_lineage
           WHERE src_kind = 'web-page' AND src_id = ?
             AND dst_kind = 'video-note' AND relation = 'saved_from'
        ) OR json_extract(CASE WHEN json_valid(vn.meta_info) THEN vn.meta_info ELSE '{}' END, '$.bvid') = ?
          OR instr(lower(json_extract(CASE WHEN json_valid(vn.meta_info) THEN vn.meta_info ELSE '{}' END, '$.url')), lower(?)) > 0
        ORDER BY vn.update_time DESC`
    )
    .all(
      url,
      identity.platform === "bilibili" ? identity.id : null,
      identity.platform === "direct" ? new URL(url).origin + new URL(url).pathname : identity.id
    ) as SqliteRow[];

  const seen = new Set<string>();
  const matches: VideoExistingRecord[] = [];
  for (const row of rows) {
    const videoNoteId = Number(row.video_note_id);
    const metaStr = String(row.meta_info ?? "");
    let matched = lineageIds.has(videoNoteId);
    if (!matched && metaStr) {
      try {
        const meta = JSON.parse(metaStr) as Record<string, unknown>;
        if (
          identity.platform === "bilibili" &&
          resolvedMeta &&
          "cid" in resolvedMeta &&
          resolvedMeta.cid != null
        ) {
          const target = resolvedMeta as Record<string, unknown>;
          matched =
            meta.type === target.type &&
            meta.bvid === target.bvid &&
            target.cid != null &&
            String(meta.cid) === String(target.cid);
        } else if (typeof meta.url === "string") {
          const storedUrl = normalizeWebPageUrl(meta.url);
          if (storedUrl) {
            const storedIdentity = videoIdentity(storedUrl);
            matched =
              identity.platform === storedIdentity.platform &&
              identity.id === storedIdentity.id &&
              identity.part === storedIdentity.part;
          }
        }
      } catch {
        // 损坏的历史元信息不能作为视频身份。
      }
    }
    if (!matched) continue;
    const key = `${row.project_id}:${row.item_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({
      videoNoteId,
      projectId: Number(row.project_id),
      itemId: Number(row.item_id),
      projectTitle: String(row.project_title ?? ""),
      title: String(row.item_title ?? ""),
      noteCount: Number(row.note_count ?? 0),
    });
    if (matches.length >= 200) break;
  }
  return matches;
}

function assertProjectAndParent(
  db: Database.Database,
  projectId: number,
  parentProjectItemId?: number
): void {
  const project = db
    .prepare(
      "SELECT children FROM project WHERE id = ? AND COALESCE(archived, 0) = 0 AND COALESCE(project_type, 'document-tree') = 'document-tree'"
    )
    .get(projectId) as SqliteRow | undefined;
  if (!project) throw new Error("所选项目已不存在或不可用");
  if (!parentProjectItemId) return;
  const pending = parseIntArray(project.children);
  const visited = new Set<number>();
  let found = false;
  while (pending.length) {
    const id = pending.pop();
    if (id === undefined || visited.has(id)) continue;
    visited.add(id);
    const item = db
      .prepare("SELECT children, projects, project_item_type FROM project_item WHERE id = ?")
      .get(id) as SqliteRow | undefined;
    if (!item) continue;
    const children = parseIntArray(item.children);
    if (
      id === parentProjectItemId &&
      (item.project_item_type === "document" || children.length > 0) &&
      parseIntArray(item.projects).includes(projectId)
    ) {
      found = true;
      break;
    }
    pending.push(...children);
  }
  if (!found) throw new Error("所选目录已不属于该项目");
}

const isBlankNode = (node: unknown): boolean => {
  const value = node as { text?: unknown; children?: unknown[] };
  if (typeof value.text === "string") return !value.text.trim();
  return Array.isArray(value.children) && value.children.every(isBlankNode);
};

export async function inspectVideo(raw: unknown): Promise<VideoInspectResult> {
  const params = (raw ?? {}) as Partial<VideoInspectParams>;
  const url = requirePageUrl(params.url);
  const db = currentDatabase();
  const connectionId = connectionIdOf(db);
  let provider: VideoInspectResult["provider"] = null;
  let providerError: string | undefined;
  let resolvedMeta: VideoMetaInfo | undefined;
  try {
    provider = isDirectVideoUrl(url) ? null : await matchVideoProvider(url);
    const identity = videoIdentity(url);
    const needsIdentity =
      identity.platform === "bilibili" &&
      db
        .prepare(
          `SELECT 1 FROM video_notes vn
        WHERE json_extract(CASE WHEN json_valid(meta_info) THEN meta_info ELSE '{}' END, '$.bvid') = ?
          AND NOT EXISTS (SELECT 1 FROM entity_lineage l WHERE l.src_kind = 'web-page'
            AND l.src_id = ? AND l.dst_kind = 'video-note' AND l.dst_id = CAST(vn.id AS TEXT) AND l.relation = 'saved_from')
        LIMIT 1`
        )
        .get(identity.id, url);
    if (provider && needsIdentity) resolvedMeta = (await resolveVideo(provider, url)).meta;
  } catch (error) {
    providerError = error instanceof Error ? error.message : String(error);
  }
  assertConnection(db, connectionId);
  return {
    connectionId,
    provider,
    ...(providerError ? { providerError } : {}),
    isDirectVideo: isDirectVideoUrl(url),
    projects: listClipProjects(db),
    existing: findExistingVideoNotes(db, url, resolvedMeta),
  };
}

export async function importVideo(raw: unknown): Promise<VideoImportResult> {
  const params = (raw ?? {}) as Partial<VideoImportParams>;
  const url = requirePageUrl(params.url);
  const projectId = Number(params.projectId);
  if (!Number.isSafeInteger(projectId) || projectId <= 0) throw new Error("请选择目标项目");
  const parentProjectItemId =
    params.parentProjectItemId === undefined ? undefined : Number(params.parentProjectItemId);
  if (
    parentProjectItemId !== undefined &&
    (!Number.isSafeInteger(parentProjectItemId) || parentProjectItemId <= 0)
  ) {
    throw new Error("所选目录无效");
  }
  const customTitle =
    typeof params.title === "string"
      ? params.title.trim().slice(0, WEB_PAGE_LIMITS.titleChars)
      : "";

  const db = currentDatabase();
  const connectionId = connectionIdOf(db);
  assertConnection(db, params.connectionId);
  const location = libraryRegistry.location(basename(db.name));
  return libraryExecution.run(basename(db.name), location.locationId, async () => {
    assertProjectAndParent(db, projectId, parentProjectItemId);

    // 1. 解析视频元信息（优先走已安装视频插件，其次直链视频）
    const provider = isDirectVideoUrl(url) ? null : await matchVideoProvider(url);
    let metaInfo: VideoMetaInfo;
    let resolvedTitle = customTitle;
    if (provider) {
      const { resolved, meta } = await resolveVideo(provider, url);
      resolvedTitle = customTitle || resolved.title || `${provider.name} 视频`;
      metaInfo = { ...meta, title: resolvedTitle };
    } else if (isDirectVideoUrl(url)) {
      metaInfo = { type: "remote", url };
      resolvedTitle = customTitle || url;
    } else {
      throw new Error("未找到支持此链接的视频插件，请先在 Tau「插件」中安装对应的视频插件");
    }

    // 2. 可选准备同步过来的页面笔记（含时间戳）
    let preparedNote: Pick<IContent, "content" | "contracts"> | undefined;
    if (Array.isArray(params.noteNodes) && params.noteNodes.length > 0) {
      assertContentNodes(params.noteNodes);
      if (JSON.stringify(params.noteNodes).length > VIDEO_NOTE_MAX_BYTES) {
        throw new Error("页面笔记过大，请精简后再同步");
      }
      const nonEmpty = !params.noteNodes.every(
        node => (node as { type?: string }).type === "paragraph" && isBlankNode(node)
      );
      if (nonEmpty) {
        preparedNote = (await contentExecutor.execute({
          operation: "prepare-content",
          input: { nodes: structuredClone(params.noteNodes) as never },
        })) as Pick<IContent, "content" | "contracts">;
      }
    }

    if (!db.open || databaseModule.getCurrentDatabase() !== db) {
      throw new Error("准备视频笔记期间资料库已切换，请重新操作");
    }

    const finalTitle = resolvedTitle || url;
    const noteTitle =
      typeof params.noteTitle === "string" && params.noteTitle.trim()
        ? params.noteTitle.trim().slice(0, 200)
        : finalTitle;

    libraryRegistry.location(basename(db.name), location.locationId);
    assertConnection(db, connectionId);
    const { videoNote, projectItem } = db.transaction(() => {
      assertProjectAndParent(db, projectId, parentProjectItemId);
      const createdVideo = VideoNoteTable.createEmptyVideoNote(db, metaInfo);
      const itemPayload = {
        title: finalTitle,
        content: [],
        children: [],
        refType: "video-note",
        refId: createdVideo.id,
        projectItemType: EProjectItemType.VideoNote,
        count: 0,
        whiteboardContentId: 0,
      };
      const createdItem = parentProjectItemId
        ? ProjectTable.addChildProjectItem(db, parentProjectItemId, itemPayload)?.[1]
        : ProjectTable.addRootProjectItem(db, projectId, itemPayload)[1];
      if (!createdItem) throw new Error("创建项目视频笔记条目失败");

      if (preparedNote) {
        const contentId = ContentTable.createContent(db, preparedNote);
        VideoNoteItemTable.create(db, {
          videoNoteId: createdVideo.id,
          contentId,
          title: noteTitle,
        });
      }

      WebPageTable.touch(db, url, finalTitle);
      db.prepare(
        `INSERT OR IGNORE INTO entity_lineage
        (src_kind, src_id, src_anchor, dst_kind, dst_id, relation, create_time)
       VALUES ('web-page', ?, NULL, 'video-note', ?, 'saved_from', ?)`
      ).run(url, String(createdVideo.id), createdVideo.createTime);

      return { videoNote: createdVideo, projectItem: createdItem };
    })();

    const dbName = basename(db.name);
    databaseModule.notifyExternalWrite(
      parentProjectItemId ? "add-child-project-item" : "add-root-project-item",
      dbName
    );
    broadcastDatabaseChange("project:updated", dbName, { projectId });
    if (parentProjectItemId)
      broadcastDatabaseChange("project-item:updated", dbName, {
        projectItemId: parentProjectItemId,
      });
    enqueueHandoff({ kind: "video", projectId, itemId: projectItem.id, connectionId });

    return {
      videoNoteId: videoNote.id,
      projectId,
      itemId: projectItem.id,
      connectionId,
      title: finalTitle,
    };
  });
}

export function openVideoNote(raw: unknown): { ok: true } {
  const params = (raw ?? {}) as Partial<VideoOpenParams>;
  const projectId = Number(params.projectId);
  const itemId = Number(params.itemId);
  if (
    !Number.isSafeInteger(projectId) ||
    projectId <= 0 ||
    !Number.isSafeInteger(itemId) ||
    itemId <= 0
  ) {
    throw new Error("视频笔记目标无效");
  }
  const db = currentDatabase();
  if (params.connectionId !== undefined && params.connectionId !== connectionIdOf(db)) {
    throw new Error("资料库已切换，请刷新后重试");
  }
  const row = db
    .prepare(
      `SELECT 1 FROM project_item pi
         JOIN json_each(pi.projects) membership
        WHERE pi.id = ? AND pi.project_item_type = 'video-note' AND membership.value = ?`
    )
    .get(itemId, projectId);
  if (!row) throw new Error("该视频笔记已删除");
  enqueueHandoff({ kind: "video", projectId, itemId, connectionId: connectionIdOf(db) });
  return { ok: true };
}

export function openPlugins(raw: unknown): { ok: true } {
  const params = (raw ?? {}) as Partial<PluginsOpenParams>;
  const tab =
    params.tab === "discover" || params.tab === "installed" || params.tab === "updates"
      ? params.tab
      : "discover";
  enqueueHandoff({ kind: "plugins", tab });
  return { ok: true };
}
