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

/** 返回嵌入了指定 data_table 的全部正文 contentId（优先走关系索引，再兜底精确校验历史节点） */
export function locateEmbeddedDataTableContentIds(
  db: Database.Database,
  tableId: number,
  limit = 10
): number[] {
  const result: number[] = [];
  const seen = new Set<number>();

  // 1. 现代 entityRef 关系索引路径
  try {
    const ref = ContentIdentityTable.reference(db, "data-table", tableId);
    const relRows = db
      .prepare(
        `SELECT DISTINCT d.content_id AS contentId
         FROM content_entity_relations r
         JOIN content_documents d ON d.document_id = r.document_id
         WHERE r.source_id = ? AND r.entity_kind = 'data-table' AND r.entity_id = ?
         ORDER BY d.content_id DESC
         LIMIT ?`
      )
      .all(ref.sourceId, ref.entityId, limit) as Array<{ contentId: number }>;
    for (const row of relRows) {
      if (row.contentId > 0 && !seen.has(row.contentId)) {
        seen.add(row.contentId);
        result.push(row.contentId);
      }
    }
  } catch {
    // 非持久或未登记身份的表走旧格式回退
  }

  if (result.length >= limit) return result;

  // 2. 历史格式（仅含数值 tableId）精确节点校验：先校验再截断数量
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
    if (!containsLegacyTableNode(parseJsonSafe(row.content), tableId)) continue;
    seen.add(row.id);
    result.push(row.id);
    if (result.length >= limit) break;
  }

  return result;
}
