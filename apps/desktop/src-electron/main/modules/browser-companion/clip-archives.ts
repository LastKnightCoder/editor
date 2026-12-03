import { basename } from "node:path";
import type Database from "better-sqlite3";
import {
  CLIP_ENGINES,
  type ClipArchiveRecord,
  type ClipEngine,
  type ClipTargetKind,
} from "@tau/shared/browser-companion";
import { normalizeWebPageUrl, WEB_PAGE_LIMITS } from "@/entity/excerpt/web";
import type { SqliteRow } from "../../types/table";
import databaseModule from "../database";
import WebPageTable from "../tables/web-page";
import { liveWebArchives } from "../tables/web-archive";
const WEB_PAGE_LINEAGE_KIND = "web-page";
const CLIPPED_RELATION = "clipped_from";
export interface ClipArchiveMetaInput {
  url: string;
  pageTitle: string;
  target: ClipTargetKind;
  entityId: number;
  containerId?: number;
  engine: ClipEngine;
  translated?: boolean;
}

const parseAnchorMeta = (
  raw: unknown
): { engine?: ClipEngine; translated?: boolean; containerId?: number } => {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      engine: (CLIP_ENGINES as readonly unknown[]).includes(parsed.engine)
        ? (parsed.engine as ClipEngine)
        : undefined,
      translated: parsed.translated === true ? true : undefined,
      containerId:
        typeof parsed.containerId === "number" && Number.isSafeInteger(parsed.containerId)
          ? parsed.containerId
          : undefined,
    };
  } catch {
    return {};
  }
};

/** 查单个或一批 URL 在当前库里所有仍存在的归档记录（项目网页 / 文章 / 卡片 / Notebook） */
export function listArchivesForUrls(
  db: Database.Database,
  urls: string[]
): Map<string, ClipArchiveRecord[]> {
  const result = new Map<string, ClipArchiveRecord[]>();
  const uniqueUrls = [...new Set(urls.filter(Boolean))];
  if (uniqueUrls.length === 0) return result;

  const rows = db
    .prepare(`SELECT DISTINCT * FROM (${liveWebArchives})
    WHERE url IN (${uniqueUrls.map(() => "?").join(",")}) ORDER BY update_time DESC`)
    .all(...uniqueUrls) as SqliteRow[];
  const metadata = new Map<string, ReturnType<typeof parseAnchorMeta>>();
  const lineageRows = db
    .prepare(`SELECT src_id, dst_kind, dst_id, src_anchor FROM entity_lineage
    WHERE src_kind = 'web-page' AND relation = 'clipped_from'
      AND src_id IN (${uniqueUrls.map(() => "?").join(",")}) ORDER BY create_time DESC`)
    .all(...uniqueUrls) as SqliteRow[];
  for (const row of lineageRows) {
    const key = JSON.stringify([row.src_id, row.dst_kind, row.dst_id]);
    if (!metadata.has(key)) metadata.set(key, parseAnchorMeta(row.src_anchor));
  }
  for (const row of rows) {
    const target = row.target as ClipTargetKind;
    const kind =
      target === "project" ? "project-item" : target === "notebook" ? "vl-resource" : target;
    const meta = metadata.get(JSON.stringify([row.url, kind, String(row.entity_id)])) ?? {};
    const url = String(row.url);
    const list = result.get(url) ?? [];
    list.push({
      connectionId: databaseModule.commandConnection(basename(db.name)).connectionId,
      target,
      entityId: Number(row.entity_id),
      ...(row.container_id == null
        ? {}
        : {
            containerId: Number(row.container_id),
            containerTitle: String(row.container_title ?? ""),
          }),
      title:
        target === "notebook"
          ? String(row.title ?? "").replace(/\.md$/i, "")
          : String(row.title ?? ""),
      engine: meta.engine,
      translated: meta.translated,
      createdAt: Number(row.create_time),
      updatedAt: Number(row.update_time),
    });
    result.set(url, list);
  }

  for (const list of result.values()) {
    list.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  return result;
}

/** 与实体提交共用数据库事务，写入网页归档关联。 */
export function recordClipArchive(db: Database.Database, input: ClipArchiveMetaInput): void {
  const url = normalizeWebPageUrl(input.url);
  if (!url) throw new Error("url 必须是 http(s) 地址");
  if (!Number.isSafeInteger(input.entityId) || input.entityId <= 0) {
    throw new Error("归档实体 ID 无效");
  }
  const dstKind =
    input.target === "project"
      ? "project-item"
      : input.target === "notebook"
        ? "vl-resource"
        : input.target;
  const anchor = JSON.stringify({
    engine: input.engine,
    ...(input.translated ? { translated: true } : {}),
    ...(input.containerId ? { containerId: input.containerId } : {}),
  });
  const pageTitle = (input.pageTitle ?? "").trim().slice(0, WEB_PAGE_LIMITS.titleChars);

  db.transaction(() => {
    WebPageTable.touch(db, url, pageTitle);
    db.prepare(
      `DELETE FROM entity_lineage
        WHERE src_kind = ? AND src_id = ? AND dst_kind = ? AND dst_id = ? AND relation = ?`
    ).run(WEB_PAGE_LINEAGE_KIND, url, dstKind, String(input.entityId), CLIPPED_RELATION);
    db.prepare(
      `INSERT INTO entity_lineage
        (src_kind, src_id, src_anchor, dst_kind, dst_id, relation, create_time)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      WEB_PAGE_LINEAGE_KIND,
      url,
      anchor,
      dstKind,
      String(input.entityId),
      CLIPPED_RELATION,
      Date.now()
    );
  })();
}
