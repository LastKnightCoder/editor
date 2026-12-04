import { joinText, defineFieldModel } from "@tau/database/model";
import type { CellValue, ColumnDef, RowData } from "@tau/database/model";
import {
  CONTENT_LINK_KINDS,
  CONTENT_LINK_TYPE,
  type ContentLinkColumnConfig,
  type ContentLinkItem,
  type ContentLinkKind,
  type ContentLinkRef,
} from "./types";

export { CONTENT_LINK_KINDS, CONTENT_LINK_TYPE };
export type { ContentLinkColumnConfig, ContentLinkItem, ContentLinkKind, ContentLinkRef };

const ALLOWED_SET = new Set<string>(CONTENT_LINK_KINDS);

export const isContentLinkKind = (value: unknown): value is ContentLinkKind =>
  typeof value === "string" && ALLOWED_SET.has(value);

export const contentLinkKey = (ref: ContentLinkRef): string => `${ref.kind}:${ref.id}`;

/** 归一化单元格值为去重后的有效引用列表，按原序保留 */
export function normalizeContentLinkItems(
  value: CellValue,
  limit?: "one" | "many"
): ContentLinkItem[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: ContentLinkItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as { kind?: unknown; id?: unknown; title?: unknown };
    if (!isContentLinkKind(item.kind)) continue;
    const id = Number(item.id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const key = `${item.kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const title =
      typeof item.title === "string" && item.title.trim() ? item.title.trim() : undefined;
    result.push(title ? { kind: item.kind, id, title } : { kind: item.kind, id });
    if (limit === "one") break;
  }
  return result;
}

/** 列允许关联的内容类型（空配置回退到全部类型） */
export function allowedKindsOf(config: ContentLinkColumnConfig | undefined): ContentLinkKind[] {
  const raw = config?.allowedKinds;
  if (!Array.isArray(raw) || raw.length === 0) return [...CONTENT_LINK_KINDS];
  const filtered = [...new Set(raw.filter(isContentLinkKind))];
  return filtered.length > 0 ? filtered : [...CONTENT_LINK_KINDS];
}

/** 收集整张表中所有 content-link 列引用到的去重实体列表 */
export function collectContentLinkRefs(
  columns: readonly ColumnDef[],
  rows: readonly RowData[]
): ContentLinkRef[] {
  const linkCols = columns.filter(col => col.type === CONTENT_LINK_TYPE);
  if (linkCols.length === 0) return [];
  const seen = new Map<string, ContentLinkRef>();
  for (const row of rows) {
    for (const col of linkCols) {
      for (const item of normalizeContentLinkItems(row[col.id])) {
        const key = contentLinkKey(item);
        if (!seen.has(key)) seen.set(key, { kind: item.kind, id: item.id });
      }
    }
  }
  return [...seen.values()];
}

/** 从数据表 JSON 结构提取全部 (rowId, columnId, dstKind, dstId) 反向引用记录 */
export interface TableEntityRefRecord {
  rowId: string;
  columnId: string;
  dstKind: ContentLinkKind;
  dstId: number;
}

export function extractDataTableEntityRefs(
  columns: readonly ColumnDef[],
  rows: readonly RowData[]
): TableEntityRefRecord[] {
  const linkCols = columns.filter(col => col.type === CONTENT_LINK_TYPE);
  if (linkCols.length === 0) return [];
  const records: TableEntityRefRecord[] = [];
  for (const row of rows) {
    if (!row?.id) continue;
    for (const col of linkCols) {
      for (const item of normalizeContentLinkItems(row[col.id])) {
        records.push({
          rowId: row.id,
          columnId: col.id,
          dstKind: item.kind,
          dstId: item.id,
        });
      }
    }
  }
  return records;
}

/** 批量改值：向现有单元格追加（按 kind:id 去重）或移除指定项 */
export function mergeContentLinkItems(
  current: CellValue,
  incoming: CellValue,
  mode: "append" | "remove",
  limit?: "one" | "many"
): ContentLinkItem[] {
  const base = normalizeContentLinkItems(current);
  const delta = normalizeContentLinkItems(incoming);
  if (mode === "remove") {
    const drop = new Set(delta.map(contentLinkKey));
    return base.filter(item => !drop.has(contentLinkKey(item)));
  }
  const merged = [...base];
  const seen = new Set(base.map(contentLinkKey));
  for (const item of delta) {
    const key = contentLinkKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return limit === "one" ? merged.slice(0, 1) : merged;
}

/** 关联内容字段的纯数据部分：供主进程、MCP 与导出使用，不依赖 UI */
export const contentLinkFieldModel = defineFieldModel({
  type: CONTENT_LINK_TYPE,
  toText: (value, _column, budget) =>
    joinText(
      normalizeContentLinkItems(value).map(item => item.title || `${item.kind}#${item.id}`),
      "、",
      budget
    ),
});
