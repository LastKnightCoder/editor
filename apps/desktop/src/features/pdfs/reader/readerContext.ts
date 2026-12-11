/** 阅读器外壳与每页图层之间共享的状态与动作（页面由引擎虚拟滚动渲染，经 context 取值免逐层传参） */

import { createContext, useContext } from "react";
import { createCapabilityToken } from "@embedpdf/react/runtime";
import type { StageCapability } from "@embedpdf/react/stage";
import type { EHighlightColor, Note, PdfAnnotation, PdfOriginRect } from "@/types";
import type { MarkupStyle } from "./annotationModel";
import type { QuickAiAction, QuickAiAreaAction, QuickAiTextAction } from "./pdfQuickAi";

export const THUMBS_STAGE_TOKEN = createCapabilityToken<StageCapability>("stage-thumbs");
export const SPLIT_STAGE_TOKEN = createCapabilityToken<StageCapability>("stage-split");

export type ReaderOverlay =
  /** 点中已有区域标注 */
  { kind: "area"; recordId: number };

export interface NoteTarget {
  /** null = 页边新批注草稿（保存时才落库），位置取 rect.origin */
  objectId: string | null;
  pageIndex: number;
  rect: PdfOriginRect;
}

export interface PageHighlight {
  pageIndex: number;
  rects: PdfOriginRect[];
}

export interface ReaderContextValue {
  records: PdfAnnotation[];
  bookmarkedPages: ReadonlySet<number>;
  overlay: ReaderOverlay | null;
  /** 正在写笔记的标注：引擎对象 id + 位置 */
  noteTarget: NoteTarget | null;
  /** 钉住的笔记卡（记录 id） */
  pinned: number | null;
  /** 从列表跳过来时闪一下的图钉（记录 id） */
  flashPin: number | null;
  /** 引用跳转闪烁 */
  flash: PageHighlight | null;
  /** 内链跳转落地行指示（PDF 点坐标 y） */
  landingFlash: { pageIndex: number; y: number } | null;
  snapshot: { pageIndex: number; rect: PdfOriginRect } | null;
  canAsk: boolean;
  newStyle: MarkupStyle;
  /** 页边宽度（屏幕像素）；0 = 页边收起，笔记显示为页内图钉 */
  marginWidth: number;

  toggleBookmark: (pageNumber: number) => void;
  setPinned: (recordId: number | null) => void;
  selectArea: (recordId: number | null) => void;
  selectAnnotation: (record: PdfAnnotation) => void;
  dismissOverlay: () => void;
  /** 抓手平移或框选工具激活时暂停页内标注拖出命中，避免挡住拖动与框选 */
  disableAnnotationDrag: boolean;

  /* 新选区 */
  markSelection: (color: EHighlightColor) => void;
  setNewStyle: (style: MarkupStyle) => void;
  noteSelection: () => void;
  cardSelection: () => void;
  flashcardSelection: () => void;
  askSelection: () => void;
  quickAskSelection: (action: QuickAiTextAction) => void;
  copySelection: () => void;
  /** 宿主是白板或右侧开着 WhiteboardDock 时为 true：工具条多「放到白板 / 直落右侧白板」 */
  canSendToBoard: boolean;
  sendToBoardLabel?: string;
  sendToBoardAccent?: boolean;
  sendSelectionToBoard: () => void;
  sendNewAreaToBoard?: () => void;
  sendToBoard: (record: PdfAnnotation) => void;
  /** 把已有标注拖出纸面：写入拖放数据（宿主是白板或右侧开着可编辑的 WhiteboardDock 时才有） */
  dragToBoard?: (record: PdfAnnotation, event: React.DragEvent) => void;
  /** 右侧开着 ContentDock 时提供「摘入「标题…」」 */
  insertToDocLabel?: string;
  insertSelectionToDoc?: () => void;
  insertNewAreaToDoc?: () => void;
  insertRecordToDoc?: (record: PdfAnnotation) => void;

  /* 新区域 */
  saveNewArea: () => void;
  askNewArea: () => void;
  quickAskNewArea: (action: QuickAiAreaAction) => void;
  copyNewArea: () => void;

  /* 已有标注（统一传落库记录；外部 PDF 原生嵌入标注不进入 Tau 操作流） */
  recolor: (record: PdfAnnotation, color: EHighlightColor) => void;
  setStyle: (record: PdfAnnotation, style: MarkupStyle) => void;
  toCard: (record: PdfAnnotation) => void;
  toFlashcard: (record: PdfAnnotation) => void;
  openNote: (record: PdfAnnotation) => void;
  ask: (record: PdfAnnotation) => void;
  quickAskRecord: (record: PdfAnnotation, action: QuickAiAction) => void;
  copy: (record: PdfAnnotation) => void;
  remove: (record: PdfAnnotation) => void;
  clearNote: (record: PdfAnnotation) => void;

  /* 页边批注 */
  draftMargin: (pageIndex: number, point: { x: number; y: number }) => void;
  saveMarginDraft: (notes: Note[]) => Promise<unknown>;

  closeNote: () => void;
  saveNote: (record: PdfAnnotation, notes: Note[]) => Promise<unknown>;
}

/**
 * 页内浮层（工具条、笔记卡、图钉、书签…）的标记属性：
 * 捕获阶段点击命中带此属性的元素时不收起浮层，并由浮层自身阻止冒泡到引擎 Stage。
 */
export const OVERLAY_ATTR = "data-pdf-overlay";
export const overlayProps = { [OVERLAY_ATTR]: "" } as const;

export const ReaderContext = createContext<ReaderContextValue | null>(null);

export function useReader(): ReaderContextValue {
  const value = useContext(ReaderContext);
  if (!value) throw new Error("useReader 必须在 PdfReader 内使用");
  return value;
}
