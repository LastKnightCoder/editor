/**
 * 主进程 PDF 文本与目录抽取工作线程协议及纯函数转换。
 * 供 `pdf-extract-client.ts` 与 `workers/pdf-extract.worker.ts` 共享。
 */

import type { OutlineItem } from "@embedpdf/engine";
import type { PdfIndexStatus, PdfOutlineNode } from "@/types";

export interface PdfPageExtraction {
  pageNumber: number;
  content: string;
  charCount: number;
}

export interface ExtractPdfResult {
  pageCount: number;
  pages: PdfPageExtraction[];
  outline: PdfOutlineNode[];
}

export type PdfExtractProgress = Pick<
  PdfIndexStatus,
  "currentStage" | "progressCurrent" | "progressTotal" | "progressLabel"
>;

export interface PdfExtractWorkerRequest {
  id: number;
  resolvedPath: string;
  password?: string;
}

export type PdfExtractWorkerMessage =
  | { id: number; kind: "progress"; progress: PdfExtractProgress }
  | { id: number; kind: "result"; result: ExtractPdfResult }
  | { id: number; kind: "error"; message: string };

/** 规范化单页提取文本的换行与空白（与原索引切片/标题推断口径保持一致） */
export function normalizeExtractedPageText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 从 Vite 产出的 `embedpdf-wasm-inline.js` ESM 模块源码中取出内联 base64 字符串 */
export function extractInlineWasmBase64(moduleSource: string): string | null {
  const match = moduleSource.match(/(["'`])([A-Za-z0-9+/=]{1024,})\1/);
  return match ? match[2] : null;
}

/**
 * 将 EmbedPDF 深度优先的扁平目录列表还原为嵌套 `PdfOutlineNode[]`。
 * 兼容非法/循环 parent 引用：孤立或形成环的节点安全挂到顶层，不死循环。
 */
export function buildOutlineTreeFromEngine(
  items: readonly OutlineItem[],
  pageIndexByObjNum: ReadonlyMap<number, number>
): PdfOutlineNode[] {
  const byObjNum = new Map<number, OutlineItem>();
  for (const item of items) {
    byObjNum.set(item.ref.objectNumber, item);
  }

  const childrenByParent = new Map<number | null, OutlineItem[]>();
  const addChild = (parentObjNum: number | null, item: OutlineItem) => {
    let list = childrenByParent.get(parentObjNum);
    if (!list) {
      list = [];
      childrenByParent.set(parentObjNum, list);
    }
    list.push(item);
  };

  for (const item of items) {
    const parentNum = item.parent?.objectNumber ?? null;
    if (parentNum === null || !byObjNum.has(parentNum) || parentNum === item.ref.objectNumber) {
      addChild(null, item);
      continue;
    }
    // 防环检查：沿父链回溯，如遇自身则断环并提升为顶层节点
    let cursor: number | null = parentNum;
    let cyclic = false;
    const seen = new Set<number>([item.ref.objectNumber]);
    while (cursor !== null) {
      if (seen.has(cursor)) {
        cyclic = true;
        break;
      }
      seen.add(cursor);
      const parentItem = byObjNum.get(cursor);
      cursor = parentItem?.parent?.objectNumber ?? null;
    }
    addChild(cyclic ? null : parentNum, item);
  }

  const buildLevel = (parentObjNum: number | null, parentPath: string): PdfOutlineNode[] => {
    const list = childrenByParent.get(parentObjNum) ?? [];
    return list.map((item, index) => {
      const id = `${parentPath}-${index}`;
      const pageIndex =
        item.target?.kind === "goto"
          ? pageIndexByObjNum.get(item.target.destination.page.objectNumber)
          : undefined;
      const pageNumber =
        pageIndex !== undefined && Number.isFinite(pageIndex) ? pageIndex + 1 : null;
      const trimmedTitle = item.title?.trim() ?? "";
      return {
        id,
        title: trimmedTitle || "未命名章节",
        pageNumber,
        orderIndex: index,
        children: buildLevel(item.ref.objectNumber, id),
      };
    });
  };

  return buildLevel(null, "outline");
}
