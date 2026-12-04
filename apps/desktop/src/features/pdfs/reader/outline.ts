/** PDF 目录 / 书签对象的纯逻辑：取目标页、拍平目录树、按当前页找所在章节 */

import type { OutlineItem } from "@embedpdf/engine";
import { PDF_ACTION_TYPE, type StoredPdfBookmark } from "@/types";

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

/** 当前页所在的目录项：最后一个起始页 ≤ 当前页的条目 */
export function activeOutlineKey(rows: OutlineRow[], currentPage: number): string | null {
  let active: string | null = null;
  for (const row of rows) {
    if (row.page != null && row.page <= currentPage) active = row.key;
  }
  return active;
}
