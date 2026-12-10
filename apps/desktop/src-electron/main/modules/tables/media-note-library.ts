/**
 * 音视频笔记独立管理库：统一聚合查询 video_notes 与 audio_note_sources，
 * 提供元数据编辑、批量标签/状态、层级标签树级联、播放进度半自动状态流转、
 * 项目双向关联与删除影响评估。
 *
 * 所有管理字段与进度更新一律不动 update_time（字幕导入以 update_time 做乐观并发校验）。
 */

import type Database from "better-sqlite3";
import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import { asynchronousDatabaseCommand } from "../database-command";
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import log from "electron-log";
import { mediaFileHash, scanMediaFolder, cancelMediaFolderScan } from "../media-note-files";
import { basename, dirname, extname, join } from "node:path";
import {
  EProjectItemType,
  type AudioMetaInfo,
  type VideoMetaInfo,
  type CreateProjectItem,
} from "@/types";
import type {
  MediaCreatePayload,
  MediaCreateResult,
  MediaCoverSave,
  MediaTranscriptSave,
  MediaFolderScanResult,
  MediaFolderScanEntry,
  MediaLinkedProject,
  MediaNoteBatchUpdate,
  MediaNoteDeleteImpact,
  MediaNoteEntry,
  MediaNoteKind,
  MediaNoteListResponse,
  MediaNoteMetaPatch,
  MediaNoteRef,
  MediaProgressPayload,
  MediaProgressResult,
  MediaSourceKind,
  MediaWatchStatus,
} from "@/types/media-note";
import { normalizeTags, removeTagFromList, renameTagInList, sameTags } from "@/utils/tags";
import { mediaSourceFingerprint, mediaSourceTitle } from "@/utils/mediaNoteSource";
import { ContentIdentityTable } from "./content-identity";
import EntitySearchTable from "./entity-search";
import Operation from "./operation";
import ProjectTable from "./project";
import VideoNoteTable from "./video-note";
import AudioNoteTable from "./audio-note";
import { executeBatchDeletion } from "../batch-deletion";
import { assertContentIsLocal, findCollaborationBinding } from "../collaboration-guard";

const WATCH_STATUSES: readonly MediaWatchStatus[] = ["unwatched", "watching", "done", "archived"];
const ACTIVE_STATUSES = new Set<Exclude<MediaWatchStatus, "archived">>([
  "unwatched",
  "watching",
  "done",
]);
const HIERARCHICAL = { hierarchical: true } as const;
interface RawMediaRow {
  id: number;
  create_time: number;
  update_time: number;
  meta_info: string;
  transcript: string | null;
  transcript_segments: string | null;
  speakers: string | null;
  title: string | null;
  tags: string | null;
  watch_status: string | null;
  prev_watch_status: string | null;
  author: string | null;
  venue: string | null;
  memo: string | null;
  duration_ms: number | null;
  last_position_ms: number | null;
  last_open_time: number | null;
  cover_path?: string | null;
  content_hash: string | null;
}

const tableName = (kind: MediaNoteKind) =>
  kind === "video" ? "video_notes" : "audio_note_sources";

const opKind = (kind: MediaNoteKind) => (kind === "video" ? "video-note" : "audio-note");

const parseTags = (raw: unknown): string[] => {
  try {
    const value = JSON.parse(typeof raw === "string" && raw ? raw : "[]");
    return Array.isArray(value) ? normalizeTags(value, HIERARCHICAL) : [];
  } catch {
    return [];
  }
};

const parseMeta = (raw: string, kind: MediaNoteKind): VideoMetaInfo | AudioMetaInfo => {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
      return parsed as VideoMetaInfo | AudioMetaInfo;
    }
  } catch {
    // 损坏 JSON 回退空本地路径
  }
  return kind === "video" ? { type: "local", filePath: "" } : { type: "local", filePath: "" };
};

const parseSpeakers = (raw: string | null): string[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.values(parsed)
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map(v => v.trim());
    }
  } catch {
    return [];
  }
  return [];
};

const assertWatchStatus = (status: string): MediaWatchStatus => {
  if (!WATCH_STATUSES.includes(status as MediaWatchStatus)) {
    throw new Error(`未知的观看/收听状态：${status}`);
  }
  return status as MediaWatchStatus;
};

const safePrevStatus = (raw: string | null): Exclude<MediaWatchStatus, "archived"> => {
  if (raw && ACTIVE_STATUSES.has(raw as Exclude<MediaWatchStatus, "archived">)) {
    return raw as Exclude<MediaWatchStatus, "archived">;
  }
  return "watching";
};

const safeStatus = (raw: string | null): MediaWatchStatus =>
  raw && WATCH_STATUSES.includes(raw as MediaWatchStatus) ? (raw as MediaWatchStatus) : "unwatched";

function classifySource(
  meta: VideoMetaInfo | AudioMetaInfo,
  kind: MediaNoteKind
): {
  sourceKind: MediaSourceKind;
  sourceLabel: string;
  sourcePath: string;
  sourceMissing: boolean;
} {
  const rec = meta as Record<string, unknown>;
  const type = String(rec.type ?? "local");
  if (type === "recording") {
    const resourcePath =
      (typeof rec.resourcePath === "string" && rec.resourcePath) ||
      (typeof rec.filePath === "string" && rec.filePath) ||
      "";
    return {
      sourceKind: "recording",
      sourceLabel: "内置录音",
      sourcePath: resourcePath,
      sourceMissing: false,
    };
  }
  if (type === "local") {
    const filePath = typeof rec.filePath === "string" ? rec.filePath : "";
    const ext = extname(filePath).replace(".", "").toUpperCase();
    return {
      sourceKind: "local",
      sourceLabel: ext ? `本地 ${ext}` : kind === "video" ? "本地视频" : "本地音频",
      sourcePath: filePath,
      sourceMissing: Boolean(filePath) && !existsSync(filePath),
    };
  }
  if (type === "remote") {
    const url = typeof rec.url === "string" ? rec.url : "";
    return {
      sourceKind: "remote",
      sourceLabel: "远程链接",
      sourcePath: url,
      sourceMissing: false,
    };
  }
  const pluginLabel =
    (typeof rec.pluginName === "string" && rec.pluginName) ||
    (typeof rec.platform === "string" && rec.platform) ||
    (typeof rec.pluginId === "string" && rec.pluginId) ||
    type;
  const sourcePath =
    (typeof rec.url === "string" && rec.url) ||
    (typeof rec.sourceUrl === "string" && rec.sourceUrl) ||
    "";
  return {
    sourceKind: "plugin",
    sourceLabel: pluginLabel,
    sourcePath,
    sourceMissing: false,
  };
}

function resolveTitle(
  rowTitle: string | null,
  projectItemTitle: string | undefined,
  meta: VideoMetaInfo | AudioMetaInfo,
  linkedProjects: MediaLinkedProject[],
  kind: MediaNoteKind,
  id: number
): string {
  const own = rowTitle?.trim();
  if (own) return own;
  const fromItem = projectItemTitle?.trim();
  if (fromItem) return fromItem;
  const sourceTitle = mediaSourceTitle(meta);
  if (sourceTitle) return sourceTitle;
  if (linkedProjects.length > 0 && linkedProjects[0].title) {
    return `${linkedProjects[0].title} · ${kind === "video" ? "视频" : "音频"}`;
  }
  return `${kind === "video" ? "视频笔记" : "音频笔记"} #${id}`;
}

/** 打开详情播放时：从未看/未听自动进入在看/在听；已完成与归档不回退 */
export function mediaStatusAfterOpen(status: MediaWatchStatus): MediaWatchStatus {
  return status === "unwatched" ? "watching" : status;
}

/** 播放进度推进：仅从在看/在听触发自动完播（≥ 92% 或距结尾 ≤ 30 秒，且总时长 ≥ 10 秒） */
export function mediaStatusAfterProgress(
  status: MediaWatchStatus,
  positionMs: number,
  durationMs: number | null
): { status: MediaWatchStatus; autoCompleted: boolean } {
  let next = status;
  if (next === "unwatched" && positionMs > 0) {
    next = "watching";
  }
  if (next !== "watching" || durationMs == null || durationMs < 10_000) {
    return { status: next, autoCompleted: false };
  }
  const nearEnd =
    positionMs > 0 &&
    (positionMs / durationMs >= 0.92 || (durationMs > 30_000 && durationMs - positionMs <= 30_000));
  if (nearEnd) {
    return { status: "done", autoCompleted: true };
  }
  return { status: next, autoCompleted: false };
}

/** 取消归档恢复状态：优先恢复归档前记录的 prev_watch_status */
export function mediaRestoredStatus(
  prevStatus: string | null,
  lastOpenTime: number | null
): Exclude<MediaWatchStatus, "archived"> {
  if (prevStatus && ACTIVE_STATUSES.has(prevStatus as Exclude<MediaWatchStatus, "archived">)) {
    return prevStatus as Exclude<MediaWatchStatus, "archived">;
  }
  return lastOpenTime == null ? "unwatched" : "watching";
}

function buildLinkedProjectsMap(db: Database.Database): {
  videoLinks: Map<number, MediaLinkedProject[]>;
  audioLinks: Map<number, MediaLinkedProject[]>;
  videoItemTitles: Map<number, string>;
  audioItemTitles: Map<number, string>;
  projects: Array<{ id: number; title: string }>;
} {
  const projects = db
    .prepare(
      "SELECT id, title FROM project WHERE COALESCE(archived, 0) = 0 ORDER BY update_time DESC"
    )
    .all() as Array<{ id: number; title: string }>;
  const projectMap = new Map<number, string>();
  const allProjects = db.prepare("SELECT id, title FROM project").all() as Array<{
    id: number;
    title: string;
  }>;
  for (const p of allProjects) projectMap.set(p.id, p.title);

  const videoLinks = new Map<number, MediaLinkedProject[]>();
  const audioLinks = new Map<number, MediaLinkedProject[]>();
  const videoItemTitles = new Map<number, string>();
  const audioItemTitles = new Map<number, string>();

  const rows = db
    .prepare(
      `SELECT id, title, project_item_type, ref_type, ref_id, projects
       FROM project_item
       WHERE project_item_type IN ('video-note', 'audio-note')
          OR ref_type IN ('video-note', 'audio-note')
       ORDER BY update_time DESC`
    )
    .all() as Array<{
    id: number;
    title: string | null;
    project_item_type: string | null;
    ref_type: string | null;
    ref_id: number | null;
    projects: string | null;
  }>;

  for (const row of rows) {
    if (!row.ref_id) continue;
    const isVideo = row.project_item_type === "video-note" || row.ref_type === "video-note";
    const targetMap = isVideo ? videoLinks : audioLinks;
    const titleMap = isVideo ? videoItemTitles : audioItemTitles;
    const itemTitle = row.title?.trim();
    if (itemTitle && !titleMap.has(row.ref_id)) {
      titleMap.set(row.ref_id, itemTitle);
    }
    let projectIds: number[] = [];
    try {
      const parsed = JSON.parse(row.projects || "[]");
      if (Array.isArray(parsed)) {
        projectIds = parsed.map(Number).filter(n => Number.isSafeInteger(n) && n > 0);
      }
    } catch {
      projectIds = [];
    }
    const existing = targetMap.get(row.ref_id) ?? [];
    for (const pid of projectIds) {
      const title = projectMap.get(pid);
      if (title && !existing.some(e => e.id === pid)) {
        existing.push({ id: pid, title, itemId: row.id });
      }
    }
    targetMap.set(row.ref_id, existing);
  }

  return { videoLinks, audioLinks, videoItemTitles, audioItemTitles, projects };
}

function buildEntry(
  row: RawMediaRow,
  kind: MediaNoteKind,
  noteCount: number,
  linkedProjects: MediaLinkedProject[],
  projectItemTitle?: string
): MediaNoteEntry {
  const metaInfo = parseMeta(row.meta_info, kind);
  const source = classifySource(metaInfo, kind);
  const hasTranscript =
    Boolean(row.transcript && row.transcript.trim().length > 0) ||
    Boolean(row.transcript_segments && row.transcript_segments.trim().length > 2);
  const storedCover = kind === "video" ? (row.cover_path ?? "").trim() : "";
  let validStoredCover = /^https?:\/\//i.test(storedCover) ? storedCover : "";
  let coverRevision: string | undefined;
  if (storedCover && !validStoredCover) {
    try {
      const stat = statSync(storedCover);
      if (stat.isFile()) {
        validStoredCover = storedCover;
        coverRevision = String(stat.mtimeMs);
      }
    } catch {
      // 缓存缺失时允许重新抽帧。
    }
  }
  const coverField = (metaInfo as Record<string, unknown>)[
    kind === "video" ? "thumbnail" : "cover"
  ];
  const metaCover = typeof coverField === "string" ? coverField.trim() : "";
  return {
    key: `${kind}:${row.id}`,
    kind,
    id: row.id,
    title: resolveTitle(row.title, projectItemTitle, metaInfo, linkedProjects, kind, row.id),
    author: (row.author ?? "").trim(),
    venue: (row.venue ?? "").trim(),
    memo: (row.memo ?? "").trim(),
    tags: parseTags(row.tags),
    watchStatus: safeStatus(row.watch_status),
    prevWatchStatus: safePrevStatus(row.prev_watch_status),
    durationMs: row.duration_ms ?? null,
    lastPositionMs: Math.max(0, row.last_position_ms ?? 0),
    lastOpenTime: row.last_open_time ?? null,
    createTime: row.create_time,
    updateTime: row.update_time,
    sourceKind: source.sourceKind,
    sourceLabel: source.sourceLabel,
    sourcePath: source.sourcePath,
    sourceMissing: source.sourceMissing,
    coverPath: validStoredCover || metaCover,
    coverRevision,
    contentHash: (row.content_hash ?? "").trim(),
    transcriptStatus: hasTranscript ? "ready" : "none",
    noteCount,
    speakers: parseSpeakers(row.speakers),
    linkedProjects,
    metaInfo,
  };
}

export default class MediaNoteLibraryTable {
  static getListenEvents() {
    return {
      "media-note:list": this.list.bind(this),
      "media-note:get": this.getOne.bind(this),
      "media-note:save-transcript-if-empty": this.saveTranscriptIfEmpty.bind(this),
      "media-note:patch-meta": this.patchMeta.bind(this),
      "media-note:batch-update": this.batchUpdate.bind(this),
      "media-note:record-open": this.recordOpen.bind(this),
      "media-note:record-progress": this.recordProgress.bind(this),
      "media-note:rename-tag": this.renameTag.bind(this),
      "media-note:delete-tag": this.deleteTag.bind(this),
      "media-note:delete-impact": this.deleteImpact.bind(this),
      "media-note:delete-batch": asynchronousDatabaseCommand(
        async (db: Database.Database, refs: MediaNoteRef[], ctx: CommandContext) =>
          this.deleteBatch(db, refs, ctx)
      ),
      "media-note:delete-selected": asynchronousDatabaseCommand(
        async (
          db: Database.Database,
          refs: MediaNoteRef[],
          operationId: string,
          ctx: CommandContext
        ) => this.deleteSelected(db, refs, operationId, ctx)
      ),
      "media-note:link-to-project": this.linkToProject.bind(this),
      "media-note:relink-local": asynchronousDatabaseCommand(this.relinkLocal.bind(this)),
      "media-note:create-item": asynchronousDatabaseCommand(this.createItem.bind(this)),
      "media-note:scan-folder": asynchronousDatabaseCommand(this.scanFolder.bind(this)),
      "media-note:cancel-folder-scan": asynchronousDatabaseCommand(
        async (db: Database.Database, cursor: string) => cancelMediaFolderScan(db, cursor)
      ),
      "media-note:import-folder-items": asynchronousDatabaseCommand(
        this.importFolderItems.bind(this)
      ),
      "media-note:save-cover": asynchronousDatabaseCommand(this.saveCover.bind(this)),
    };
  }

  static getCoverFilePath(db: Database.Database, id: number): string {
    const dbName = basename(db.name).replace(/\.db$/, "");
    return join(dirname(db.name), "media-covers", dbName, `${id}.webp`);
  }

  /** 保存视频抽取的关键帧封面并顺带补齐时长（不动 update_time） */
  static async saveCover(
    db: Database.Database,
    payload: MediaCoverSave
  ): Promise<{ coverPath: string }> {
    if (db.inTransaction) throw new Error("封面保存必须在独立事务中执行");
    if (
      !Number.isSafeInteger(payload.id) ||
      payload.id <= 0 ||
      typeof payload.expectedSourcePath !== "string" ||
      !payload.expectedSourcePath ||
      !(payload.image instanceof Uint8Array) ||
      !payload.image.length ||
      payload.image.byteLength > 2 * 1024 * 1024
    )
      throw new Error("无效的视频封面");
    const input = Buffer.from(payload.image);
    if (input.toString("ascii", 0, 4) !== "RIFF" || input.toString("ascii", 8, 12) !== "WEBP")
      throw new Error("封面必须是 WebP 图片");
    const image = await sharp(input, { limitInputPixels: 4096 * 4096 })
      .resize(480, 270, { fit: "cover" })
      .webp({ quality: 82 })
      .toBuffer();
    if (!db.open) throw new Error("资料库连接已关闭");
    if (db.inTransaction) throw new Error("封面保存必须在独立事务中执行");
    const row = db
      .prepare("SELECT meta_info, content_hash FROM video_notes WHERE id = ?")
      .get(payload.id) as { meta_info: string; content_hash: string | null } | undefined;
    if (!row) throw new Error("视频条目不存在");
    const meta = parseMeta(row.meta_info, "video");
    if (
      meta.type !== "local" ||
      meta.filePath !== payload.expectedSourcePath ||
      (row.content_hash ?? "") !== payload.expectedContentHash
    )
      throw new Error("音视频来源已变更");
    if (!db.name || db.name === ":memory:") return { coverPath: "" };
    const coverPath = this.getCoverFilePath(db, payload.id);
    const temporary = `${coverPath}.${randomUUID()}.tmp`;
    const backup = `${temporary}.backup`;
    mkdirSync(dirname(coverPath), { recursive: true });
    const duration = Math.round(Number(payload.durationMs));
    const dur = Number.isSafeInteger(duration) && duration > 0 ? duration : null;
    let published = false;
    let committed = false;
    try {
      writeFileSync(temporary, image, { flag: "wx" });
      db.transaction(() => {
        db.prepare(`UPDATE video_notes SET cover_path = ?,
          duration_ms = CASE WHEN duration_ms > 0 THEN duration_ms ELSE ? END WHERE id = ?`).run(
          coverPath,
          dur,
          payload.id
        );
        if (existsSync(coverPath)) renameSync(coverPath, backup);
        renameSync(temporary, coverPath);
        published = true;
      })();
      committed = true;
    } catch (error) {
      if (existsSync(backup)) renameSync(backup, coverPath);
      else if (published) rmSync(coverPath, { force: true });
      throw error;
    } finally {
      for (const path of committed ? [temporary, backup] : [temporary]) {
        try {
          rmSync(path, { force: true });
        } catch (error) {
          log.warn("[media-note] 封面临时文件清理失败", error);
        }
      }
    }
    return { coverPath };
  }

  static saveTranscriptIfEmpty(
    db: Database.Database,
    payload: MediaTranscriptSave
  ): MediaNoteEntry | null {
    return db.transaction(() => {
      const row = db
        .prepare(`SELECT * FROM ${tableName(payload.kind)} WHERE id = ?`)
        .get(payload.id) as RawMediaRow | undefined;
      if (
        !row ||
        row.update_time !== payload.expectedUpdateTime ||
        (row.content_hash ?? "") !== payload.expectedContentHash ||
        Boolean(row.transcript?.trim()) ||
        Boolean(row.transcript_segments && row.transcript_segments.trim().length > 2) ||
        mediaSourceFingerprint(payload.kind, parseMeta(row.meta_info, payload.kind)) !==
          payload.expectedSource
      )
        return null;
      if (payload.kind === "video") VideoNoteTable.updateTranscript(db, payload);
      else AudioNoteTable.updateTranscript(db, payload);
      return this.getOne(db, payload);
    })();
  }

  static list(db: Database.Database): MediaNoteListResponse {
    const videoCounts = new Map<number, number>();
    for (const r of db
      .prepare(
        "SELECT video_note_id AS id, COUNT(*) AS cnt FROM video_note_item GROUP BY video_note_id"
      )
      .all() as Array<{ id: number; cnt: number }>) {
      videoCounts.set(r.id, r.cnt);
    }

    const audioCounts = new Map<number, number>();
    for (const r of db
      .prepare("SELECT source_id AS id, COUNT(*) AS cnt FROM audio_note_entries GROUP BY source_id")
      .all() as Array<{ id: number; cnt: number }>) {
      audioCounts.set(r.id, r.cnt);
    }

    const { videoLinks, audioLinks, videoItemTitles, audioItemTitles, projects } =
      buildLinkedProjectsMap(db);

    const videoRows = db
      .prepare(
        `SELECT id, create_time, update_time, meta_info, transcript, transcript_segments, speakers,
                title, tags, watch_status, prev_watch_status, author, venue, memo,
                duration_ms, last_position_ms, last_open_time, cover_path, content_hash
         FROM video_notes`
      )
      .all() as RawMediaRow[];

    const audioRows = db
      .prepare(
        `SELECT id, create_time, update_time, meta_info, transcript, transcript_segments, speakers,
                title, tags, watch_status, prev_watch_status, author, venue, memo,
                duration_ms, last_position_ms, last_open_time, content_hash
         FROM audio_note_sources`
      )
      .all() as RawMediaRow[];

    const items: MediaNoteEntry[] = [
      ...videoRows.map(r =>
        buildEntry(
          r,
          "video",
          videoCounts.get(r.id) ?? 0,
          videoLinks.get(r.id) ?? [],
          videoItemTitles.get(r.id)
        )
      ),
      ...audioRows.map(r =>
        buildEntry(
          r,
          "audio",
          audioCounts.get(r.id) ?? 0,
          audioLinks.get(r.id) ?? [],
          audioItemTitles.get(r.id)
        )
      ),
    ];

    items.sort((a, b) => (b.lastOpenTime ?? b.updateTime) - (a.lastOpenTime ?? a.updateTime));
    return { items, projects };
  }

  static getOne(db: Database.Database, ref: MediaNoteRef): MediaNoteEntry | null {
    const tbl = tableName(ref.kind);
    const extra = ref.kind === "video" ? ", cover_path" : "";
    const row = db
      .prepare(
        `SELECT id, create_time, update_time, meta_info, transcript, transcript_segments, speakers,
                title, tags, watch_status, prev_watch_status, author, venue, memo,
                duration_ms, last_position_ms, last_open_time, content_hash${extra}
         FROM ${tbl} WHERE id = ?`
      )
      .get(ref.id) as RawMediaRow | undefined;
    if (!row) return null;

    const noteCountRow =
      ref.kind === "video"
        ? (db
            .prepare("SELECT COUNT(*) AS cnt FROM video_note_item WHERE video_note_id = ?")
            .get(ref.id) as { cnt: number })
        : (db
            .prepare("SELECT COUNT(*) AS cnt FROM audio_note_entries WHERE source_id = ?")
            .get(ref.id) as { cnt: number });
    const { videoLinks, audioLinks, videoItemTitles, audioItemTitles } = buildLinkedProjectsMap(db);
    const links =
      ref.kind === "video" ? (videoLinks.get(ref.id) ?? []) : (audioLinks.get(ref.id) ?? []);
    const itemTitle =
      ref.kind === "video" ? videoItemTitles.get(ref.id) : audioItemTitles.get(ref.id);
    return buildEntry(row, ref.kind, noteCountRow?.cnt ?? 0, links, itemTitle);
  }

  /** 元数据编辑：不动 update_time */
  static patchMeta(
    db: Database.Database,
    request: { ref: MediaNoteRef; patch: MediaNoteMetaPatch }
  ): MediaNoteEntry {
    const { ref, patch } = request;
    const tbl = tableName(ref.kind);
    const current = db.prepare(`SELECT watch_status FROM ${tbl} WHERE id = ?`).get(ref.id) as
      | { watch_status: string }
      | undefined;
    if (!current) throw new Error("音视频条目不存在或已被删除");

    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (col: string, val: unknown) => {
      sets.push(`${col} = ?`);
      values.push(val);
    };

    if (patch.title !== undefined) set("title", patch.title.trim());
    if (patch.tags !== undefined)
      set("tags", JSON.stringify(normalizeTags(patch.tags, HIERARCHICAL)));
    if (patch.watchStatus !== undefined) {
      const next = assertWatchStatus(patch.watchStatus);
      const cur = safeStatus(current.watch_status);
      if (next === "archived" && cur !== "archived") {
        set("prev_watch_status", cur);
      }
      set("watch_status", next);
      if (cur === "done" && (next === "watching" || next === "unwatched"))
        set("auto_complete_suppressed", 1);
      if (next === "done") set("auto_complete_suppressed", 0);
    }
    if (patch.author !== undefined) set("author", patch.author.trim());
    if (patch.venue !== undefined) set("venue", patch.venue.trim());
    if (patch.memo !== undefined) set("memo", patch.memo.trim());
    if (patch.durationMs !== undefined) set("duration_ms", patch.durationMs);
    if (patch.coverPath !== undefined && ref.kind === "video")
      set("cover_path", patch.coverPath.trim());
    if (patch.contentHash !== undefined) set("content_hash", patch.contentHash.trim());

    if (sets.length > 0) {
      db.transaction(() => {
        db.prepare(`UPDATE ${tbl} SET ${sets.join(", ")} WHERE id = ?`).run(...values, ref.id);
        Operation.insertOperation(db, opKind(ref.kind), "update", ref.id, Date.now());
      })();
    }
    const updated = this.getOne(db, ref);
    if (!updated) throw new Error("音视频条目不存在或已被删除");
    return updated;
  }

  /** 单事务批量改标签 / 状态（跨视频与音频，不动 update_time） */
  static batchUpdate(
    db: Database.Database,
    request: MediaNoteBatchUpdate
  ): { updatedKeys: string[]; skippedKeys: string[] } {
    const add = normalizeTags(request.addTags ?? [], HIERARCHICAL);
    const remove = new Set(normalizeTags(request.removeTags ?? [], HIERARCHICAL));
    const statusTarget =
      request.watchStatus === undefined || request.watchStatus === "unarchive"
        ? request.watchStatus
        : assertWatchStatus(request.watchStatus);

    const updatedKeys: string[] = [];
    const skippedKeys: string[] = [];
    const now = Date.now();

    db.transaction(() => {
      for (const ref of request.refs) {
        const key = `${ref.kind}:${ref.id}`;
        const tbl = tableName(ref.kind);
        const row = db
          .prepare(
            `SELECT tags, watch_status, prev_watch_status, last_open_time FROM ${tbl} WHERE id = ?`
          )
          .get(ref.id) as
          | {
              tags: string | null;
              watch_status: string | null;
              prev_watch_status: string | null;
              last_open_time: number | null;
            }
          | undefined;
        if (!row) {
          skippedKeys.push(key);
          continue;
        }

        const sets: string[] = [];
        const values: unknown[] = [];

        if (add.length || remove.size) {
          const curTags = parseTags(row.tags);
          const nextTags = normalizeTags(
            [...curTags.filter(t => !remove.has(t)), ...add],
            HIERARCHICAL
          );
          if (!sameTags(curTags, nextTags)) {
            sets.push("tags = ?");
            values.push(JSON.stringify(nextTags));
          }
        }

        if (statusTarget !== undefined) {
          const cur = safeStatus(row.watch_status);
          const next =
            statusTarget === "unarchive"
              ? mediaRestoredStatus(row.prev_watch_status, row.last_open_time)
              : statusTarget;
          if (next !== cur) {
            if (cur === "done" && (next === "watching" || next === "unwatched")) {
              sets.push("auto_complete_suppressed = ?");
              values.push(1);
            }
            if (next === "done") {
              sets.push("auto_complete_suppressed = ?");
              values.push(0);
            }
            if (next === "archived" && cur !== "archived") {
              sets.push("prev_watch_status = ?");
              values.push(cur);
            }
            sets.push("watch_status = ?");
            values.push(next);
          }
        }

        if (sets.length > 0) {
          db.prepare(`UPDATE ${tbl} SET ${sets.join(", ")} WHERE id = ?`).run(...values, ref.id);
          Operation.insertOperation(db, opKind(ref.kind), "update", ref.id, now);
        }
        updatedKeys.push(key);
      }
    })();

    return { updatedKeys, skippedKeys };
  }

  /** 打开详情页记录：不动 update_time */
  static recordOpen(db: Database.Database, ref: MediaNoteRef): { watchStatus: MediaWatchStatus } {
    const tbl = tableName(ref.kind);
    const row = db.prepare(`SELECT watch_status FROM ${tbl} WHERE id = ?`).get(ref.id) as
      | { watch_status: string | null }
      | undefined;
    if (!row) throw new Error("音视频条目不存在");
    const next = mediaStatusAfterOpen(safeStatus(row.watch_status));
    db.prepare(`UPDATE ${tbl} SET last_open_time = ?, watch_status = ? WHERE id = ?`).run(
      Date.now(),
      next,
      ref.id
    );
    return { watchStatus: next };
  }

  /** 播放进度上报与半自动完播：严禁修改 update_time */
  static recordProgress(db: Database.Database, payload: MediaProgressPayload): MediaProgressResult {
    if (
      !Number.isFinite(payload.positionMs) ||
      (payload.durationMs != null && !Number.isFinite(payload.durationMs))
    )
      throw new Error("播放进度无效");
    const tbl = tableName(payload.kind);
    const row = db
      .prepare(
        `SELECT watch_status, duration_ms, auto_complete_suppressed FROM ${tbl} WHERE id = ?`
      )
      .get(payload.id) as
      | {
          watch_status: string | null;
          duration_ms: number | null;
          auto_complete_suppressed: number;
        }
      | undefined;
    if (!row) throw new Error("音视频条目不存在");

    const safePos = Math.max(0, Math.round(payload.positionMs));
    const totalMs =
      payload.durationMs && payload.durationMs > 0
        ? Math.round(payload.durationMs)
        : row.duration_ms;
    const played = payload.allowAutoComplete === true;
    const suppressed =
      row.auto_complete_suppressed === 1 &&
      !(
        played &&
        totalMs != null &&
        totalMs > 0 &&
        !mediaStatusAfterProgress("watching", safePos, totalMs).autoCompleted
      );
    const canComplete = played && !suppressed;
    const { status: candidate, autoCompleted: completed } = mediaStatusAfterProgress(
      safeStatus(row.watch_status),
      safePos,
      totalMs
    );

    const autoCompleted = canComplete && completed;
    const nextStatus = completed && !canComplete ? safeStatus(row.watch_status) : candidate;
    const lastOpenTime = Date.now();
    db.prepare(
      `UPDATE ${tbl}
       SET last_position_ms = ?, last_open_time = ?, duration_ms = COALESCE(?, duration_ms), watch_status = ?, auto_complete_suppressed = ?
       WHERE id = ?`
    ).run(safePos, lastOpenTime, totalMs, nextStatus, Number(suppressed), payload.id);

    return {
      kind: payload.kind,
      id: payload.id,
      watchStatus: nextStatus,
      autoCompleted,
      lastPositionMs: safePos,
      durationMs: totalMs,
      lastOpenTime,
    };
  }

  /** 层级标签重命名（双表级联，不动 update_time） */
  static renameTag(
    db: Database.Database,
    request: { from: string; to: string }
  ): { affected: number } {
    const from = normalizeTags([request.from], HIERARCHICAL)[0];
    const to = normalizeTags([request.to], HIERARCHICAL)[0];
    if (!from || !to || from === to) return { affected: 0 };

    let affected = 0;
    const now = Date.now();
    db.transaction(() => {
      for (const kind of ["video", "audio"] as const) {
        const tbl = tableName(kind);
        const rows = db.prepare(`SELECT id, tags FROM ${tbl}`).all() as Array<{
          id: number;
          tags: string | null;
        }>;
        for (const row of rows) {
          const cur = parseTags(row.tags);
          const next = renameTagInList(cur, from, to, HIERARCHICAL);
          if (sameTags(cur, next)) continue;
          db.prepare(`UPDATE ${tbl} SET tags = ? WHERE id = ?`).run(JSON.stringify(next), row.id);
          Operation.insertOperation(db, opKind(kind), "update", row.id, now);
          affected += 1;
        }
      }
    })();
    return { affected };
  }

  /** 层级标签删除（双表级联，不动 update_time） */
  static deleteTag(db: Database.Database, request: { tag: string }): { affected: number } {
    const target = normalizeTags([request.tag], HIERARCHICAL)[0];
    if (!target) return { affected: 0 };

    let affected = 0;
    const now = Date.now();
    db.transaction(() => {
      for (const kind of ["video", "audio"] as const) {
        const tbl = tableName(kind);
        const rows = db.prepare(`SELECT id, tags FROM ${tbl}`).all() as Array<{
          id: number;
          tags: string | null;
        }>;
        for (const row of rows) {
          const cur = parseTags(row.tags);
          const next = removeTagFromList(cur, target, HIERARCHICAL);
          if (sameTags(cur, next)) continue;
          db.prepare(`UPDATE ${tbl} SET tags = ? WHERE id = ?`).run(JSON.stringify(next), row.id);
          Operation.insertOperation(db, opKind(kind), "update", row.id, now);
          affected += 1;
        }
      }
    })();
    return { affected };
  }

  /** 删除影响评估：汇总关联项目、总笔记数、被他处共享的笔记数、跨文档引用数 */
  static deleteImpact(db: Database.Database, refs: MediaNoteRef[]): MediaNoteDeleteImpact {
    const { videoLinks, audioLinks } = buildLinkedProjectsMap(db);
    const linkedProjectMap = new Map<number, string>();
    const contentIds = new Set<number>();
    const refDocs = new Set<string>();

    for (const ref of refs) {
      const links =
        ref.kind === "video" ? (videoLinks.get(ref.id) ?? []) : (audioLinks.get(ref.id) ?? []);
      for (const p of links) linkedProjectMap.set(p.id, p.title);

      const noteRows =
        ref.kind === "video"
          ? (db
              .prepare("SELECT content_id FROM video_note_item WHERE video_note_id = ?")
              .all(ref.id) as Array<{ content_id: number }>)
          : (db
              .prepare("SELECT content_id FROM audio_note_entries WHERE source_id = ?")
              .all(ref.id) as Array<{ content_id: number }>);
      for (const n of noteRows) contentIds.add(n.content_id);

      try {
        const identity = ContentIdentityTable.reference(db, opKind(ref.kind), ref.id);
        const docRows = db
          .prepare(
            `SELECT DISTINCT r.document_id AS documentId FROM content_entity_relations r
             JOIN content_documents d ON d.document_id = r.document_id
             WHERE r.source_id = ? AND r.entity_kind = ? AND r.entity_id = ?`
          )
          .all(identity.sourceId, identity.kind, identity.entityId) as Array<{
          documentId: string;
        }>;
        for (const r of docRows) refDocs.add(`doc:${r.documentId}`);

        const boardRows = db
          .prepare(
            `SELECT DISTINCT document_id AS documentId FROM whiteboard_entity_relations
             WHERE source_id = ? AND entity_kind = ? AND entity_id = ?`
          )
          .all(identity.sourceId, identity.kind, identity.entityId) as Array<{
          documentId: string;
        }>;
        for (const r of boardRows) refDocs.add(`board:${r.documentId}`);
      } catch {
        // 尚无跨文档身份登记的条目不计引用
      }
    }

    const contentList = Array.from(contentIds);
    const located = contentList.length ? EntitySearchTable.locateAll(db, contentList) : new Map();
    const sharedNotes = contentList.filter(id => (located.get(id)?.length ?? 0) > 0).length;

    return {
      linkedProjects: Array.from(linkedProjectMap.entries()).map(([id, title]) => ({ id, title })),
      noteCount: contentList.length,
      sharedNotes,
      references: refDocs.size,
      collaborativeNotes: contentList.filter(id => findCollaborationBinding(db, id)).length,
    };
  }

  /** 库内彻底删除：先清理指向它们的项目引用条目，再删除底层音视频与无他处引用的正文 */
  static deleteSelected(
    db: Database.Database,
    refs: MediaNoteRef[],
    operationId: string,
    ctx: CommandContext
  ) {
    if (!Array.isArray(refs) || refs.length === 0 || refs.length > 50_000)
      throw new Error("删除范围无效");
    const unique = [...new Map(refs.map(ref => [`${ref.kind}:${ref.id}`, ref])).values()];
    for (const ref of unique) {
      if (
        !Number.isSafeInteger(ref.id) ||
        ref.id <= 0 ||
        (ref.kind !== "video" && ref.kind !== "audio")
      )
        throw new Error("音视频条目无效");
      const rows =
        ref.kind === "video"
          ? db.prepare("SELECT content_id FROM video_note_item WHERE video_note_id=?").all(ref.id)
          : db.prepare("SELECT content_id FROM audio_note_entries WHERE source_id=?").all(ref.id);
      for (const row of rows as Array<{ content_id: number }>)
        assertContentIsLocal(db, row.content_id);
    }
    const titles = new Map(
      unique.map(ref => [`${ref.kind}:${ref.id}`, this.getOne(db, ref)?.title ?? String(ref.id)])
    );
    return executeBatchDeletion(
      unique,
      operationId,
      ctx,
      ref => ({
        id: `${ref.kind}:${ref.id}`,
        title: titles.get(`${ref.kind}:${ref.id}`) ?? String(ref.id),
      }),
      ref => {
        this.deleteBatch(db, [ref], ctx);
      }
    );
  }

  static deleteBatch(
    db: Database.Database,
    refs: MediaNoteRef[],
    ctx: CommandContext = fallbackCommandContext
  ): { deleted: number } {
    if (db.inTransaction) throw new Error("音视频删除必须在独立事务中执行");
    const effects: Array<() => void> = [];
    const afterCommit = (effect: () => void) => {
      effects.push(effect);
    };
    const deferred: CommandContext = {
      broadcastAll: (channel, ...args) => afterCommit(() => ctx.broadcastAll(channel, ...args)),
      broadcastOthers: (channel, ...args) =>
        afterCommit(() => ctx.broadcastOthers(channel, ...args)),
    };
    const deleted = db.transaction(() => {
      let count = 0;
      for (const ref of refs) {
        const type = opKind(ref.kind);
        const items = db
          .prepare(
            "SELECT id FROM project_item WHERE (project_item_type = ? OR ref_type = ?) AND ref_id = ?"
          )
          .all(type, type, ref.id) as Array<{ id: number }>;
        for (const item of items) ProjectTable.removeMediaNoteItem(db, item.id, deferred);
        const removed =
          ref.kind === "video"
            ? VideoNoteTable.deleteVideoNote(db, ref.id, ctx, afterCommit)
            : AudioNoteTable.remove(db, ref.id, ctx, afterCommit);
        count += removed;
        if (ref.kind === "video" && removed > 0 && db.name && db.name !== ":memory:") {
          const coverFile = this.getCoverFilePath(db, ref.id);
          afterCommit(() => {
            try {
              rmSync(coverFile, { force: true });
            } catch {
              // 忽略封面缓存清理失败
            }
          });
        }
      }
      return count;
    })();
    for (const effect of effects) effect();
    return { deleted };
  }

  /** 将音视频作为引用关联到指定项目 */
  static linkToProject(
    db: Database.Database,
    request: { refs: MediaNoteRef[]; projectId: number; parentItemId?: number }
  ): { linked: number; skipped: number } {
    let linked = 0;
    let skipped = 0;
    db.transaction(() => {
      if (!ProjectTable.getProject(db, request.projectId)) throw new Error("项目不存在");
      if (request.parentItemId) {
        const parent = ProjectTable.getProjectItem(db, request.parentItemId);
        if (!parent?.projects.includes(request.projectId)) throw new Error("项目目标已变更");
      }
      for (const ref of request.refs) {
        const entry = this.getOne(db, ref);
        if (!entry) {
          skipped += 1;
          continue;
        }
        if (entry.linkedProjects.some(p => p.id === request.projectId)) {
          skipped += 1;
          continue;
        }
        const itemType =
          ref.kind === "video" ? EProjectItemType.VideoNote : EProjectItemType.AudioNote;
        const input: CreateProjectItem = {
          title: entry.title,
          content: [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }],
          children: [],
          refType: itemType,
          refId: ref.id,
          projectItemType: itemType,
          count: 0,
          whiteboardContentId: 0,
        };
        if (request.parentItemId) ProjectTable.addChildProjectItem(db, request.parentItemId, input);
        else ProjectTable.addRootProjectItem(db, request.projectId, input);
        linked += 1;
      }
    })();
    return { linked, skipped };
  }

  /** 重新定位本地缺失音视频文件 */
  static async relinkLocal(
    db: Database.Database,
    payload: { ref: MediaNoteRef; filePath: string },
    ctx: CommandContext = fallbackCommandContext
  ): Promise<MediaNoteEntry> {
    if (!payload.filePath || !existsSync(payload.filePath)) {
      throw new Error("所选文件不存在");
    }
    const tbl = tableName(payload.ref.kind);
    const row = db.prepare(`SELECT meta_info FROM ${tbl} WHERE id = ?`).get(payload.ref.id) as
      | { meta_info: string }
      | undefined;
    if (!row) throw new Error("音视频条目不存在");
    const meta = parseMeta(row.meta_info, payload.ref.kind);
    if (meta.type !== "local") throw new Error("只有本地音视频可以重新定位");
    const nextMeta = { ...meta, filePath: payload.filePath };
    const nextHash = await mediaFileHash(payload.filePath, { available: () => db.open });
    db.transaction(() => {
      const result = db
        .prepare(`UPDATE ${tbl} SET meta_info = ?, content_hash = ? WHERE id = ? AND meta_info = ?`)
        .run(JSON.stringify(nextMeta), nextHash, payload.ref.id, row.meta_info);
      if (result.changes !== 1) throw new Error("音视频来源已变更，请重新选择文件");
      Operation.insertOperation(db, opKind(payload.ref.kind), "update", payload.ref.id, Date.now());
    })();
    const updated = this.getOne(db, payload.ref);
    if (!updated) throw new Error("音视频条目不存在");
    ctx.broadcastAll(
      payload.ref.kind === "video" ? "video-source:updated" : "audio-source:updated",
      {
        databaseName: basename(db.name),
        videoNoteId: payload.ref.id,
        audioNoteId: payload.ref.id,
        metaInfo: nextMeta,
      }
    );
    return updated;
  }

  private static async existingLocal(
    db: Database.Database,
    filePath: string,
    hash: string,
    signal?: AbortSignal
  ): Promise<MediaNoteRef | undefined> {
    for (const kind of ["video", "audio"] as const) {
      signal?.throwIfAborted();
      const rows = db
        .prepare(`SELECT id, meta_info, content_hash FROM ${tableName(kind)}`)
        .all() as Array<{ id: number; meta_info: string; content_hash: string }>;
      for (const row of rows) {
        signal?.throwIfAborted();
        const meta = parseMeta(row.meta_info, kind);
        if (meta.type !== "local" || typeof meta.filePath !== "string" || !meta.filePath) continue;
        try {
          const existingHash = await mediaFileHash(meta.filePath, {
            signal,
            available: () => db.open,
          });
          signal?.throwIfAborted();
          if (!db.open) throw new Error("资料库连接已关闭");
          const updated = db
            .prepare(
              `UPDATE ${tableName(kind)} SET content_hash = ? WHERE id = ? AND meta_info = ?`
            )
            .run(existingHash, row.id, row.meta_info);
          if (updated.changes > 0 && (existingHash === hash || meta.filePath === filePath))
            return { kind, id: row.id };
        } catch (error) {
          if (signal?.aborted) throw error;
          if (!db.open) throw new Error("资料库连接已关闭");
        }
      }
    }
    return undefined;
  }

  static async createItem(
    db: Database.Database,
    payload: MediaCreatePayload
  ): Promise<MediaCreateResult> {
    const tags = normalizeTags(payload.tags ?? [], HIERARCHICAL);
    const meta = payload.metaInfo;
    const contentHash =
      meta.type === "local" && typeof meta.filePath === "string"
        ? await mediaFileHash(meta.filePath, { available: () => db.open })
        : "";
    if (!db.open) throw new Error("资料库连接已关闭");
    if (contentHash && meta.type === "local" && typeof meta.filePath === "string") {
      const existing = await this.existingLocal(db, meta.filePath, contentHash);
      const entry = existing ? this.getOne(db, existing) : null;
      if (entry) return { ...entry, created: false };
    }
    return db.transaction(() => {
      if (!["local", "remote", "recording"].includes(meta.type)) {
        const fingerprint = mediaSourceFingerprint(payload.kind, meta);
        const existing = (
          db.prepare(`SELECT id, meta_info FROM ${tableName(payload.kind)}`).all() as Array<{
            id: number;
            meta_info: string;
          }>
        ).find(
          row =>
            mediaSourceFingerprint(payload.kind, parseMeta(row.meta_info, payload.kind)) ===
            fingerprint
        );
        const entry = existing ? this.getOne(db, { kind: payload.kind, id: existing.id }) : null;
        if (entry) return { ...entry, created: false };
      }
      if (contentHash) {
        for (const kind of ["video", "audio"] as const) {
          const row = db
            .prepare(`SELECT id FROM ${tableName(kind)} WHERE content_hash = ? LIMIT 1`)
            .get(contentHash) as { id: number } | undefined;
          const entry = row ? this.getOne(db, { kind, id: row.id }) : null;
          if (entry) return { ...entry, created: false };
        }
      }
      return { ...this.createPreparedItem(db, payload, tags, contentHash), created: true };
    })();
  }

  private static createPreparedItem(
    db: Database.Database,
    payload: MediaCreatePayload,
    tags: string[],
    contentHash: string
  ): MediaNoteEntry {
    const createdId = db.transaction(() => {
      const id =
        payload.kind === "video"
          ? VideoNoteTable.createEmptyVideoNote(db, payload.metaInfo as VideoMetaInfo).id
          : AudioNoteTable.create(db, payload.metaInfo as AudioMetaInfo).id;
      const tbl = tableName(payload.kind);
      db.prepare(
        `UPDATE ${tbl}
         SET title = ?, tags = ?, author = ?, venue = ?, memo = ?, duration_ms = COALESCE(?, duration_ms), content_hash = ?
         WHERE id = ?`
      ).run(
        (payload.title ?? "").trim(),
        JSON.stringify(tags),
        (payload.author ?? "").trim(),
        (payload.venue ?? "").trim(),
        (payload.memo ?? "").trim(),
        payload.durationMs ?? null,
        contentHash,
        id
      );
      Operation.insertOperation(db, opKind(payload.kind), "create", id, Date.now());
      return id;
    })();

    const entry = this.getOne(db, { kind: payload.kind, id: createdId });
    if (!entry) throw new Error("创建音视频条目失败");
    return entry;
  }

  static async scanFolder(
    db: Database.Database,
    request: { dirPath: string; cursor?: string; scanId?: string; maxFiles?: number }
  ): Promise<MediaFolderScanResult> {
    return scanMediaFolder(
      db,
      request,
      async (hash, path, signal) => Boolean(await this.existingLocal(db, path, hash, signal)),
      () => db.open
    );
  }

  static async importFolderItems(
    db: Database.Database,
    request: { items: MediaFolderScanEntry[]; mapSubdirs: boolean; extraTags?: string[] }
  ): Promise<{ imported: number; skipped: number }> {
    const extra = normalizeTags(request.extraTags ?? [], HIERARCHICAL);
    let imported = 0;
    let skipped = 0;
    for (const item of request.items) {
      if (!existsSync(item.filePath)) {
        skipped++;
        continue;
      }
      try {
        const result = await this.createItem(db, {
          kind: item.kind,
          metaInfo: { type: "local", filePath: item.filePath },
          title: item.fileName.replace(/\.[^.]+$/, ""),
          tags: normalizeTags(
            [...(request.mapSubdirs ? item.mappedTags : []), ...extra],
            HIERARCHICAL
          ),
        });
        if (result.created) imported++;
        else skipped++;
      } catch (error) {
        if (!db.open) throw error;
        skipped++;
      }
    }
    return { imported, skipped };
  }
}
