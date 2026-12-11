import { documentReaderTranslator } from "../../reader.i18n";
/**
 * 摘录：把阅读纸里的一条 PDF 标注摘到白板上。
 * - 原文、笔记、颜色、来源标题存快照：来源删除后照样显示；摘录不进库、不建索引；
 * - 生成时从来源卡连一条虚线箭头（普通箭头，可以删，删了不影响回到原文）；
 * - 点一下「放到白板」：停靠阅读时放在来源卡左侧的空白处，居中阅读时收起后放在来源卡右侧；
 *   拖出纸面：落在哪里放在哪里（拖放数据走自有 MIME，由 tau.desktop-materials 的 ingest 认领）。
 */

import {
  placeExcerpt,
  ViewPortTransforms,
  type Board,
  type BoardElement,
  type DocumentElement,
  type ExcerptElement,
  type WhiteboardAPI,
} from "@tau/whiteboard";
import { getWhiteboardDocument } from "@tau/whiteboard/collaboration";
import { toast } from "@tau/ui";
import { referenceWhiteboardEntity } from "@/commands/whiteboard-document";
import useSettingStore from "@/stores/useSettingStore";
import { EHighlightColor, type Pdf, type PdfAnnotation } from "@/types";
import {
  COLOR_SPECS,
  annotationColor,
  annotationPage,
  annotationText,
  annotationRect,
  noteText,
} from "@/features/pdfs/reader/annotationModel";
import { prepareWhiteboardImage } from "../../media";

export type ExcerptDraft = Pick<
  ExcerptElement,
  "source" | "quote" | "note" | "color" | "sourceTitle" | "imageUrl"
>;

export function excerptFromAnnotation(
  pdf: Pick<Pdf, "id">,
  record: PdfAnnotation,
  sourceTitle: string,
  entity?: DocumentElement["entity"]
): ExcerptDraft {
  const note = noteText(record);
  const rect = record.type === "area" ? annotationRect(record) : undefined;
  return {
    source:
      entity?.kind === "pdf"
        ? {
            kind: "pdf",
            entity: { ...entity, kind: "pdf" },
            annotationObjectId: record.annotation.id,
            page: annotationPage(record),
            ...(rect ? { rect } : {}),
          }
        : {
            kind: "pdf",
            pdfId: pdf.id,
            annotationId: record.id,
            page: annotationPage(record),
            ...(rect ? { rect } : {}),
          },
    quote:
      record.type === "area"
        ? `区域截图 · 第 ${annotationPage(record)} 页`
        : annotationText(record.annotation),
    ...(note ? { note } : {}),
    color: annotationColor(record),
    sourceTitle,
  };
}

const GAP = 72;
const STACK = 18;

/** 来源卡旁边已经有的摘录数：新摘录往下错开，不叠在一起 */
function excerptsBeside(board: Board, card: BoardElement) {
  return board.children.filter(
    element =>
      element.type === "excerpt" &&
      board.children.some(
        arrow =>
          arrow.type === "arrow" &&
          arrow.source?.bindId === card.id &&
          arrow.target?.bindId === element.id
      )
  ).length;
}

/** 点「放到白板」：放在来源卡右侧，同一张卡的多条摘录依次往下排 */
export async function placeExcerptBeside(board: Board, card: BoardElement, draft: ExcerptDraft) {
  if (board.readonly || !board.captureSubmission()()) return null;
  const index = excerptsBeside(board, card);
  const element = placeExcerpt(board, draft, {
    at: {
      x: card.x + card.width + GAP,
      y: card.y + 90 + index * (150 + STACK),
    },
    linkFrom: card.id,
  });
  ViewPortTransforms.centerElementsIfNotInViewPort(board, [element]);
  board.flashElement(element.id);
  return element;
}

export const EXCERPT_MIME = "application/x-tau-whiteboard-excerpt";

export interface ExcerptPayload {
  excerpt: ExcerptDraft;
  linkFrom?: string;
  localSource?: { database: string; annotationObjectId: string };
  /** 区域标注的原始截图地址：落盘时异步准备为可写入当前白板的图片资源 */
  areaCaptureUrl?: string;
}

type PdfExcerptDropListener = (pdfId: number) => void;
const pdfExcerptDropListeners = new WeakMap<WhiteboardAPI, Set<PdfExcerptDropListener>>();

/** 宿主（如 WhiteboardDock）订阅经拖放落入当前画布的 PDF 摘录，用于补记谱系与刷新关联 */
export function registerPdfExcerptDropListener(
  api: WhiteboardAPI,
  listener: PdfExcerptDropListener
): () => void {
  let set = pdfExcerptDropListeners.get(api);
  if (!set) {
    set = new Set();
    pdfExcerptDropListeners.set(api, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set?.size === 0) pdfExcerptDropListeners.delete(api);
  };
}

function attachExcerptDragPreview(transfer: DataTransfer, excerpt: ExcerptDraft) {
  if (
    typeof document === "undefined" ||
    !document.body ||
    typeof transfer.setDragImage !== "function"
  )
    return;
  const swatch =
    COLOR_SPECS[(excerpt.color as EHighlightColor) ?? EHighlightColor.Yellow]?.swatch ??
    COLOR_SPECS[EHighlightColor.Yellow].swatch;
  const ghost = document.createElement("div");
  ghost.className =
    "bg-surface border-line-1 shadow-float pointer-events-none fixed -top-[240px] -left-[400px] flex w-[236px] overflow-hidden rounded-[8px] border";
  const bar = document.createElement("span");
  bar.className = `w-1 shrink-0 ${swatch}`;
  const body = document.createElement("div");
  body.className = "flex min-w-0 flex-1 flex-col gap-1 px-2.5 py-2";
  const quote = document.createElement("div");
  quote.className = "text-ink-1 line-clamp-2 text-[12.5px] leading-snug";
  quote.textContent = excerpt.quote || documentReaderTranslator.t("excerpt.empty");
  body.appendChild(quote);
  const page = excerpt.source?.kind === "pdf" ? excerpt.source.page : undefined;
  const metaText = [
    excerpt.sourceTitle,
    page ? documentReaderTranslator.t("pdf.page", { count: page }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  if (metaText) {
    const meta = document.createElement("div");
    meta.className = "text-ink-3 truncate text-[11px]";
    meta.textContent = metaText;
    body.appendChild(meta);
  }
  ghost.append(bar, body);
  document.body.appendChild(ghost);
  transfer.setDragImage(ghost, 24, 18);
  const cleanup = () => ghost.remove();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(cleanup);
  else setTimeout(cleanup, 0);
}

export function setExcerptDrag(event: DragEvent | React.DragEvent, payload: ExcerptPayload) {
  const transfer = event.dataTransfer;
  if (!transfer) return;
  transfer.effectAllowed = "copy";
  transfer.setData(EXCERPT_MIME, JSON.stringify(payload));
  transfer.setData("text/plain", payload.excerpt.quote ?? "");
  attachExcerptDragPreview(transfer, payload.excerpt);
}

function readPayload(event: DragEvent): ExcerptPayload | null {
  const raw = event.dataTransfer?.getData(EXCERPT_MIME);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as ExcerptPayload;
    return value?.excerpt && typeof value.excerpt === "object" ? value : null;
  } catch {
    return null;
  }
}

/** 放入一次拖入的 PDF 摘录（跨库校验、共享白板实体转换、区域截图上传与宿主谱系通知） */
export async function dropExcerpt(
  api: WhiteboardAPI,
  payload: ExcerptPayload,
  point: { x: number; y: number }
) {
  const canSubmit = api.captureSubmission();
  if (!canSubmit()) return null;

  let excerpt = payload.excerpt;
  const source = excerpt.source;
  const localPdfId = source?.kind === "pdf" && "pdfId" in source ? source.pdfId : null;
  const database = useSettingStore.getState().setting.database.active;
  const stillActive = () =>
    canSubmit() && database === useSettingStore.getState().setting.database.active;

  if (source?.kind === "pdf" && "pdfId" in source) {
    const local = payload.localSource;
    if (!local || local.database !== database) {
      toast.info(documentReaderTranslator.t("excerpt.database"));
      return null;
    }
    if (getWhiteboardDocument(api)) {
      // 普通白板或 PDF 阅读页拖入共享白板时，在落点将本机行号转换为稳定身份。
      const entity = await referenceWhiteboardEntity(database, "pdf", source.pdfId).catch(
        () => null
      );
      if (!stillActive()) return null;
      if (entity?.kind !== "pdf") {
        toast.error(documentReaderTranslator.t("excerpt.referenceFailed"));
        return null;
      }
      excerpt = {
        ...excerpt,
        source: {
          kind: "pdf",
          entity: { ...entity, kind: "pdf" },
          annotationObjectId: local.annotationObjectId,
          page: source.page,
          ...(source.rect ? { rect: source.rect } : {}),
        },
      };
    }
  }

  if (payload.areaCaptureUrl) {
    try {
      const imageUrl = await prepareWhiteboardImage(api, payload.areaCaptureUrl, stillActive);
      if (!stillActive()) return null;
      excerpt = { ...excerpt, imageUrl };
    } catch (error) {
      if (stillActive()) toast.error(error instanceof Error ? error.message : "准备截图失败");
      return null;
    }
  }

  if (!stillActive()) return null;
  const element = placeExcerpt(api, excerpt, {
    at: point,
    align: "center",
    linkFrom: payload.linkFrom,
  });
  api.flashElement(element.id);
  if (localPdfId !== null) {
    pdfExcerptDropListeners.get(api)?.forEach(listener => listener(localPdfId));
  }
  return element;
}

export const excerptIngest = {
  id: "tau.desktop-materials.excerpt-drop",
  source: "drop" as const,
  accepts: (event: ClipboardEvent | DragEvent) =>
    "dataTransfer" in event && !!event.dataTransfer?.types.includes(EXCERPT_MIME),
  run: async (api: WhiteboardAPI, event: ClipboardEvent | DragEvent) => {
    const drag = event as DragEvent;
    const payload = readPayload(drag);
    if (!payload) return;
    let point: { x: number; y: number };
    try {
      point = api.screenToCanvas({ x: drag.clientX, y: drag.clientY });
    } catch {
      return;
    }
    await dropExcerpt(api, payload, point);
  },
};
