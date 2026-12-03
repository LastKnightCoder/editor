/**
 * 桌面端主库 URL 归一化一次性幂等迁移：
 * 将存量含追踪参数或未排序查询参数的 web_page、web 摘录及 web-page 谱系合并到规范化页面键下，
 * 保留用户自定义标题、全部摘录与关联卡片/归档，避免升级后高亮丢失或伴读库重复。
 */
import type Database from "better-sqlite3";
import { WEB_HIGHLIGHT_HASH } from "@tau/shared/browser-companion";
import { WEB_EXCERPT_SOURCE } from "@/entity/excerpt/types";
import { normalizeWebPageUrl } from "@/entity/excerpt/web";
import type { SqliteRow } from "../../types/table";

const checkedDatabases = new WeakSet<Database.Database>();

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

interface WebPageRow {
  url: string;
  host: string;
  page_title: string;
  custom_title: string | null;
  create_time: number;
  update_time: number;
}

/** 扫描并合并当前库中所有需要归一化的网页键；返回合并的旧 URL 数量 */
export function migrateWebPageUrls(db: Database.Database): number {
  const candidates = new Set<string>();
  const addRows = (rows: SqliteRow[], field: string) => {
    for (const row of rows) {
      const value = row[field];
      if (typeof value === "string" && value) candidates.add(value);
    }
  };

  addRows(db.prepare("SELECT url FROM web_page").all() as SqliteRow[], "url");
  addRows(
    db
      .prepare("SELECT DISTINCT source_key AS url FROM excerpt WHERE source_type = ?")
      .all(WEB_EXCERPT_SOURCE) as SqliteRow[],
    "url"
  );
  addRows(
    db
      .prepare("SELECT DISTINCT src_id AS url FROM entity_lineage WHERE src_kind = 'web-page'")
      .all() as SqliteRow[],
    "url"
  );

  const mappings: Array<{ oldUrl: string; canonical: string }> = [];
  for (const oldUrl of candidates) {
    const canonical = normalizeWebPageUrl(oldUrl);
    if (canonical && canonical !== oldUrl) {
      mappings.push({ oldUrl, canonical });
    }
  }
  if (mappings.length === 0) return 0;

  const now = Date.now();
  const selectPage = db.prepare(
    "SELECT url, host, page_title, custom_title, create_time, update_time FROM web_page WHERE url = ?"
  );
  const upsertPage = db.prepare(
    `INSERT INTO web_page (url, host, page_title, custom_title, create_time, update_time)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(url) DO UPDATE SET
       host = excluded.host,
       page_title = CASE WHEN web_page.page_title = '' THEN excluded.page_title ELSE web_page.page_title END,
       custom_title = COALESCE(web_page.custom_title, excluded.custom_title),
       create_time = MIN(web_page.create_time, excluded.create_time),
       update_time = MAX(web_page.update_time, excluded.update_time)`
  );
  const deletePage = db.prepare("DELETE FROM web_page WHERE url = ?");
  const selectExcerpts = db.prepare(
    "SELECT id, external_id, source_title FROM excerpt WHERE source_type = ? AND source_key = ?"
  );
  const updateExcerpt = db.prepare(
    "UPDATE excerpt SET source_key = ?, url = ?, source_title = ?, update_time = ? WHERE id = ?"
  );
  const copyLineage = db.prepare(
    `INSERT OR IGNORE INTO entity_lineage
      (src_kind, src_id, src_anchor, dst_kind, dst_id, relation, create_time)
     SELECT src_kind, ?, src_anchor, dst_kind, dst_id, relation, create_time
       FROM entity_lineage
      WHERE src_kind = 'web-page' AND src_id = ?`
  );
  const deleteLineage = db.prepare(
    "DELETE FROM entity_lineage WHERE src_kind = 'web-page' AND src_id = ?"
  );

  db.transaction(() => {
    for (const { oldUrl, canonical } of mappings) {
      const oldPage = selectPage.get(oldUrl) as WebPageRow | undefined;
      if (oldPage) {
        const target = selectPage.get(canonical) as WebPageRow | undefined;
        upsertPage.run(
          canonical,
          hostOf(canonical),
          target?.page_title || oldPage.page_title,
          target?.custom_title ?? oldPage.custom_title,
          Math.min(target?.create_time ?? oldPage.create_time, oldPage.create_time),
          Math.max(target?.update_time ?? oldPage.update_time, oldPage.update_time)
        );
        deletePage.run(oldUrl);
      }

      const mergedPage = selectPage.get(canonical) as WebPageRow | undefined;
      const displayTitle = mergedPage?.custom_title || mergedPage?.page_title || "";
      const excerpts = selectExcerpts.all(WEB_EXCERPT_SOURCE, oldUrl) as SqliteRow[];
      for (const row of excerpts) {
        const externalId = String(row.external_id ?? "");
        const nextUrl = `${canonical}#${WEB_HIGHLIGHT_HASH}=${encodeURIComponent(externalId)}`;
        updateExcerpt.run(
          canonical,
          nextUrl,
          displayTitle || String(row.source_title ?? ""),
          now,
          Number(row.id)
        );
      }

      copyLineage.run(canonical, oldUrl);
      deleteLineage.run(oldUrl);
    }
  })();

  return mappings.length;
}

/** 每个打开的资料库只执行一次幂等检查 */
export function ensureNormalizedWebPageUrls(db: Database.Database): number {
  if (checkedDatabases.has(db)) return 0;
  const merged = migrateWebPageUrls(db);
  checkedDatabases.add(db);
  return merged;
}
