/** PDF 目录 / 书签对象的纯逻辑：取目标页、拍平目录树、按当前页找所在章节 */

import type { OutlineItem } from "@embedpdf/engine";
import { PDF_ACTION_TYPE, type PdfOutlineNode, type StoredPdfBookmark } from "@/types";

/** 目录项或书签指向的页（从 1 开始）；外部链接等没有页的返回 null */
export function targetPage(object: StoredPdfBookmark): number | null {
  const target = object.target;
  if (!target) return null;
  if (target.type === "destination") return target.destination.pageIndex + 1;
  const action = target.action;
  if (
    (action.type === PDF_ACTION_TYPE.Goto || action.type === PDF_ACTION_TYPE.RemoteGoto) &&
    action.destination
  ) {
    return action.destination.pageIndex + 1;
  }
  return null;
}

export interface OutlineRow {
  key: string;
  title: string;
  titleMissing: boolean;
  page: number | null;
  depth: number;
}

export function flattenOutline(items: StoredPdfBookmark[], depth = 0, prefix = ""): OutlineRow[] {
  return items.flatMap((item, index) => {
    const key = `${prefix}${index}`;
    return [
      {
        key,
        title: item.title?.trim() || "（无标题）",
        titleMissing: !item.title?.trim(),
        page: targetPage(item),
        depth,
      },
      ...flattenOutline(item.children ?? [], depth + 1, `${key}.`),
    ];
  });
}

/** 将 v3 引擎返回的深度优先目录列表转为 OutlineRow[] */
export function outlineRowsFromEngine(
  items: readonly OutlineItem[],
  pageIndexByObjectNumber: ReadonlyMap<number, number>
): OutlineRow[] {
  const byObjectNumber = new Map<number, OutlineItem>();
  for (const item of items) {
    byObjectNumber.set(item.ref.objectNumber, item);
  }

  const depthOf = (item: OutlineItem): number => {
    let depth = 0;
    let current = item.parent;
    const seen = new Set<number>([item.ref.objectNumber]);
    while (current && !seen.has(current.objectNumber)) {
      seen.add(current.objectNumber);
      depth += 1;
      current = byObjectNumber.get(current.objectNumber)?.parent ?? null;
    }
    return depth;
  };

  return items.map(item => {
    const trimmed = item.title?.trim() ?? "";
    const pageIndex =
      item.target?.kind === "goto"
        ? pageIndexByObjectNumber.get(item.target.destination.page.objectNumber)
        : undefined;
    return {
      key: String(item.ref.objectNumber),
      title: trimmed || "（无标题）",
      titleMissing: !trimmed,
      page: pageIndex !== undefined ? pageIndex + 1 : null,
      depth: depthOf(item),
    };
  });
}

/** 将后端索引服务生成的章节树（含无内置目录时的自动推断结果）转为 OutlineRow[] */
export function outlineRowsFromIndexed(nodes: readonly PdfOutlineNode[], depth = 0): OutlineRow[] {
  const rows: OutlineRow[] = [];
  for (const node of nodes) {
    const trimmed = node.title?.trim() ?? "";
    rows.push({
      key: `idx-${node.id}`,
      title: trimmed || "（无标题）",
      titleMissing: !trimmed,
      page: node.pageNumber,
      depth,
    });
    if (node.children.length > 0) {
      rows.push(...outlineRowsFromIndexed(node.children, depth + 1));
    }
  }
  return rows;
}

export interface VisibleOutlineRow {
  row: OutlineRow;
  hasChildren: boolean;
  isCollapsed: boolean;
}

/** 返回所有存在子节点的目录项 key，供一键全部折叠使用 */
export function collapsibleOutlineKeys(rows: readonly OutlineRow[]): string[] {
  const keys: string[] = [];
  for (let i = 0; i < rows.length - 1; i++) {
    if (rows[i + 1].depth > rows[i].depth) keys.push(rows[i].key);
  }
  return keys;
}

/**
 * 按搜索词与折叠状态裁剪可见目录项：
 * - 搜索词非空时忽略折叠，保留所有命中项及其祖先链路（保持层级语境）；
 * - 搜索词为空时跳过已折叠节点的全部后代。
 */
export function filterOutlineRows(
  rows: readonly OutlineRow[],
  query: string,
  collapsed: ReadonlySet<string>
): VisibleOutlineRow[] {
  const hasChild = (idx: number) => idx + 1 < rows.length && rows[idx + 1].depth > rows[idx].depth;
  const trimmed = query.trim().toLowerCase();

  if (trimmed) {
    const keep = new Set<number>();
    for (let i = 0; i < rows.length; i++) {
      if (!rows[i].title.toLowerCase().includes(trimmed)) continue;
      keep.add(i);
      let needDepth = rows[i].depth;
      for (let j = i - 1; j >= 0 && needDepth > 0; j--) {
        if (rows[j].depth < needDepth) {
          keep.add(j);
          needDepth = rows[j].depth;
        }
      }
    }
    const result: VisibleOutlineRow[] = [];
    for (let i = 0; i < rows.length; i++) {
      if (!keep.has(i)) continue;
      result.push({ row: rows[i], hasChildren: hasChild(i), isCollapsed: false });
    }
    return result;
  }

  const result: VisibleOutlineRow[] = [];
  let skipAboveDepth: number | null = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (skipAboveDepth !== null) {
      if (row.depth > skipAboveDepth) continue;
      skipAboveDepth = null;
    }
    const parent = hasChild(i);
    const isCollapsed = parent && collapsed.has(row.key);
    result.push({ row, hasChildren: parent, isCollapsed });
    if (isCollapsed) skipAboveDepth = row.depth;
  }
  return result;
}

/** 当前页所在的目录项：最后一个起始页 ≤ 当前页的条目 */
export function activeOutlineKey(rows: OutlineRow[], currentPage: number): string | null {
  let active: string | null = null;
  for (const row of rows) {
    if (row.page != null && row.page <= currentPage) active = row.key;
  }
  return active;
}
