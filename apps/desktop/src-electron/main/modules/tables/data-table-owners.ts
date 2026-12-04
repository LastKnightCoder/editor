/**
 * 数据表正文内嵌宿主定位：
 * 1. 现代格式（entityRef）：经 ContentIdentityTable + content_entity_relations JOIN content_documents 精确 O(1) 查找；
 * 2. 历史格式（仅存数值 tableId）：扫描含 database 节点的正文并解析 JSON 精确比对 node.tableId === tableId，
 *    避免字符串子串误匹配（如 tableId=1 命中 10）。
 */

import type Database from "better-sqlite3";
import { ContentIdentityTable } from "./content-identity";

function parseJsonSafe(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function containsLegacyTableNode(node: unknown, tableId: number): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(child => containsLegacyTableNode(child, tableId));
  const typed = node as { type?: unknown; tableId?: unknown; children?: unknown };
  if (typed.type === "database" && typed.tableId === tableId) return true;
  return Array.isArray(typed.children)
    ? typed.children.some(child => containsLegacyTableNode(child, tableId))
    : false;
}

const MODERN_PAGE_SIZE = 32;

/**
 * 返回嵌入了指定 data_table 的正文 contentId（优先走关系索引，再兜底精确校验历史节点）。
 * 提供 accept 时先通过存活/可打开校验再计入 limit，避免已软删宿主占满配额而漏掉有效宿主。
 */
export function locateEmbeddedDataTableContentIds(
  db: Database.Database,
  tableId: number,
  limit = 10,
  accept?: (contentId: number) => boolean
): number[] {
  const result: number[] = [];
  const seen = new Set<number>();
  const max = Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;

  // 1. 现代 entityRef 关系索引路径（分页扫描，先过滤再截断）
  try {
    const ref = ContentIdentityTable.reference(db, "data-table", tableId);
    const stmt = db.prepare(
      `SELECT DISTINCT d.content_id AS contentId
       FROM content_entity_relations r
       JOIN content_documents d ON d.document_id = r.document_id
       WHERE r.source_id = ? AND r.entity_kind = 'data-table' AND r.entity_id = ?
       ORDER BY d.content_id DESC
       LIMIT ? OFFSET ?`
    );
    let offset = 0;
    while (result.length < max) {
      const pageSize = accept ? MODERN_PAGE_SIZE : Math.min(MODERN_PAGE_SIZE, max - result.length);
      const relRows = stmt.all(ref.sourceId, ref.entityId, pageSize, offset) as Array<{
        contentId: number;
      }>;
      if (relRows.length === 0) break;
      for (const row of relRows) {
        if (row.contentId <= 0 || seen.has(row.contentId)) continue;
        seen.add(row.contentId);
        if (accept && !accept(row.contentId)) continue;
        result.push(row.contentId);
        if (result.length >= max) break;
      }
      if (relRows.length < pageSize) break;
      offset += relRows.length;
    }
  } catch {
    // 非持久或未登记身份的表走旧格式回退
  }

  if (result.length >= max) return result;

  // 2. 历史格式（仅含数值 tableId）精确节点校验：先校验节点和宿主有效性再截断数量
  const token = `"tableId":${tableId}`;
  const legacyRows = db
    .prepare(
      `SELECT id, content FROM content_snapshots
       WHERE instr(content, '"type":"database"') > 0 AND instr(content, ?) > 0
       ORDER BY update_time DESC`
    )
    .all(token) as Array<{ id: number; content: string | null }>;
  for (const row of legacyRows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (!containsLegacyTableNode(parseJsonSafe(row.content), tableId)) continue;
    if (accept && !accept(row.id)) continue;
    result.push(row.id);
    if (result.length >= max) break;
  }

  return result;
}
