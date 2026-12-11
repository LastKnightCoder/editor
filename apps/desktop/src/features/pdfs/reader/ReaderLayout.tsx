/**
 * 阅读器主体（EmbedPDF v3 DocumentGate 上下文内）：左面板 + 阅读区（Stage + 每页图层 + 页边 + 查找条 + 底部 HUD）。
 * 交互编排集中在这里：先划线再出 SelectionMenu、点 Tau 标注出 AnnotationMenu、Alt 拖动框选出 SnapshotMenu、
 * 空格按住平移、页边批注（StageSettings.pageFrame + pageChrome）/ 页内图钉（收起）、书签、查找、引用跳转闪烁。
 * 页边只在单页、未旋转时展开：通过官方 `pageFrame.right` 预留屏幕像素宽，适宽 / 适页自动计入页边。
 *
 * 阅读位置：持续记录视口顶端所在页与页内位置（onPositionChange）；首次就绪、以及页面保活后重新显示时
 * 都按记下的位置还原，还原后短时间内的缩放适配也跟着重新对齐。
 *
 * 键位：←/→ 翻页、B 书签、D 双页、R 旋转、M 页边、H 抓手、空格平移、Alt 框选；Ctrl/⌘+F 经全局查找接管打开查找条；
 * 只在焦点位于阅读器（或无焦点）时生效，让位编辑上下文与输入法组合。Alt+←/→ 归导航，
 * 这里只把单独按下的 Alt 当作框选修饰键。Esc 一律经页面浮层仲裁。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import type { PageRef } from "@embedpdf/engine";
import { Anchored } from "@embedpdf/react/anchored";
import {
  AnnotationLayer,
  useAnnotation,
  useAnnotationList,
  useAnnotationState,
  type AnnotationRenderer,
} from "@embedpdf/react/annotation";
import { useInteraction, useInteractionState } from "@embedpdf/react/interaction";
import { useLink, type Link } from "@embedpdf/react/link";
import { useOutline, useOutlineState } from "@embedpdf/react/outline";
import { RenderLayer, SnapshotLayer, usePictureState, useRender } from "@embedpdf/react/render";
import { useCapability, usePageList, type PageContextValue } from "@embedpdf/react/runtime";
import {
  SearchLayer,
  useSearch,
  useSearchHits,
  useSearchState,
  type SearchHit,
} from "@embedpdf/react/search";
import {
  SelectionClipboard,
  SelectionLayer,
  SelectionMenu,
  useSelection,
  useSelectionState,
} from "@embedpdf/react/selection";
import {
  Scrollbar,
  Stage,
  useStage,
  useStageEvent,
  useStageSettings,
  useStageState,
} from "@embedpdf/react/stage";
import { cn, isEditableTarget, toast } from "@tau/ui";
import { getPdfOutline, openExternal, searchPdfContent, showInFolder } from "@/commands";
import { EntityPicker } from "@/components/EntityPicker";
import { useFindOwner } from "@/components/GlobalFindBar/findOwner";
import InsertNoteToTreeModal from "@/components/InsertNoteToTreeModal";
import { openWebInDock } from "@/features/web/openInDock";
import { openQuickCaptureFlashcard } from "@/services/flashcard-quick-capture";
import { useOverlayDismiss } from "@/page/PageProvider";
import { useCurrentDockTarget } from "@/services/active-dock-target";
import { convertMaterialToCard } from "@/services/material-to-card";
import type { Pdf, PdfAnnotation, PdfSearchResult } from "@/types";
import type { PdfCitationTarget } from "@/utils/pdfCitation";
import { pdfDisplayTitle, pdfText, pdfValue, usePdfI18n } from "../i18n";
import { invalidatePdfRelated, usePdfRelatedActions, usePdfRelatedItems } from "./pdfRelated";
import {
  COLOR_SPECS,
  PICKABLE_COLORS,
  annotationPage,
  annotationRect,
  annotationText,
  hasNote,
  isEngineAnnotation,
  isMarginNote,
  joinSelectedLines,
  noteText,
  notesPlainText,
  type AnnotationFilter,
  type PdfQuote,
} from "./annotationModel";
import { AnnotationMenu } from "./components/AnnotationMenu";
import { FindBar, type FindMode, type FindResultRow } from "./components/FindBar";
import { FloatToolbar } from "./components/FloatToolbar";
import { Hud } from "./components/Hud";
import { LeftPanel } from "./components/LeftPanel";
import { ExternalLinkPill, LinkPreviewCard } from "./components/LinkPreviewCard";
import { MarginColumn } from "./components/MarginColumn";
import { PageLayer } from "./components/PageLayer";
import { PdfLinkLayer } from "./components/PdfLinkLayer";
import { PdfExportDialog, type PdfExportTab } from "./components/PdfExportDialog";
import { QuickAiBubble } from "./components/QuickAiBubble";
import { SplitViewPane } from "./components/SplitViewPane";
import { bookmarkPage, useReaderAnnotations, useReaderBookmarks, type usePdfIndex } from "./data";
import { boxToOriginRect } from "./engineAdapter";
import { EMPTY_JUMP_HISTORY, classifyLinkUri, nextJump, previousJump } from "./jumpHistory";
import { createJumpNavigation } from "./jumpNavigation";
import {
  activeOutlineKey,
  outlineRowsFromEngine,
  outlineRowsFromIndexed,
  type OutlineRow,
} from "./outline";
import { importNativeAnnotations } from "./nativeAnnotationImport";
import {
  createQuickAiSession,
  blobToQuickAiImage,
  imageUrlToQuickAiImage,
  streamPdfQuickAi,
  type QuickAiBubbleState,
  type QuickAiAreaAction,
  type QuickAiImageInput,
  type QuickAiTextAction,
} from "./pdfQuickAi";
import {
  findImportableNativeAnnotations,
  nativeAnnotationKey,
  nativeAnnotationSourceKeys,
} from "./nativeAnnotationSource";
import { NATIVE_ANNOTATION_TEXT } from "./nativeAnnotationText";
import { readLibraryFileContext } from "@/commands/library-storage";
import { getDatabaseConnection, subscribeDatabaseConnections } from "@/services/command-context";
import {
  captureMaterialActionScope,
  isMaterialActionActive,
  type MaterialActionScope,
} from "@/services/material-action-scope";
import {
  convertPdfSelectionToCard,
  insertPdfSelectionExcerpt,
  savePdfSnapshot,
  savePdfQuickAiNote,
  preparePdfQuickAiQuote,
  uploadPdfSnapshot,
} from "./readerActions";
import { usePdfSourceFingerprint } from "./usePdfSourceFingerprint";
import { nightPaper, paperPalette, samplePaperColor, type Rgb } from "./paper";
import {
  OVERLAY_ATTR,
  ReaderContext,
  overlayProps,
  type NoteTarget,
  type PageHighlight,
  type ReaderContextValue,
  type ReaderOverlay,
} from "./readerContext";
import { useReaderPrefs, type LeftTab } from "./readerPrefs";
import { readStagePosition, restoreStagePosition, type ReadingPosition } from "./readingPosition";
import { useLinkPreview } from "./useLinkPreview";
import { useAnnotationSync } from "./useAnnotationSync";
import { createReaderInteraction, type ReaderSnapshot } from "./readerInteraction";

export interface PdfEmbeddedExcerptPayload {
  pdfId: number;
  pageNumber: number;
  text: string;
  note?: string;
  annotationId?: number;
  imageUrl?: string;
}

export interface PdfEmbeddedOptions {
  /** 左面板使用组件局部状态且默认收起，不修改全局 useReaderPrefs().leftOpen */
  defaultLeftOpen?: boolean;
  /** 隐藏 PDF 域的「关联」页签与全局 AssistDock 伴写入口 */
  hideRelatedAndDock?: boolean;
  /** 页边批注使用局部状态并默认收起为页内图钉，不挤压三栏阅读宽度 */
  defaultMarginOpen?: boolean;
}

export interface PdfTextSearchJump {
  seq: number;
  snippet: string;
  onFound?: () => void;
  onNotFound?: () => void;
}

export interface ReaderLayoutProps {
  pdf: Pdf;
  resolvedPath: string | null;
  fileBytes?: Uint8Array | null;
  getPassword?: () => string | undefined;
  mainDbName: string;
  index: ReturnType<typeof usePdfIndex>;
  jumpTarget?: PdfCitationTarget | null;
  /** 无显式页码时在原件内按文本片段搜索定位（兼容 Notebook 老 :vlref 引用） */
  jumpTextFallback?: PdfTextSearchJump | null;
  /** 定位到某条标注（材料打开到原处 / 白板摘录回跳）；支持带 nonce 重复定位同一条 */
  jumpAnnotationId?: number | { id: number; nonce: number } | null;
  /** 打开时还原到的阅读位置（只在挂载时读取） */
  initialPosition?: ReadingPosition | null;
  getInitialPosition?: () => ReadingPosition | null;
  onPositionChange?: (position: ReadingPosition) => void;
  onPageCountChange?: (totalPages: number) => void;
  /** 不传则隐藏所有「问 AI」进入右侧对话栏的入口 */
  onAskAI?: (quote: PdfQuote, followUp?: { actionLabel: string; answer: string }) => void;
  /** 宿主没有面包屑开关时，左面板开关放进 HUD */
  leftToggleInHud?: boolean;
  /** 受控左面板开关与页签请求（供嵌入式宿主头部联动） */
  leftOpenControlled?: boolean;
  onLeftOpenChange?: (open: boolean) => void;
  leftTabRequest?: { tab: LeftTab; nonce: number } | null;
  /** 嵌入式模式配置（如 Notebook 三栏阅读区） */
  embedded?: PdfEmbeddedOptions;
  /** 宿主自定义摘录动作（如 Notebook 摘录到笔记） */
  excerptActionLabel?: string;
  onExcerpt?: (
    payload: PdfEmbeddedExcerptPayload,
    scope: MaterialActionScope
  ) => Promise<boolean> | boolean;
  /** 对话关着时 HUD 末尾给出开关 */
  onOpenChat?: () => void;
  /** 宿主是白板时给出：划线工具条与标注工具条多一个「放到白板」，交出落库后的标注 */
  prepareSendToBoard?: () => ((record: PdfAnnotation) => void) | null;
  /** 已有标注拖出纸面时写入拖放数据 */
  onDragToBoard?: (record: PdfAnnotation, event: React.DragEvent) => void;
}

const FLASH_MS = 2200;
const LANDING_FLASH_MS = 1800;
/** 还原阅读位置后，这段时间内的滚动不记、缩放变化跟着重新对齐 */
const RESTORE_SETTLE_MS = 600;
const KEYWORD_DEBOUNCE_MS = 250;
const MARGIN_MIN_PX = 220;
const MARGIN_MAX_PX = 300;
const MARGIN_DEFAULT_PX = 260;

async function copyImage(blob: Blob) {
  const png =
    blob.type === "image/png" ? blob : new Blob([await blob.arrayBuffer()], { type: "image/png" });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

const HiddenNativeOverlay = () => null;

export function ReaderLayout({
  pdf,
  resolvedPath,
  fileBytes = null,
  getPassword,
  mainDbName,
  index,
  jumpTarget,
  jumpTextFallback,
  jumpAnnotationId,
  initialPosition,
  getInitialPosition,
  onPositionChange,
  onPageCountChange,
  onAskAI,
  prepareSendToBoard,
  onDragToBoard,
  leftToggleInHud,
  leftOpenControlled,
  onLeftOpenChange,
  leftTabRequest,
  embedded,
  excerptActionLabel,
  onExcerpt,
  onOpenChat,
}: ReaderLayoutProps) {
  usePdfI18n();

  const prefs = useReaderPrefs();
  const isEmbedded = Boolean(embedded);
  const [localLeftOpen, setLocalLeftOpen] = useState(embedded?.defaultLeftOpen ?? false);
  const [localLeftTab, setLocalLeftTab] = useState<LeftTab>("toc");
  const useLocalMargin = embedded?.defaultMarginOpen !== undefined;
  const [localMarginOpen, setLocalMarginOpen] = useState(embedded?.defaultMarginOpen ?? false);
  const leftOpen =
    leftOpenControlled !== undefined
      ? leftOpenControlled
      : isEmbedded
        ? localLeftOpen
        : prefs.leftOpen;
  const setLeftOpen = useMemoizedFn((next: boolean) => {
    if (onLeftOpenChange) {
      onLeftOpenChange(next);
      return;
    }
    if (isEmbedded) setLocalLeftOpen(next);
    else prefs.setLeftOpen(next);
  });
  const toggleLeft = useMemoizedFn(() => setLeftOpen(!leftOpen));
  const leftTab = isEmbedded ? localLeftTab : prefs.leftTab;
  const setLeftTab = useMemoizedFn((next: LeftTab) => {
    if (isEmbedded) {
      setLocalLeftTab(next);
      setLeftOpen(true);
    } else {
      prefs.setLeftTab(next);
    }
  });
  useEffect(() => {
    if (!leftTabRequest) return;
    setLeftTab(leftTabRequest.tab);
  }, [leftTabRequest, setLeftTab]);
  const marginOpen = useLocalMargin ? localMarginOpen : prefs.marginOpen;
  const toggleMargin = useMemoizedFn(() => {
    if (useLocalMargin) setLocalMarginOpen(prev => !prev);
    else useReaderPrefs.getState().toggleMargin();
  });

  const annotations = useReaderAnnotations(pdf.id);
  const bookmarkStore = useReaderBookmarks(pdf.id);
  const sourceFingerprint = usePdfSourceFingerprint(fileBytes);
  const pdfTitle = pdfDisplayTitle(pdf);
  const { related } = usePdfRelatedItems(pdf.id);
  const relatedActions = usePdfRelatedActions(pdf.id, pdfTitle);
  const dockTarget = useCurrentDockTarget();
  const [projectDocModalOpen, setProjectDocModalOpen] = useState(false);
  const [docPickerOpen, setDocPickerOpen] = useState(false);
  const [wbPickerOpen, setWbPickerOpen] = useState(false);
  const allowDockCompanion = !prepareSendToBoard && !embedded?.hideRelatedAndDock;
  const activeDocKey =
    dockTarget?.kind === "content" ? `${dockTarget.entityKind}:${dockTarget.entityId}` : null;
  const activeWhiteboardId = dockTarget?.kind === "whiteboard" ? dockTarget.whiteboardId : null;
  const linkedDocKeys = useMemo(
    () => new Set(related.documents.map(doc => `${doc.kind}:${doc.id}`)),
    [related.documents]
  );
  const linkedWbIds = useMemo(
    () => new Set(related.whiteboards.map(wb => wb.id)),
    [related.whiteboards]
  );
  const sync = useAnnotationSync(annotations, sourceFingerprint);
  const records = useMemo(() => annotations.records ?? [], [annotations.records]);
  const bookmarks = useMemo(() => bookmarkStore.bookmarks ?? [], [bookmarkStore.bookmarks]);

  const stage = useStage();
  const stageState = useStageState();
  const spreadMode = useStageSettings(settings => settings.spread);
  const pages = usePageList();
  const annotationCap = useAnnotation();
  const nativeText = useCapability(NATIVE_ANNOTATION_TEXT);
  const annotationStatus = useAnnotationState(state => state.status);
  const engineAnnotations = useAnnotationList();
  const selection = useSelection();
  const hasSelection = useSelectionState(state => state.hasSelection);
  const renderCap = useRender();
  const [snapshot, setSnapshot] = useState<ReaderSnapshot | null>(null);
  const [handTool, setHandTool] = useState(false);
  const [areaTool, setAreaTool] = useState(false);
  const [continuousHighlight, setContinuousHighlight] = useState(false);
  const [importingNative, setImportingNative] = useState(false);
  const [quickBubble, setQuickBubble] = useState<QuickAiBubbleState | null>(null);
  const quickAiSession = useMemo(createQuickAiSession, []);
  const [bubbleOperation, setBubbleOperation] = useState<{
    id: string;
    kind: "save" | "chat";
  } | null>(null);
  const bubbleOperationRef = useRef<typeof bubbleOperation>(null);
  const nativeImportRef = useRef<AbortController | null>(null);
  const sessionRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const session = new AbortController();
    sessionRef.current = session;
    const unsubscribe = subscribeDatabaseConnections(() => {
      if (getDatabaseConnection(mainDbName)?.connectionId !== annotations.connectionId)
        session.abort();
    });
    return () => {
      session.abort();
      nativeImportRef.current?.abort();
      unsubscribe();
    };
  }, [pdf.id, pdf.updateTime, mainDbName, annotations.connectionId, annotationCap]);
  const captureActionScope = () => {
    const signal = sessionRef.current?.signal ?? AbortSignal.abort();
    const scope = captureMaterialActionScope({
      databaseName: annotations.databaseName,
      connectionId: annotations.connectionId,
      signal,
    });
    return scope;
  };
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitRatio, setSplitRatio] = useState(0.54);
  const [splitDragging, setSplitDragging] = useState(false);
  const splitPointerRef = useRef<{ element: HTMLDivElement; pointerId: number } | null>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const interaction = useInteraction();
  const activeToolId = useInteractionState(state => state.activeToolId);
  const linkCap = useLink();
  const search = useSearch();
  const outlineCap = useOutline();
  const outlineItems = useOutlineState(state => state.items);

  const rootRef = useRef<HTMLDivElement>(null);
  const currentPage = stageState.currentPageIndex + 1;
  const totalPages = stageState.pageCount || pdf.pageCount || 1;
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const layoutReady = stageState.pageCount > 0;
  useEffect(() => {
    if (stageState.pageCount > 0) onPageCountChange?.(stageState.pageCount);
  }, [stageState.pageCount, onPageCountChange]);

  const pageIndexByObjNum = useMemo(() => {
    const map = new Map<number, number>();
    for (const page of pages) {
      map.set(page.ref.objectNumber, page.index);
    }
    return map;
  }, [pages]);
  const pageIndexByObjNumRef = useRef(pageIndexByObjNum);
  pageIndexByObjNumRef.current = pageIndexByObjNum;
  const readerInteraction = useMemo(
    () =>
      createReaderInteraction({
        interaction,
        render: renderCap,
        pageIndexOf: page => pageIndexByObjNumRef.current.get(page.objectNumber),
        rotationOf: page =>
          stage.listVisiblePages().find(visible => visible.ref.objectNumber === page.objectNumber)
            ?.transform.rotation ?? 0,
        onSnapshotChange: setSnapshot,
        onHandChange: setHandTool,
        onSnapshotToolChange: setAreaTool,
      }),
    [interaction, renderCap, stage]
  );
  useEffect(() => readerInteraction.connect(), [readerInteraction]);

  /* ───────── 目录（优先原生 PDF 书签，无内置目录时兜底复用后端推断章节） ───────── */

  useEffect(() => {
    void outlineCap.ensureLoaded().catch(() => undefined);
  }, [outlineCap]);

  const nativeOutline = useMemo(
    () => outlineRowsFromEngine(outlineItems, pageIndexByObjNum),
    [outlineItems, pageIndexByObjNum]
  );
  const [indexedOutline, setIndexedOutline] = useState<OutlineRow[]>([]);
  const indexReady = index.status?.state === "ready";

  useEffect(() => {
    if (nativeOutline.length > 0 || !indexReady) {
      setIndexedOutline([]);
      return;
    }
    let cancelled = false;
    void getPdfOutline({ pdfId: pdf.id, mainDbName })
      .then(nodes => {
        if (!cancelled) setIndexedOutline(outlineRowsFromIndexed(nodes));
      })
      .catch(() => {
        if (!cancelled) setIndexedOutline([]);
      });
    return () => {
      cancelled = true;
    };
  }, [nativeOutline.length, indexReady, pdf.id, mainDbName]);

  const outline = nativeOutline.length > 0 ? nativeOutline : indexedOutline;
  const outlineSource: "native" | "inferred" =
    nativeOutline.length > 0 ? "native" : indexedOutline.length > 0 ? "inferred" : "native";

  /* ───────── 原 PDF 标准标注探测与一键导入 ───────── */

  const nativeCandidates = useMemo(() => {
    if (!sourceFingerprint || annotationStatus !== "ready" || !annotations.records) return [];
    return findImportableNativeAnnotations(
      engineAnnotations,
      records,
      pageIndexByObjNum,
      sourceFingerprint
    );
  }, [
    annotationStatus,
    annotations.records,
    engineAnnotations,
    records,
    pageIndexByObjNum,
    sourceFingerprint,
  ]);

  // 删除 Tau 副本后，本次会话仍抑制原生图形，避免原框立即重新出现。
  const suppressedNative = useMemo(
    () => ({ fileBytes, connectionId: annotations.connectionId, keys: new Set<string>() }),
    [fileBytes, annotations.connectionId]
  );
  const nativeRenderers = useMemo<AnnotationRenderer[]>(() => {
    for (const record of records) {
      if ((record.type === "area" || record.type === "margin") && record.annotation.nativeSourceKey)
        for (const key of nativeAnnotationSourceKeys(record.annotation))
          suppressedNative.keys.add(key);
    }
    return [
      {
        id: "tau-native-overlay",
        for: ann =>
          (ann.subtype === "square" || ann.subtype === "text") &&
          suppressedNative.keys.has(
            nativeAnnotationKey(
              ann,
              pageIndexByObjNum.get(ann.page.objectNumber) ?? -1,
              sourceFingerprint ?? ""
            )
          ),
        component: HiddenNativeOverlay,
        interactive: true,
      },
    ];
  }, [records, pageIndexByObjNum, sourceFingerprint, suppressedNative]);

  const handleImportNative = useMemoizedFn(async () => {
    if (nativeImportRef.current || nativeCandidates.length === 0) return;
    const controller = new AbortController();
    let signal = controller.signal;
    nativeImportRef.current = controller;
    setImportingNative(true);
    try {
      const scope = captureActionScope();
      signal = scope.signal
        ? AbortSignal.any([controller.signal, scope.signal])
        : controller.signal;
      const fileContext = await readLibraryFileContext({
        databaseName: scope.databaseName,
        connectionId: scope.connectionId,
        locationId: scope.locationId,
      });
      signal.throwIfAborted();
      const result = await importNativeAnnotations({
        candidates: nativeCandidates,
        readText: nativeText.readText,
        render: renderCap,
        pages,
        store: annotations,
        signal,
        fileContext,
      });
      signal.throwIfAborted();
      await sync.restore();
      signal.throwIfAborted();
      if (result.failures.length > 0) {
        if (result.imported > 0)
          toast.warning(
            pdfText("nativeImport.partial", {
              count: pdfValue(result.imported),
              failed: pdfValue(result.failures.length),
            })
          );
        else toast.error(pdfText("nativeImport.failed"));
      } else if (result.imported > 0) {
        toast.success(pdfText("nativeImport.success", { count: pdfValue(result.imported) }));
      } else toast.info(pdfText("nativeImport.none"));
    } catch (error) {
      if (!signal.aborted) {
        console.error("[pdf-reader] 导入原 PDF 标注失败", error);
        toast.error(pdfText("nativeImport.failed"));
      }
    } finally {
      if (nativeImportRef.current === controller) {
        nativeImportRef.current = null;
        setImportingNative(false);
      }
    }
  });

  /* ───────── 阅读位置 ───────── */

  const positionRef = useRef<ReadingPosition | null>(
    getInitialPosition?.() ?? initialPosition ?? null
  );
  const onPositionChangeRef = useRef(onPositionChange);
  onPositionChangeRef.current = onPositionChange;
  // 这一时刻之前的滚动是还原 / 适配引起的，不当作阅读位置；有起始位置时首次还原前一律不记
  const restoringUntil = useRef(positionRef.current ? Infinity : 0);

  const restorePosition = useMemoizedFn(() => {
    const position = positionRef.current;
    if (!position || !layoutReady) return;
    restoreStagePosition(stage, position);
  });

  useStageEvent(
    cap => cap.onCameraChanged,
    () => {
      if (performance.now() < restoringUntil.current) return;
      if (stage.getViewportSize().height === 0) return;
      const position = readStagePosition(stage, pageIndexByObjNumRef.current);
      if (!position) return;
      positionRef.current = position;
      onPositionChangeRef.current?.(position);
    }
  );

  // 保活页重新显示时 effect 会重跑：布局就绪即还原，下一帧（视口重新量过尺寸）再对齐一次
  useEffect(() => {
    if (!layoutReady) return;
    restoringUntil.current = performance.now() + RESTORE_SETTLE_MS;
    restorePosition();
    const frame = requestAnimationFrame(restorePosition);
    return () => cancelAnimationFrame(frame);
  }, [layoutReady, restorePosition]);

  // 还原后不久的适宽 / 页边适配会改缩放，跟着再对齐
  const currentZoom = stageState.zoomLevel;
  useEffect(() => {
    if (currentZoom > 0 && performance.now() < restoringUntil.current) restorePosition();
  }, [currentZoom, restorePosition]);

  /* ───────── 页边（官方 StageSettings.pageFrame + pageChrome） ───────── */

  const [viewportWidth, setViewportWidth] = useState(() => stage.getViewportSize().width);
  useStageEvent(
    cap => cap.onViewportChanged,
    () => {
      const next = stage.getViewportSize().width;
      setViewportWidth(prev => (prev === next ? prev : next));
    }
  );

  const marginAvailable =
    spreadMode === "none" &&
    stageState.viewRotation === 0 &&
    (!splitOpen || prefs.splitDirection === "vertical");
  const marginActive = marginOpen && marginAvailable;
  const marginWidth = marginActive
    ? viewportWidth > 0
      ? Math.round(Math.min(MARGIN_MAX_PX, Math.max(MARGIN_MIN_PX, viewportWidth * 0.27)))
      : MARGIN_DEFAULT_PX
    : 0;

  useEffect(() => {
    stage.updateSettings({ pageFrame: { top: 0, right: marginWidth, bottom: 0, left: 0 } });
  }, [stage, marginWidth]);

  /* ───────── 每页纸色采样（共享给 Stage.pageChrome 内的 MarginColumn） ───────── */

  const [paperRgbByPage, setPaperRgbByPage] = useState<Record<number, Rgb | null>>({});
  const handlePaperSampled = useCallback((pageIndex: number, rgb: Rgb | null) => {
    setPaperRgbByPage(prev => {
      const existing = prev[pageIndex];
      if (existing === rgb) return prev;
      if (
        existing &&
        rgb &&
        existing[0] === rgb[0] &&
        existing[1] === rgb[1] &&
        existing[2] === rgb[2]
      ) {
        return prev;
      }
      return { ...prev, [pageIndex]: rgb };
    });
  }, []);

  /* ───────── 浮层状态 ───────── */

  const [overlay, setOverlay] = useState<ReaderOverlay | null>(null);
  const [noteTarget, setNoteTarget] = useState<NoteTarget | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [flashPin, setFlashPin] = useState<number | null>(null);
  const [flash, setFlash] = useState<PageHighlight | null>(null);
  const [landingFlash, setLandingFlash] = useState<{ pageIndex: number; y: number } | null>(null);
  const [activeRecordId, setActiveRecordId] = useState<number | null>(null);
  const [exportDialog, setExportDialog] = useState<{
    open: boolean;
    initialTab: PdfExportTab;
    initialFilter?: AnnotationFilter;
  }>({ open: false, initialTab: "pdf" });
  const [jumpHistory, setJumpHistory] = useState(EMPTY_JUMP_HISTORY);
  // 页边收起时页边草稿没有承载处，直接丢弃
  useEffect(() => {
    if (!marginActive) setNoteTarget(current => (current?.objectId === null ? null : current));
  }, [marginActive]);

  const timers = useRef<number[]>([]);
  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  };
  useEffect(() => () => timers.current.forEach(t => window.clearTimeout(t)), []);

  const dismissOverlay = useMemoizedFn(() => {
    selection.clear();
    renderCap.clearSnapshot();
    readerInteraction.clearSnapshot();
    setOverlay(null);
  });
  useOverlayDismiss(() => selection.clear(), hasSelection);
  useOverlayDismiss(() => setContinuousHighlight(false), continuousHighlight);
  useOverlayDismiss(() => readerInteraction.exitSnapshotTool(), areaTool);
  useOverlayDismiss(() => setSnapshot(null), snapshot !== null);
  useOverlayDismiss(() => setOverlay(null), overlay !== null);
  useOverlayDismiss(() => setPinned(null), pinned !== null);

  /* ───────── 跳转与返回历史栈 ───────── */

  const sectionTitleOfPage = useMemoizedFn((pageNumber: number): string | undefined => {
    const key = activeOutlineKey(outline, pageNumber);
    const row = key ? outline.find(item => item.key === key) : undefined;
    return row && !row.titleMissing ? row.title : undefined;
  });

  const triggerLandingFlash = useMemoizedFn((pageIndex: number, y: number) => {
    const next = { pageIndex, y };
    setLandingFlash(next);
    later(() => setLandingFlash(current => (current === next ? null : current)), LANDING_FLASH_MS);
  });

  const handleCitationHit = useMemoizedFn((pageIndex: number, hit: SearchHit) => {
    const rects = hit.segments.map(segment => boxToOriginRect(segment.rect));
    setFlash({ pageIndex, rects });
    later(() => setFlash(current => (current?.rects === rects ? null : current)), FLASH_MS);
  });
  const jumpNavigation = useMemo(
    () =>
      createJumpNavigation({
        stage,
        search,
        pageIndices: () => pageIndexByObjNumRef.current,
        sectionTitle: sectionTitleOfPage,
        onHistoryChange: setJumpHistory,
        onCitationHit: handleCitationHit,
        onDestination: triggerLandingFlash,
      }),
    [stage, search, sectionTitleOfPage, handleCitationHit, triggerLandingFlash]
  );
  useEffect(() => jumpNavigation.cancel, [jumpNavigation]);
  const {
    record: recordJump,
    back: handleJumpBack,
    forward: handleJumpForward,
    toDestination: jumpToDestination,
    toCitation: navigateToTarget,
    toTextSearch: navigateToTextSearch,
  } = jumpNavigation;

  const {
    preview: linkPreview,
    setPreview: setLinkPreview,
    externalHint: extHint,
    setExternalHint: setExtHint,
    enter: handleLinkHoverEnter,
    leave: handleLinkHoverLeave,
    clearTimers: clearHoverTimers,
  } = useLinkPreview({
    link: linkCap,
    activeToolId,
    pageIndexOf: page => pageIndexByObjNumRef.current.get(page.objectNumber),
    sectionTitle: sectionTitleOfPage,
  });

  const handleLinkActivate = useMemoizedFn(
    (_pageRef: PageRef, item: Link, modifiers: { external: boolean }) => {
      clearHoverTimers();
      setExtHint(null);
      setLinkPreview(current => (current?.pinned ? current : null));
      const resolution = linkCap.resolve(item.target);
      if (resolution.kind === "destination") {
        jumpToDestination(resolution.destination);
        return;
      }
      if (resolution.kind === "named") {
        switch (resolution.name) {
          case "NextPage":
            stage.nextPage({ behavior: "smooth" });
            break;
          case "PrevPage":
            stage.previousPage({ behavior: "smooth" });
            break;
          case "FirstPage":
            recordJump(0, 0);
            stage.goToFirstPage({ behavior: "smooth" });
            break;
          case "LastPage":
            recordJump(Math.max(0, totalPages - 1), 0);
            stage.goToLastPage({ behavior: "smooth" });
            break;
        }
        return;
      }
      if (resolution.kind === "uri") {
        const classified = classifyLinkUri(resolution.uri);
        if (classified.kind === "blocked") {
          toast.error(pdfText("link.blockedProtocol"));
          return;
        }
        if (classified.kind === "web" && !modifiers.external) {
          void openWebInDock(classified.uri).catch(() => toast.error(pdfText("link.openFailed")));
        } else {
          void openExternal(classified.uri).catch(() => toast.error(pdfText("link.openFailed")));
        }
      }
    }
  );

  const scrollToRect = useCallback(
    (pageNumber: number, rect?: { x: number; y: number; width: number; height: number }) => {
      const pageIndex = Math.max(0, pageNumber - 1);
      if (rect) {
        stage.reveal(pageIndex, { rect, align: { y: "center" }, behavior: "smooth" });
      } else {
        stage.goToPage(pageIndex, { behavior: "smooth" });
      }
    },
    [stage]
  );

  // 每个跳转目标只跳一次：保活页重新显示时 effect 重跑，不能再跳回旧目标
  const handledJump = useRef<PdfCitationTarget | null>(null);
  useEffect(() => {
    if (!jumpTarget || !layoutReady || handledJump.current === jumpTarget) return;
    handledJump.current = jumpTarget;
    void navigateToTarget(jumpTarget);
  }, [jumpTarget, layoutReady, navigateToTarget]);

  const handledTextJumpSeq = useRef<number | null>(null);
  useEffect(() => {
    if (!jumpTextFallback || !layoutReady || handledTextJumpSeq.current === jumpTextFallback.seq) {
      return;
    }
    handledTextJumpSeq.current = jumpTextFallback.seq;
    let active = true;
    let completed = false;
    void navigateToTextSearch(jumpTextFallback.snippet).then(outcome => {
      if (!active) return;
      completed = outcome !== "cancelled";
      if (outcome === "found") jumpTextFallback.onFound?.();
      if (outcome === "not_found") jumpTextFallback.onNotFound?.();
    });
    return () => {
      active = false;
      jumpNavigation.cancel();
      if (!completed) handledTextJumpSeq.current = null;
    };
  }, [jumpTextFallback, layoutReady, navigateToTextSearch, jumpNavigation]);

  const jumpToRecord = useMemoizedFn((record: PdfAnnotation) => {
    selection.clear();
    const rect = annotationRect(record);
    recordJump(Math.max(0, annotationPage(record) - 1), rect?.y ?? 0);
    scrollToRect(annotationPage(record), rect ?? undefined);
    setActiveRecordId(record.id);
    if (hasNote(record) || isMarginNote(record)) {
      setPinned(record.id);
      setFlashPin(record.id);
      later(() => setFlashPin(current => (current === record.id ? null : current)), 1800);
    } else if (record.type === "area") {
      setOverlay({ kind: "area", recordId: record.id });
    } else {
      sync.selectRecord(record);
    }
  });

  const pendingAnnotation = useRef<number | null>(null);
  useEffect(() => {
    pendingAnnotation.current =
      typeof jumpAnnotationId === "number" ? jumpAnnotationId : (jumpAnnotationId?.id ?? null);
  }, [jumpAnnotationId]);
  useEffect(() => {
    const id = pendingAnnotation.current;
    if (id == null || !layoutReady) return;
    const record = records.find(r => r.id === id);
    if (!record) return;
    pendingAnnotation.current = null;
    jumpToRecord(record);
  }, [jumpAnnotationId, layoutReady, records, jumpToRecord]);

  /* ───────── 书签 ───────── */

  const bookmarkedPages = useMemo(
    () => new Set(bookmarks.map(bookmarkPage).filter((p): p is number => p != null)),
    [bookmarks]
  );
  const toggleBookmark = useMemoizedFn((pageNumber: number) => {
    const existing = bookmarks.find(b => bookmarkPage(b) === pageNumber);
    if (existing) {
      void bookmarkStore.remove(existing);
      return;
    }
    const sectionKey = activeOutlineKey(outline, pageNumber);
    const section = outline.find(row => row.key === sectionKey)?.title;
    void bookmarkStore.add(pageNumber, section ?? `第 ${pageNumber} 页`);
  });

  /* ───────── 标注动作 ───────── */

  const quoteOf = (record: PdfAnnotation): PdfQuote => {
    if (isMarginNote(record)) {
      return { kind: "margin", pageNumber: annotationPage(record), text: noteText(record) };
    }
    return record.type === "area"
      ? {
          kind: "area",
          pageNumber: annotationPage(record),
          text: "",
          imageUrl: record.areaData?.captureUrl,
        }
      : {
          kind: "annotation",
          pageNumber: annotationPage(record),
          text: annotationText(record.annotation),
        };
  };

  const closeQuickBubble = useMemoizedFn(() => {
    quickAiSession.cancel();
    bubbleOperationRef.current = null;
    setBubbleOperation(null);
    setQuickBubble(null);
  });
  useEffect(() => closeQuickBubble, [closeQuickBubble]);
  useEffect(() => selection.onCommitted(closeQuickBubble), [selection, closeQuickBubble]);
  useStageEvent(
    cap => cap.onViewportChanged,
    () => {
      if (
        quickBubble &&
        !stage
          .listVisiblePages()
          .some(page => page.ref.objectNumber === quickBubble.pageRef.objectNumber)
      )
        closeQuickBubble();
    }
  );

  const beginQuickAiBubble = useMemoizedFn(
    (
      params: Omit<QuickAiBubbleState, "id" | "scope" | "status" | "modelLabel" | "text">
    ): QuickAiBubbleState | null => {
      const scope = captureActionScope();
      if (!isMaterialActionActive(scope)) return null;
      const request = quickAiSession.begin(scope.signal ?? AbortSignal.abort());
      const bubble: QuickAiBubbleState = {
        ...params,
        id: request.id,
        scope: { ...scope, signal: request.signal },
        status: "preparing",
        modelLabel: "",
        text: "",
      };
      bubbleOperationRef.current = null;
      setBubbleOperation(null);
      setQuickBubble(bubble);
      return bubble;
    }
  );

  const bubbleIsActive = (bubble: QuickAiBubbleState) =>
    quickAiSession.isCurrent(bubble.id) && isMaterialActionActive(bubble.scope);

  const failQuickAiBubble = useMemoizedFn((bubble: QuickAiBubbleState, error: unknown) => {
    if (!bubbleIsActive(bubble)) return;
    console.error("[pdf-reader] Quick AI failed", error);
    setQuickBubble(current =>
      current?.id === bubble.id
        ? {
            ...current,
            status: "error",
            error: error instanceof Error ? error.message : pdfText("quickAi.failed"),
          }
        : current
    );
  });

  const startQuickAiBubble = useMemoizedFn(
    (bubble: QuickAiBubbleState, image?: QuickAiImageInput) => {
      if (!bubbleIsActive(bubble)) return;
      try {
        const handle = streamPdfQuickAi({
          pdfId: pdf.id,
          fileName: pdf.fileName,
          mainDbName,
          pageNumber: bubble.pageNumber,
          action: bubble.action,
          text: bubble.sourceText,
          image,
          signal: bubble.scope.signal ?? AbortSignal.abort(),
          onDelta: text => {
            if (!bubbleIsActive(bubble)) return;
            setQuickBubble(current => (current?.id === bubble.id ? { ...current, text } : current));
          },
        });
        setQuickBubble(current =>
          current?.id === bubble.id
            ? { ...bubble, status: "streaming", modelLabel: handle.modelLabel, text: current.text }
            : current
        );
        void handle.result.then(result => {
          if (!bubbleIsActive(bubble) || result.aborted) return;
          if (!result.ok || !result.text.trim()) {
            failQuickAiBubble(bubble, new Error(result.error || pdfText("quickAi.failed")));
            return;
          }
          setQuickBubble(current =>
            current?.id === bubble.id ? { ...current, status: "done", text: result.text } : current
          );
        });
      } catch (error) {
        failQuickAiBubble(bubble, error);
      }
    }
  );

  const runBubbleOperation = useMemoizedFn(
    async (kind: "save" | "chat", run: (bubble: QuickAiBubbleState) => Promise<void>) => {
      const bubble = quickBubble;
      if (
        !bubble ||
        bubble.status !== "done" ||
        !bubble.text.trim() ||
        !bubbleIsActive(bubble) ||
        bubbleOperationRef.current?.id === bubble.id
      )
        return;
      const operation = { id: bubble.id, kind };
      bubbleOperationRef.current = operation;
      setBubbleOperation(operation);
      try {
        await run(bubble);
        if (bubbleIsActive(bubble)) closeQuickBubble();
      } catch (error) {
        if (!bubbleIsActive(bubble)) return;
        console.error("[pdf-reader] Quick AI action failed", error);
        toast.error(
          pdfText(kind === "save" ? "feedback.noteSaveFailed" : "feedback.captureUploadFailed")
        );
      } finally {
        if (bubbleOperationRef.current === operation) {
          bubbleOperationRef.current = null;
          setBubbleOperation(null);
        }
      }
    }
  );

  const handleSaveBubbleAsMarginNote = useMemoizedFn(() =>
    runBubbleOperation("save", async bubble => {
      await savePdfQuickAiNote(
        bubble,
        annotations,
        sync.createFromSelection,
        selection.hasSelection(),
        prefs.lastColor
      );
      if (bubbleIsActive(bubble)) toast.success(pdfText("quickAi.savedToMargin"));
    })
  );

  const handleContinueBubbleInChat = useMemoizedFn(() =>
    runBubbleOperation("chat", async bubble => {
      if (!onAskAI) return;
      const quote = await preparePdfQuickAiQuote(bubble);
      if (!bubbleIsActive(bubble)) return;
      onAskAI(quote, {
        actionLabel: pdfText(`quickAi.action.${bubble.action}`),
        answer: bubble.text,
      });
      selection.clear();
    })
  );

  const askWith = useMemoizedFn((quote: PdfQuote) => {
    onAskAI?.(quote);
    annotationCap.selection.clear();
    setOverlay(null);
  });

  const copyText = async (
    text: string,
    label: "copy.original" | "copy.notes" = "copy.original"
  ) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(pdfText("feedback.copied", { label: pdfText(label) }));
    } catch {
      toast.error(pdfText("feedback.copyFailed"));
    }
  };

  const readSelectedText = useMemoizedFn(async () => {
    try {
      const raw = await selection.readText();
      return joinSelectedLines(raw.split(/\r?\n/));
    } catch {
      return "";
    }
  });

  const captureSnapshotInfo = readerInteraction.takeSnapshot;

  const removeRecord = useMemoizedFn((record: PdfAnnotation) => {
    setOverlay(null);
    if (pinned === record.id) setPinned(null);
    annotationCap.selection.clear();

    const showUndoToast = (undo: () => Promise<unknown>) => {
      toast.info(
        isMarginNote(record)
          ? pdfText("feedback.marginDeleted")
          : pdfText("feedback.annotationDeleted"),
        {
          duration: 5000,
          action: {
            get label() {
              return pdfText("action.undo");
            },
            onClick: () => {
              void undo();
            },
          },
        }
      );
    };

    if (!isEngineAnnotation(record)) {
      void annotations.remove(record).then(() => showUndoToast(() => annotations.restore(record)));
      return;
    }

    void sync.deleteMarkup(record).then(result => {
      if (result) showUndoToast(result.undo);
    });
  });

  const openNote = useMemoizedFn((record: PdfAnnotation) => {
    selection.clear();
    const rect = annotationRect(record);
    const originRect = rect
      ? { origin: { x: rect.x, y: rect.y }, size: { width: rect.width, height: rect.height } }
      : record.annotation.rect;
    setNoteTarget({
      objectId: record.annotation.id,
      pageIndex: annotationPage(record) - 1,
      rect: originRect,
    });
    annotationCap.selection.clear();
    setOverlay(null);
    setPinned(null);
  });

  /* ───────── 查找 ───────── */

  const find = useFind({
    pdf,
    mainDbName,
    index,
    onNavigate: navigateToTarget,
  });

  const readerValue: ReaderContextValue = {
    records,
    bookmarkedPages,
    overlay,
    noteTarget,
    pinned,
    flashPin,
    flash,
    landingFlash,
    snapshot: snapshot
      ? { pageIndex: snapshot.pageIndex, rect: boxToOriginRect(snapshot.rect) }
      : null,
    canAsk: Boolean(onAskAI),
    newStyle: prefs.lastStyle,
    marginWidth,
    toggleBookmark,
    setPinned,
    selectArea: recordId => {
      selection.clear();
      setOverlay(recordId == null ? null : { kind: "area", recordId });
    },
    selectAnnotation: record => {
      setPinned(null);
      setOverlay(null);
      setActiveRecordId(record.id);
      sync.selectRecord(record);
    },
    dismissOverlay,
    disableAnnotationDrag: activeToolId === "pan" || areaTool,

    markSelection: color => {
      prefs.setLastColor(color);
      void sync.createFromSelection(prefs.lastStyle, color);
    },
    setNewStyle: style => prefs.setLastStyle(style),
    noteSelection: () => {
      void sync.createFromSelection(prefs.lastStyle, prefs.lastColor).then(created => {
        const first = created[0];
        if (!first) return;
        setNoteTarget({
          objectId: first.annotation.id,
          pageIndex: first.annotation.pageIndex,
          rect: first.annotation.rect,
        });
      });
    },
    cardSelection: () => {
      const scope = captureActionScope();
      void convertPdfSelectionToCard(
        () => sync.createFromSelection(prefs.lastStyle, prefs.lastColor),
        scope
      )
        .then(() => {
          invalidatePdfRelated(mainDbName, pdf.id);
        })
        .catch(error => {
          if (isMaterialActionActive(scope))
            toast.error(error instanceof Error ? error.message : "转为卡片失败");
        });
    },
    flashcardSelection: () => {
      const scope = captureActionScope();
      if (!isMaterialActionActive(scope)) return;
      void sync
        .createFromSelection(prefs.lastStyle, prefs.lastColor, {
          snapshot: selection.getSnapshot(),
          notes: [],
          signal: scope.signal ?? AbortSignal.abort(),
        })
        .then(created => {
          if (!isMaterialActionActive(scope)) return;
          const first = created[0];
          if (!first) return;
          const text = quoteOf(first).text || annotationText(first.annotation);
          if (!text.trim()) return;
          openQuickCaptureFlashcard(
            {
              selectedText: text.trim(),
              contextText: text.trim(),
              sourceAnchor: {
                kind: "material",
                materialKind: "pdf-annotation",
                materialId: first.id,
                pdfId: pdf.id,
                page: annotationPage(first),
                title: pdf.fileName || `PDF #${pdf.id}`,
                excerpt: text.trim().slice(0, 240),
              },
            },
            scope
          );
        })
        .catch(error => {
          if (isMaterialActionActive(scope))
            toast.error(error instanceof Error ? error.message : pdfText("card.flashcardFailed"));
        });
    },
    askSelection: () => {
      const selectedPages = selection.listSelectedPages();
      const firstPageRef = selectedPages[0];
      const pageIndex = firstPageRef
        ? (pageIndexByObjNumRef.current.get(firstPageRef.objectNumber) ??
          currentPageRef.current - 1)
        : currentPageRef.current - 1;
      void readSelectedText().then(text => {
        if (!text) return;
        askWith({ kind: "selection", pageNumber: pageIndex + 1, text });
        selection.clear();
      });
    },
    quickAskSelection: (action: QuickAiTextAction) => {
      const snap = structuredClone(selection.getSnapshot());
      const firstEntry = snap.pages.find(entry => entry.segments.length > 0);
      if (!snap.range || !firstEntry) return;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const seg of firstEntry.segments) {
        const q = seg.quad;
        minX = Math.min(minX, q.upperLeft.x, q.lowerLeft.x);
        minY = Math.min(minY, q.upperLeft.y, q.upperRight.y);
        maxX = Math.max(maxX, q.upperRight.x, q.lowerRight.x);
        maxY = Math.max(maxY, q.lowerLeft.y, q.lowerRight.y);
      }
      const bounds = {
        x: minX,
        y: minY,
        width: Math.max(12, maxX - minX),
        height: Math.max(12, maxY - minY),
      };
      const pageIndex =
        pageIndexByObjNumRef.current.get(firstEntry.page.objectNumber) ??
        currentPageRef.current - 1;
      const bubble = beginQuickAiBubble({
        action,
        pageRef: firstEntry.page,
        pageNumber: pageIndex + 1,
        bounds,
        sourceText: "",
        sourceKind: "selection",
        sourceSelection: snap,
      });
      if (!bubble) return;
      void selection
        .readTextInRange(snap.range)
        .then(raw => {
          if (!bubbleIsActive(bubble)) return;
          const text = joinSelectedLines(raw.split(/\r?\n/));
          if (!text) throw new Error(pdfText("quickAi.selectionEmpty"));
          startQuickAiBubble({ ...bubble, sourceText: text });
        })
        .catch(error => failQuickAiBubble(bubble, error));
    },
    copySelection: () => {
      void readSelectedText().then(text => {
        if (text) void copyText(text);
        selection.clear();
      });
    },
    canSendToBoard: Boolean(
      prepareSendToBoard || (allowDockCompanion && dockTarget?.kind === "whiteboard")
    ),
    sendToBoardLabel:
      !prepareSendToBoard && dockTarget?.kind === "whiteboard"
        ? pdfText("dock.dropToBoard")
        : undefined,
    sendToBoardAccent: !prepareSendToBoard && dockTarget?.kind === "whiteboard",
    // 先按上次的颜色划线落库，再把这条标注交给宿主白板或右侧 WhiteboardDock：摘录与标注共用一个 annotationId
    sendSelectionToBoard: () => {
      const send = prepareSendToBoard?.();
      if (prepareSendToBoard) {
        if (!send) return;
        void sync.createFromSelection(prefs.lastStyle, prefs.lastColor).then(created => {
          const first = created[0];
          if (first) send(first);
        });
        return;
      }
      if (dockTarget?.kind !== "whiteboard") return;
      const targetBoard = dockTarget;
      void sync.createFromSelection(prefs.lastStyle, prefs.lastColor).then(async created => {
        const first = created[0];
        if (!first) return;
        const ok = await targetBoard.dropPdfExcerpt(pdf, first, pdfTitle);
        if (ok) toast.success(pdfText("dock.droppedToBoard"));
      });
    },
    sendNewAreaToBoard:
      !prepareSendToBoard && dockTarget?.kind === "whiteboard"
        ? () => {
            const targetBoard = dockTarget;
            const scope = captureActionScope();
            void savePdfSnapshot(captureSnapshotInfo, annotations, scope, prefs.lastColor)
              .then(async created => {
                if (!created || !isMaterialActionActive(scope)) return;
                const ok = await targetBoard.dropPdfExcerpt(pdf, created, pdfTitle);
                if (ok) {
                  readerInteraction.clearSnapshot();
                  toast.success(pdfText("dock.droppedToBoard"));
                }
              })
              .catch(error => {
                if (!isMaterialActionActive(scope)) return;
                console.error("[pdf-reader] 保存区域标注并落入白板失败", error);
                toast.error(pdfText("feedback.captureUploadFailed"));
              });
          }
        : undefined,
    sendToBoard: record => {
      const send = prepareSendToBoard?.();
      if (prepareSendToBoard) {
        if (!send) return;
        send(record);
        return;
      }
      if (dockTarget?.kind !== "whiteboard") return;
      void Promise.resolve(dockTarget.dropPdfExcerpt(pdf, record, pdfTitle)).then(ok => {
        if (ok) toast.success(pdfText("dock.droppedToBoard"));
      });
    },
    dragToBoard: onDragToBoard
      ? (record, event) => {
          onDragToBoard(record, event);
        }
      : allowDockCompanion && dockTarget?.kind === "whiteboard" && dockTarget.startPdfExcerptDrag
        ? (record, event) => {
            dockTarget.startPdfExcerptDrag?.(pdf, record, pdfTitle, event);
          }
        : undefined,
    insertToDocLabel:
      onExcerpt && excerptActionLabel
        ? excerptActionLabel
        : allowDockCompanion && dockTarget?.kind === "content"
          ? pdfText("dock.insertTo", { title: pdfValue(dockTarget.title) })
          : undefined,
    insertSelectionToDoc: onExcerpt
      ? () => {
          const scope = captureActionScope();
          const selectedPages = selection.listSelectedPages();
          const firstPageRef = selectedPages[0];
          const pageIndex = firstPageRef
            ? (pageIndexByObjNumRef.current.get(firstPageRef.objectNumber) ??
              currentPageRef.current - 1)
            : currentPageRef.current - 1;
          void insertPdfSelectionExcerpt(
            readSelectedText,
            (text, actionScope) =>
              onExcerpt({ pdfId: pdf.id, pageNumber: pageIndex + 1, text }, actionScope),
            scope
          )
            .then(ok => {
              if (ok) selection.clear();
            })
            .catch(error => {
              if (!isMaterialActionActive(scope)) return;
              console.error("[pdf-reader] 摘录选区失败", error);
              toast.error(pdfText("feedback.noteSaveFailed"));
            });
        }
      : allowDockCompanion && dockTarget?.kind === "content"
        ? () => {
            const targetDoc = dockTarget;
            const selectedPages = selection.listSelectedPages();
            const firstPageRef = selectedPages[0];
            const pageIndex = firstPageRef
              ? (pageIndexByObjNumRef.current.get(firstPageRef.objectNumber) ??
                currentPageRef.current - 1)
              : currentPageRef.current - 1;
            void readSelectedText().then(async text => {
              if (!text) return;
              const ok = await targetDoc.insertPdfExcerpt({
                pdfId: pdf.id,
                sourceTitle: pdfTitle,
                pageNumber: pageIndex + 1,
                quote: text,
              });
              if (ok) {
                selection.clear();
                toast.success(pdfText("dock.insertedTo", { title: pdfValue(targetDoc.title) }));
              }
            });
          }
        : undefined,
    insertNewAreaToDoc: onExcerpt
      ? () => {
          const scope = captureActionScope();
          void uploadPdfSnapshot(captureSnapshotInfo, scope)
            .then(async area => {
              if (!area || !isMaterialActionActive(scope)) return;
              const ok = await onExcerpt(
                {
                  pdfId: pdf.id,
                  pageNumber: area.pageIndex + 1,
                  text: "",
                  imageUrl: area.captureUrl,
                },
                scope
              );
              if (ok && isMaterialActionActive(scope)) readerInteraction.clearSnapshot();
            })
            .catch(error => {
              if (!isMaterialActionActive(scope)) return;
              console.error("[pdf-reader] 截图上传并摘录失败", error);
              toast.error(pdfText("feedback.captureUploadFailed"));
            });
        }
      : allowDockCompanion && dockTarget?.kind === "content"
        ? () => {
            const targetDoc = dockTarget;
            const scope = captureActionScope();
            void uploadPdfSnapshot(captureSnapshotInfo, scope)
              .then(async area => {
                if (!area || !isMaterialActionActive(scope)) return;
                const ok = await targetDoc.insertPdfExcerpt({
                  pdfId: pdf.id,
                  sourceTitle: pdfTitle,
                  pageNumber: area.pageIndex + 1,
                  imageUrl: area.captureUrl,
                });
                if (ok) {
                  readerInteraction.clearSnapshot();
                  toast.success(pdfText("dock.insertedTo", { title: pdfValue(targetDoc.title) }));
                }
              })
              .catch(error => {
                if (!isMaterialActionActive(scope)) return;
                console.error("[pdf-reader] 截图上传并摘入文档失败", error);
                toast.error(pdfText("feedback.captureUploadFailed"));
              });
          }
        : undefined,
    insertRecordToDoc: onExcerpt
      ? record => {
          const scope = captureActionScope();
          if (!isMaterialActionActive(scope)) return;
          void onExcerpt(
            {
              pdfId: pdf.id,
              pageNumber: annotationPage(record),
              text: record.type === "area" ? "" : annotationText(record.annotation),
              note: noteText(record) || undefined,
              imageUrl: record.areaData?.captureUrl,
              annotationId: record.id,
            },
            scope
          );
        }
      : allowDockCompanion && dockTarget?.kind === "content"
        ? record => {
            const targetDoc = dockTarget;
            void Promise.resolve(
              targetDoc.insertPdfExcerpt({
                pdfId: pdf.id,
                sourceTitle: pdfTitle,
                pageNumber: annotationPage(record),
                quote: record.type === "area" ? "" : annotationText(record.annotation),
                note: noteText(record),
                imageUrl: record.areaData?.captureUrl,
                annotationId: record.id,
              })
            ).then(ok => {
              if (ok) {
                toast.success(pdfText("dock.insertedTo", { title: pdfValue(targetDoc.title) }));
              }
            });
          }
        : undefined,

    saveNewArea: () => {
      const scope = captureActionScope();
      void savePdfSnapshot(captureSnapshotInfo, annotations, scope, prefs.lastColor).catch(
        error => {
          if (!isMaterialActionActive(scope)) return;
          console.error("[pdf-reader] 保存区域标注失败", error);
          toast.error(pdfText("feedback.captureUploadFailed"));
        }
      );
    },
    askNewArea: () => {
      const scope = captureActionScope();
      void uploadPdfSnapshot(captureSnapshotInfo, scope)
        .then(area => {
          if (!area || !isMaterialActionActive(scope)) return;
          askWith({
            kind: "area",
            pageNumber: area.pageIndex + 1,
            text: "",
            imageUrl: area.captureUrl,
          });
        })
        .catch(error => {
          if (!isMaterialActionActive(scope)) return;
          console.error("[pdf-reader] 截图上传失败", error);
          toast.error(pdfText("feedback.captureUploadFailed"));
        });
    },
    quickAskNewArea: (action: QuickAiAreaAction) => {
      if (!snapshot) return;
      const bubble = beginQuickAiBubble({
        action,
        pageRef: snapshot.page,
        pageNumber: snapshot.pageIndex + 1,
        bounds: snapshot.rect,
        sourceText: "",
        sourceKind: "area",
      });
      if (!bubble) return;
      void (async () => {
        try {
          const info = await captureSnapshotInfo();
          if (!bubbleIsActive(bubble)) return;
          if (!info) throw new Error(pdfText("quickAi.imageReadFailed"));
          const image = await blobToQuickAiImage(info.blob, bubble.scope.signal);
          startQuickAiBubble({ ...bubble, sourceArea: info }, image);
        } catch (error) {
          failQuickAiBubble(bubble, error);
        }
      })();
    },
    copyNewArea: () => {
      void (async () => {
        try {
          const info = await captureSnapshotInfo();
          if (!info) return;
          await copyImage(info.blob);
          toast.success(pdfText("feedback.imageCopied"));
        } catch {
          toast.error(pdfText("feedback.imageCopyFailed"));
        }
      })();
    },

    recolor: (record, color) => {
      prefs.setLastColor(color);
      if (!isEngineAnnotation(record)) {
        void annotations.setAreaColor(record, color);
        return;
      }
      void sync.updateMarkup(record, { color: COLOR_SPECS[color].pdfHex }, color);
    },
    setStyle: (record, style) => {
      prefs.setLastStyle(style);
      void sync.setMarkupStyle(record, style);
    },
    toCard: record => {
      void convertMaterialToCard(
        { kind: "pdf-annotation", id: record.id },
        { ...captureActionScope(), preferDock: true }
      ).then(() => invalidatePdfRelated(mainDbName, pdf.id));
    },
    toFlashcard: record => {
      const scope = captureActionScope();
      if (!isMaterialActionActive(scope)) return;
      const text = quoteOf(record).text || annotationText(record.annotation) || noteText(record);
      if (!text.trim()) return;
      openQuickCaptureFlashcard(
        {
          selectedText: text.trim(),
          contextText: text.trim(),
          sourceAnchor: {
            kind: "material",
            materialKind: "pdf-annotation",
            materialId: record.id,
            pdfId: pdf.id,
            page: annotationPage(record),
            title: pdf.fileName || `PDF #${pdf.id}`,
            excerpt: text.trim().slice(0, 240),
          },
        },
        scope
      );
    },
    openNote,
    ask: record => askWith(quoteOf(record)),
    quickAskRecord: (record, action) => {
      const pageIndex = annotationPage(record) - 1;
      const pageInfo = pages.find(p => p.index === pageIndex);
      const rect = annotationRect(record);
      if (!pageInfo || !rect) return;
      annotationCap.selection.clear();
      setOverlay(null);
      const bubble = beginQuickAiBubble({
        action,
        pageRef: pageInfo.ref,
        pageNumber: pageIndex + 1,
        bounds: rect,
        sourceText: record.type === "area" ? noteText(record) : quoteOf(record).text,
        sourceKind: record.type === "area" ? "area" : "annotation",
        recordId: record.id,
        sourceImageUrl: record.type === "area" ? record.areaData?.captureUrl : undefined,
      });
      if (!bubble) return;
      if (record.type !== "area") {
        startQuickAiBubble(bubble);
        return;
      }
      void (async () => {
        try {
          if (!bubble.sourceImageUrl) throw new Error(pdfText("quickAi.imageReadFailed"));
          const image = await imageUrlToQuickAiImage(bubble.sourceImageUrl, bubble.scope);
          startQuickAiBubble(bubble, image);
        } catch (error) {
          failQuickAiBubble(bubble, error);
        }
      })();
    },
    copy: record => {
      if (record.type === "area") {
        const url = record.areaData?.captureUrl;
        if (!url) return;
        void fetch(url)
          .then(res => res.blob())
          .then(copyImage)
          .then(() => toast.success(pdfText("feedback.imageCopied")))
          .catch(() => toast.error(pdfText("feedback.imageCopyFailed")));
        return;
      }
      const quote = quoteOf(record);
      void copyText(quote.text, quote.kind === "margin" ? "copy.notes" : "copy.original");
    },
    remove: removeRecord,
    clearNote: record => {
      // 页边批注只有笔记，清空即删除整条
      if (isMarginNote(record)) {
        removeRecord(record);
        return;
      }
      const previous = record.notes;
      setPinned(null);
      void annotations.updateNotes(record.id, []).then(() =>
        toast.info(pdfText("feedback.noteDeleted"), {
          duration: 5000,
          action: {
            get label() {
              return pdfText("action.undo");
            },
            onClick: () => void annotations.updateNotes(record.id, previous),
          },
        })
      );
    },
    draftMargin: (pageIndex, point) => {
      annotationCap.selection.clear();
      setOverlay(null);
      setPinned(null);
      setNoteTarget({
        objectId: null,
        pageIndex,
        rect: { origin: point, size: { width: 0, height: 0 } },
      });
    },
    saveMarginDraft: async notes => {
      const target = noteTarget;
      if (target?.objectId !== null || !target) return;
      if (!notesPlainText(notes)) {
        setNoteTarget(null);
        return;
      }
      try {
        await annotations.createMargin(target.pageIndex, target.rect.origin, notes);
        setNoteTarget(null);
      } catch (error) {
        console.error("[pdf-reader] 保存页边批注失败", error);
        toast.error(pdfText("feedback.marginFailed"));
      }
    },

    closeNote: () => setNoteTarget(null),
    saveNote: async (record, notes) => {
      if (isMarginNote(record) && !notesPlainText(notes)) {
        setNoteTarget(null);
        removeRecord(record);
        return;
      }
      await annotations.updateNotes(record.id, notes);
      setNoteTarget(null);
    },
  };

  /* ───────── 视图操作 ───────── */

  const zoomLabel = (() => {
    if (stageState.zoomMode === "fit-width") return pdfText("zoom.fitWidth");
    if (stageState.zoomMode === "fit-page") return pdfText("zoom.fitPage");
    return `${pdfValue(Math.round((stageState.zoomLevel || 1) * 100))}%`;
  })();

  const cycleZoom = () => {
    if (stageState.zoomMode === "fit-width") stage.fitPage();
    else if (stageState.zoomMode === "fit-page") stage.zoomTo(1);
    else stage.fitWidth();
  };

  const toggleSpread = useMemoizedFn(() =>
    stage.updateSettings({ spread: spreadMode === "none" ? "odd" : "none" })
  );

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void rootRef.current?.requestFullscreen?.();
  };

  /* ───────── 抓手与键位 ───────── */

  const panning = activeToolId === "pan";
  const toggleHandTool = useMemoizedFn(() => {
    const enabled = readerInteraction.toggleHand();
    if (enabled) {
      selection.clear();
      setContinuousHighlight(false);
    }
  });

  const toggleAreaTool = useMemoizedFn(() => {
    const enabled = readerInteraction.toggleSnapshotTool();
    if (enabled) {
      selection.clear();
      setContinuousHighlight(false);
    }
  });

  const toggleContinuousHighlight = useMemoizedFn(() => {
    const next = !continuousHighlight;
    if (next) {
      selection.clear();
      if (handTool) readerInteraction.toggleHand();
      readerInteraction.exitSnapshotTool();
    }
    setContinuousHighlight(next);
  });

  useEffect(() => {
    if (!continuousHighlight) return;
    return selection.onCommitted(() => {
      void sync.createFromSelection(prefs.lastStyle, prefs.lastColor);
    });
  }, [continuousHighlight, selection, sync, prefs.lastStyle, prefs.lastColor]);

  const handleSplitterPointerEnd = useMemoizedFn(() => {
    const capture = splitPointerRef.current;
    splitPointerRef.current = null;
    if (capture?.element.hasPointerCapture(capture.pointerId)) {
      capture.element.releasePointerCapture(capture.pointerId);
    }
    setSplitDragging(false);
  });

  const closeSplitView = useMemoizedFn(() => {
    handleSplitterPointerEnd();
    setSplitOpen(false);
  });

  const toggleSplitView = useMemoizedFn(() => {
    handleSplitterPointerEnd();
    setSplitOpen(prev => !prev);
  });

  const handleSplitterPointerDown = useMemoizedFn((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || splitPointerRef.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    splitPointerRef.current = { element: e.currentTarget, pointerId: e.pointerId };
    setSplitDragging(true);
  });

  const handleSplitterPointerMove = useMemoizedFn((e: React.PointerEvent<HTMLDivElement>) => {
    if (splitPointerRef.current?.pointerId !== e.pointerId || !splitContainerRef.current) return;
    const rect = splitContainerRef.current.getBoundingClientRect();
    const ratio =
      prefs.splitDirection === "vertical"
        ? (e.clientY - rect.top) / Math.max(1, rect.height)
        : (e.clientX - rect.left) / Math.max(1, rect.width);
    setSplitRatio(Math.min(0.75, Math.max(0.25, ratio)));
  });

  useEffect(() => handleSplitterPointerEnd, [handleSplitterPointerEnd]);

  const handleSelectionKey = useMemoizedFn((key: string): boolean => {
    if (
      !hasSelection ||
      continuousHighlight ||
      noteTarget ||
      overlay ||
      snapshot ||
      pinned !== null ||
      annotationCap.selection.getSelected().length > 0
    )
      return false;
    if (key >= "1" && key <= "5") {
      const picked = PICKABLE_COLORS[Number(key) - 1];
      if (!picked) return false;
      readerValue.markSelection(picked);
      return true;
    }
    if (key === "n" || key === "N") {
      readerValue.noteSelection();
      return true;
    }
    if (key === "c" || key === "C") {
      readerValue.cardSelection();
      return true;
    }
    if ((key === "q" || key === "Q") && onAskAI) {
      readerValue.askSelection();
      return true;
    }
    return false;
  });

  // Ctrl/⌘+F 由全局查找条统一接收，阅读器在场时经查找接管转给阅读器自己的查找条
  useFindOwner(find.open);
  useEffect(() => {
    const withinReader = (target: EventTarget | null) =>
      target === document.body ||
      (target instanceof Node && Boolean(rootRef.current?.contains(target)));
    const onControl = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      Boolean(target.closest("button, a, [role=button], [role=menuitem]"));
    const popHeldTools = readerInteraction.releaseHeld;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        isEditableTarget(e.target) ||
        !withinReader(e.target)
      )
        return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        e.stopPropagation();
        void sync.redo();
        return;
      }
      if (mod && !e.altKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) void sync.redo();
        else void sync.undo();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key === "[") {
        e.preventDefault();
        e.stopPropagation();
        handleJumpBack();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key === "]") {
        e.preventDefault();
        e.stopPropagation();
        handleJumpForward();
        return;
      }
      if (e.key === " " && !mod && !onControl(e.target)) {
        e.preventDefault();
        if (!e.repeat) {
          selection.clear();
          readerInteraction.hold("space", true);
        }
        return;
      }
      if (e.key === "Alt") {
        if (!e.repeat) readerInteraction.hold("alt", true);
        return;
      }
      if (mod || e.altKey || e.shiftKey) return;
      if (e.target instanceof Element && e.target.closest('[role="search"], [role="dialog"]'))
        return;
      // 有文本选区且非连续划线时，支持伴读风格单键快捷键：1-5 五色落标 / N 写批注 / C 转卡片 / Q 问 AI
      if (!e.repeat && handleSelectionKey(e.key)) {
        e.preventDefault();
        return;
      }
      switch (e.key) {
        case "ArrowLeft":
          e.preventDefault();
          stage.previousPage({ behavior: "smooth" });
          break;
        case "ArrowRight":
          e.preventDefault();
          stage.nextPage({ behavior: "smooth" });
          break;
        case "b":
        case "B":
          toggleBookmark(currentPageRef.current);
          break;
        case "d":
        case "D":
          toggleSpread();
          break;
        case "r":
        case "R":
          stage.rotateViewBy(90);
          break;
        case "m":
        case "M":
          toggleMargin();
          break;
        case "h":
        case "H":
          toggleHandTool();
          break;
        case "a":
        case "A":
          if (!e.repeat) toggleContinuousHighlight();
          break;
        case "s":
        case "S":
          if (!e.repeat) toggleSplitView();
          break;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") readerInteraction.hold("alt", false);
      if (e.key === " ") readerInteraction.hold("space", false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", popHeldTools);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", popHeldTools);
      popHeldTools();
    };
  }, [
    interaction,
    selection,
    stage,
    toggleBookmark,
    toggleHandTool,
    toggleContinuousHighlight,
    toggleSplitView,
    toggleSpread,
    toggleMargin,
    readerInteraction,
    sync,
    handleJumpBack,
    handleJumpForward,
    handleSelectionKey,
  ]);

  /* ───────── 渲染 ───────── */

  // 捕获阶段：点在自定义浮层之外时收起钉住的笔记卡、区域工具条与挂起的截图框
  const onViewerPointerDownCapture = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest?.(`[${OVERLAY_ATTR}], [role="menu"]`)) return;
    if (pinned !== null) setPinned(null);
    if (overlay) setOverlay(null);
    if (snapshot !== null) readerInteraction.clearSnapshot();
    setActiveRecordId(null);
  };

  return (
    <ReaderContext.Provider value={readerValue}>
      <SelectionClipboard target={rootRef} />
      <div ref={rootRef} className="bg-surface flex min-h-0 min-w-0 flex-1">
        <LeftPanel
          open={leftOpen}
          tab={leftTab}
          onTabChange={setLeftTab}
          outline={outline}
          outlineSource={outlineSource}
          onBuildIndexForOutline={
            resolvedPath && index.status?.state !== "ready" && index.status?.state !== "building"
              ? () => {
                  void index.ensure();
                  toast.info(pdfText("index.preparing"));
                }
              : undefined
          }
          currentPage={currentPage}
          records={records}
          activeRecordId={activeRecordId}
          bookmarks={bookmarks}
          nativeAnnotationCount={nativeCandidates.length}
          importingNative={importingNative}
          onImportNative={() => void handleImportNative()}
          onJumpPage={page => {
            const pageIndex = Math.max(0, page - 1);
            recordJump(pageIndex, 0);
            stage.goToPage(pageIndex, { behavior: "smooth" });
          }}
          onJumpAnnotation={jumpToRecord}
          onDragAnnotation={readerValue.dragToBoard}
          onAnnotationToCard={record =>
            void convertMaterialToCard(
              { kind: "pdf-annotation", id: record.id },
              { ...captureActionScope(), preferDock: true }
            ).then(() => invalidatePdfRelated(mainDbName, pdf.id))
          }
          onExportAnnotations={filter =>
            setExportDialog({ open: true, initialTab: "notes", initialFilter: filter })
          }
          onRemoveBookmark={bookmark => void bookmarkStore.remove(bookmark)}
          related={related}
          allowRelated={allowDockCompanion}
          activeDocKey={activeDocKey}
          activeWhiteboardId={activeWhiteboardId}
          onOpenRelatedChat={allowDockCompanion ? relatedActions.openChat : undefined}
          onOpenRelatedDoc={allowDockCompanion ? relatedActions.openDocument : undefined}
          onOpenRelatedWhiteboard={allowDockCompanion ? relatedActions.openWhiteboard : undefined}
          onCreateCard={
            allowDockCompanion ? () => void relatedActions.createAndOpenCard() : undefined
          }
          onCreateArticle={
            allowDockCompanion ? () => void relatedActions.createAndOpenArticle() : undefined
          }
          onCreateProjectDoc={allowDockCompanion ? () => setProjectDocModalOpen(true) : undefined}
          onLinkExistingDoc={allowDockCompanion ? () => setDocPickerOpen(true) : undefined}
          onCreateWhiteboard={
            allowDockCompanion ? () => void relatedActions.createAndOpenWhiteboard() : undefined
          }
          onLinkExistingWhiteboard={allowDockCompanion ? () => setWbPickerOpen(true) : undefined}
        />
        <div
          onPointerDownCapture={onViewerPointerDownCapture}
          className="rounded-tau-lg inset-ring-line-2 bg-surface-hover relative m-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden inset-ring"
        >
          <div
            ref={splitContainerRef}
            className={cn(
              "relative flex min-h-0 min-w-0 flex-1",
              splitOpen && prefs.splitDirection === "horizontal" ? "flex-row" : "flex-col"
            )}
          >
            <div
              className={cn(
                "relative flex min-h-0 min-w-0 flex-col overflow-hidden py-2.5",
                !splitOpen && "flex-1",
                panning && "cursor-grab active:cursor-grabbing"
              )}
              style={
                splitOpen
                  ? { flexBasis: `${(splitRatio * 100).toFixed(2)}%`, flexGrow: 0, flexShrink: 0 }
                  : undefined
              }
            >
              <Stage
                className="min-h-0 min-w-0 flex-1"
                pageChrome={page => {
                  if (page.frame.right <= 0) return null;
                  const rgb = paperRgbByPage[page.pageIndex] ?? null;
                  const paper = rgb ? paperPalette(prefs.nightPage ? nightPaper(rgb) : rgb) : null;
                  return <MarginColumn page={page} paper={paper} />;
                }}
                overlay={
                  <>
                    <Scrollbar axis="y" className="right-1" />
                    <Scrollbar axis="x" className="bottom-1" />
                    {!continuousHighlight && !quickBubble && (
                      <SelectionMenu gap={8} placement="top">
                        <div
                          {...overlayProps}
                          className="pointer-events-auto"
                          onPointerDown={e => e.stopPropagation()}
                          onMouseDown={e => e.stopPropagation()}
                        >
                          <FloatToolbar
                            mode="selection"
                            markupStyle={prefs.lastStyle}
                            canAsk={Boolean(onAskAI)}
                            onColor={readerValue.markSelection}
                            onSelectStyle={readerValue.setNewStyle}
                            onNote={readerValue.noteSelection}
                            onToCard={readerValue.cardSelection}
                            onToFlashcard={readerValue.flashcardSelection}
                            insertToDocLabel={readerValue.insertToDocLabel}
                            onInsertToDoc={readerValue.insertSelectionToDoc}
                            onAsk={readerValue.askSelection}
                            onQuickAsk={action =>
                              readerValue.quickAskSelection(action as QuickAiTextAction)
                            }
                            onCopy={readerValue.copySelection}
                            onSendToBoard={
                              readerValue.canSendToBoard
                                ? readerValue.sendSelectionToBoard
                                : undefined
                            }
                            sendToBoardLabel={readerValue.sendToBoardLabel}
                            sendToBoardAccent={readerValue.sendToBoardAccent}
                          />
                        </div>
                      </SelectionMenu>
                    )}
                    <AnnotationMenu recordForAnnotation={sync.recordForAnnotation} />
                    {linkPreview && !linkPreview.pinned && (
                      <LinkPreviewCard
                        preview={linkPreview}
                        night={prefs.nightPage}
                        onMouseEnter={clearHoverTimers}
                        onMouseLeave={() => handleLinkHoverLeave(linkPreview.linkId)}
                        onTogglePin={() =>
                          setLinkPreview(current =>
                            current ? { ...current, pinned: !current.pinned } : null
                          )
                        }
                        onJump={() => {
                          const dest = linkPreview.destination;
                          setLinkPreview(null);
                          jumpToDestination(dest);
                        }}
                        onClose={() => setLinkPreview(null)}
                      />
                    )}
                    {extHint && <ExternalLinkPill hint={extHint} />}
                    {snapshot && (
                      <Anchored
                        anchor={{ page: snapshot.page, bounds: snapshot.rect }}
                        gap={8}
                        placement="bottom"
                      >
                        <div
                          {...overlayProps}
                          className="pointer-events-auto"
                          onPointerDown={e => e.stopPropagation()}
                          onMouseDown={e => e.stopPropagation()}
                        >
                          <FloatToolbar
                            mode="area-new"
                            canAsk={Boolean(onAskAI)}
                            onSaveArea={readerValue.saveNewArea}
                            insertToDocLabel={readerValue.insertToDocLabel}
                            onInsertToDoc={readerValue.insertNewAreaToDoc}
                            onSendToBoard={readerValue.sendNewAreaToBoard}
                            sendToBoardLabel={readerValue.sendToBoardLabel}
                            sendToBoardAccent={readerValue.sendToBoardAccent}
                            onAsk={readerValue.askNewArea}
                            onQuickAsk={action =>
                              readerValue.quickAskNewArea(action as QuickAiAreaAction)
                            }
                            onCopy={readerValue.copyNewArea}
                          />
                        </div>
                      </Anchored>
                    )}
                    {quickBubble && (
                      <QuickAiBubble
                        bubble={quickBubble}
                        canContinueInChat={Boolean(onAskAI)}
                        busy={bubbleOperation?.id === quickBubble.id}
                        savingMargin={
                          bubbleOperation?.id === quickBubble.id && bubbleOperation.kind === "save"
                        }
                        onCopy={() => void copyText(quickBubble.text, "copy.notes")}
                        onSaveAsMarginNote={() => void handleSaveBubbleAsMarginNote()}
                        onContinueInChat={() => void handleContinueBubbleInChat()}
                        onClose={closeQuickBubble}
                      />
                    )}
                  </>
                }
              >
                {page => (
                  <PageContent
                    page={page}
                    night={prefs.nightPage}
                    nativeRenderers={nativeRenderers}
                    onPaperSampled={handlePaperSampled}
                    onSearchHitClick={hit => search.goToHit(hit)}
                    onLinkHoverEnter={handleLinkHoverEnter}
                    onLinkHoverLeave={handleLinkHoverLeave}
                    onLinkActivate={handleLinkActivate}
                  />
                )}
              </Stage>

              <div className="pointer-events-none absolute top-3 right-3 z-30 flex max-h-[calc(100%-72px)] max-w-[calc(100%-24px)] flex-col items-end gap-2 overflow-y-auto">
                {find.isOpen && (
                  <FindBar
                    mode={find.mode}
                    query={find.query}
                    results={find.rows}
                    current={find.current}
                    loading={find.loading}
                    notice={find.notice}
                    onModeChange={find.setMode}
                    onQueryChange={find.setQuery}
                    onSubmit={find.submitSemantic}
                    onPick={find.pick}
                    onPrev={find.prev}
                    onNext={find.next}
                    onClose={find.close}
                  />
                )}
                {linkPreview?.pinned && (
                  <LinkPreviewCard
                    preview={linkPreview}
                    night={prefs.nightPage}
                    onMouseEnter={clearHoverTimers}
                    onMouseLeave={() => undefined}
                    onTogglePin={() =>
                      setLinkPreview(current =>
                        current ? { ...current, pinned: !current.pinned } : null
                      )
                    }
                    onJump={() => {
                      const dest = linkPreview.destination;
                      jumpToDestination(dest);
                    }}
                    onClose={() => setLinkPreview(null)}
                  />
                )}
              </div>
            </div>
            {splitOpen && (
              <>
                <div
                  {...overlayProps}
                  role="separator"
                  tabIndex={0}
                  aria-orientation={prefs.splitDirection === "vertical" ? "horizontal" : "vertical"}
                  aria-label={pdfText("split.resize")}
                  onPointerDown={handleSplitterPointerDown}
                  onPointerMove={handleSplitterPointerMove}
                  onPointerUp={handleSplitterPointerEnd}
                  onPointerCancel={handleSplitterPointerEnd}
                  onLostPointerCapture={handleSplitterPointerEnd}
                  onKeyDown={e => {
                    const step = 0.05;
                    if (
                      (prefs.splitDirection === "vertical" && e.key === "ArrowUp") ||
                      (prefs.splitDirection === "horizontal" && e.key === "ArrowLeft")
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      setSplitRatio(r => Math.max(0.25, r - step));
                    } else if (
                      (prefs.splitDirection === "vertical" && e.key === "ArrowDown") ||
                      (prefs.splitDirection === "horizontal" && e.key === "ArrowRight")
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      setSplitRatio(r => Math.min(0.75, r + step));
                    }
                  }}
                  className={cn(
                    "bg-line-1 hover:bg-accent/35 flex shrink-0 items-center justify-center transition-colors duration-150 select-none focus:outline-none focus-visible:bg-accent/45",
                    splitDragging && "bg-accent/45",
                    prefs.splitDirection === "vertical"
                      ? "border-line-2 h-1.5 cursor-row-resize border-y"
                      : "border-line-2 w-1.5 cursor-col-resize border-x"
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "bg-ink-3/45 rounded-full",
                      prefs.splitDirection === "vertical" ? "h-0.5 w-8" : "h-8 w-0.5"
                    )}
                  />
                </div>
                <SplitViewPane
                  initialPageIndex={stageState.currentPageIndex}
                  primaryPage={currentPage}
                  totalPages={totalPages}
                  night={prefs.nightPage}
                  records={records}
                  direction={prefs.splitDirection}
                  onToggleDirection={() => {
                    handleSplitterPointerEnd();
                    prefs.toggleSplitDirection();
                  }}
                  onClose={closeSplitView}
                />
              </>
            )}
          </div>
          {layoutReady && (
            <Hud
              page={currentPage}
              total={totalPages}
              zoomLabel={zoomLabel}
              onPrev={() => stage.previousPage({ behavior: "smooth" })}
              onNext={() => stage.nextPage({ behavior: "smooth" })}
              onJumpPage={page => {
                const pageIndex = Math.max(0, page - 1);
                recordJump(pageIndex, 0);
                stage.goToPage(pageIndex, { behavior: "smooth" });
              }}
              onZoomIn={() => stage.zoomIn()}
              onZoomOut={() => stage.zoomOut()}
              onCycleZoom={cycleZoom}
              onFind={find.open}
              handTool={handTool}
              onToggleHand={toggleHandTool}
              areaTool={areaTool}
              onToggleAreaTool={toggleAreaTool}
              continuousHighlight={continuousHighlight}
              continuousColor={prefs.lastColor}
              continuousStyle={prefs.lastStyle}
              onToggleContinuous={toggleContinuousHighlight}
              onSelectContinuousColor={prefs.setLastColor}
              onSelectContinuousStyle={readerValue.setNewStyle}
              splitOpen={splitOpen}
              onToggleSplit={toggleSplitView}
              spread={spreadMode !== "none"}
              onToggleSpread={toggleSpread}
              onRotate={() => stage.rotateViewBy(90)}
              night={prefs.nightPage}
              onToggleNight={prefs.toggleNightPage}
              margin={marginOpen}
              marginAvailable={marginAvailable}
              marginUnavailableLabel={pdfText(
                splitOpen && prefs.splitDirection === "horizontal"
                  ? "note.marginUnavailableSplit"
                  : "note.marginUnavailable"
              )}
              onToggleMargin={toggleMargin}
              onFullscreen={toggleFullscreen}
              onExport={() => setExportDialog({ open: true, initialTab: "pdf" })}
              nativeAnnotationCount={nativeCandidates.length}
              onImportNative={() => void handleImportNative()}
              onReveal={
                pdf.isLocal && resolvedPath ? () => void showInFolder(resolvedPath) : undefined
              }
              onRebuildIndex={
                resolvedPath
                  ? () => {
                      index.rebuild();
                      toast.info(pdfText("index.rebuilding"));
                    }
                  : undefined
              }
              onToggleLeft={leftToggleInHud ? toggleLeft : undefined}
              leftOpen={leftOpen}
              related={allowDockCompanion ? related : undefined}
              activeDocKey={activeDocKey}
              activeWhiteboardId={activeWhiteboardId}
              onOpenRelatedDoc={allowDockCompanion ? relatedActions.openDocument : undefined}
              onOpenRelatedWhiteboard={
                allowDockCompanion ? relatedActions.openWhiteboard : undefined
              }
              onCreateCard={
                allowDockCompanion ? () => void relatedActions.createAndOpenCard() : undefined
              }
              onCreateArticle={
                allowDockCompanion ? () => void relatedActions.createAndOpenArticle() : undefined
              }
              onCreateProjectDoc={
                allowDockCompanion ? () => setProjectDocModalOpen(true) : undefined
              }
              onLinkExistingDoc={allowDockCompanion ? () => setDocPickerOpen(true) : undefined}
              onCreateWhiteboard={
                allowDockCompanion ? () => void relatedActions.createAndOpenWhiteboard() : undefined
              }
              onLinkExistingWhiteboard={
                allowDockCompanion ? () => setWbPickerOpen(true) : undefined
              }
              onOpenChat={onOpenChat}
              hasJumpHistory={jumpHistory.entries.length > 1}
              jumpBack={(() => {
                const prev = previousJump(jumpHistory);
                return prev
                  ? { page: prev.pageNumber, section: prev.section, onBack: handleJumpBack }
                  : null;
              })()}
              jumpForward={(() => {
                const next = nextJump(jumpHistory);
                return next
                  ? { page: next.pageNumber, section: next.section, onForward: handleJumpForward }
                  : null;
              })()}
            />
          )}
        </div>
      </div>
      <PdfExportDialog
        databaseName={mainDbName}
        open={exportDialog.open}
        onOpenChange={open => setExportDialog(prev => ({ ...prev, open }))}
        initialTab={exportDialog.initialTab}
        initialFilter={exportDialog.initialFilter}
        fileName={pdf.fileName}
        fileBytes={fileBytes}
        getPassword={getPassword}
        records={records}
        outline={outline}
      />
      {allowDockCompanion && (
        <>
          <InsertNoteToTreeModal
            mode="project"
            open={projectDocModalOpen}
            noteTitle={`${pdfTitle} 笔记`}
            noteContent={[
              { type: "paragraph", children: [{ type: "formatted", text: "" }] } as never,
            ]}
            source={{ kind: "pdf", id: pdf.id }}
            onCancel={() => setProjectDocModalOpen(false)}
            onSuccess={item => {
              setProjectDocModalOpen(false);
              void relatedActions.onProjectDocCreated(item);
            }}
          />
          <EntityPicker
            open={docPickerOpen}
            onClose={() => setDocPickerOpen(false)}
            title={pdfText("links.linkExistingDoc")}
            subtitle={pdfTitle}
            kinds={["card", "article", "project_item"]}
            isLinked={c =>
              linkedDocKeys.has(`${c.kind === "project_item" ? "project-item" : c.kind}:${c.id}`)
            }
            onConfirm={async picked => {
              await relatedActions.linkExistingDocs(picked);
              setDocPickerOpen(false);
            }}
          />
          <EntityPicker
            open={wbPickerOpen}
            onClose={() => setWbPickerOpen(false)}
            title={pdfText("links.linkExistingWhiteboard")}
            subtitle={pdfTitle}
            kinds={["white_board"]}
            isLinked={c => c.kind === "white_board" && linkedWbIds.has(c.id)}
            onConfirm={async picked => {
              await relatedActions.linkExistingWhiteboards(picked);
              setWbPickerOpen(false);
            }}
          />
        </>
      )}
    </ReaderContext.Provider>
  );
}

/**
 * 一页内容（位于 Stage.children 页面坐标系内）：
 * 位图（含分块）+ 选区 + 查找高亮 + 标注 + 自定义叠加层 + 截图框。
 * 标注与叠加层等页面首张位图就绪后再淡入，同时采样纸色同步给页边。
 */
function PageContent({
  page,
  night,
  onPaperSampled,
  nativeRenderers,
  onSearchHitClick,
  onLinkHoverEnter,
  onLinkHoverLeave,
  onLinkActivate,
}: {
  page: PageContextValue;
  night: boolean;
  nativeRenderers: AnnotationRenderer[];
  onPaperSampled: (pageIndex: number, rgb: Rgb | null) => void;
  onSearchHitClick: (
    hit: Parameters<NonNullable<React.ComponentProps<typeof SearchLayer>["onHitClick"]>>[0]
  ) => void;
  onLinkHoverEnter: (pageRef: PageRef, link: Link) => void;
  onLinkHoverLeave: (linkId: string) => void;
  onLinkActivate: (pageRef: PageRef, link: Link, modifiers: { external: boolean }) => void;
}) {
  const picture = usePictureState();
  const painted = picture.status === "ready";
  const rasterWrapRef = useRef<HTMLDivElement>(null);
  const sampledRef = useRef(false);

  useEffect(() => {
    if (!painted || sampledRef.current) return;
    const img = rasterWrapRef.current?.querySelector("img");
    if (!img) return;
    const rgb = samplePaperColor(img);
    if (rgb) {
      sampledRef.current = true;
      onPaperSampled(page.pageIndex, rgb);
    }
  }, [painted, page.pageIndex, onPaperSampled]);

  return (
    <div
      className="group/page relative h-full w-full"
      data-page-number={page.pageIndex + 1}
      draggable={false}
      onDragStart={e => e.preventDefault()}
    >
      {/* 夜间页面只反色页面位图，标注与浮层保持原色 */}
      <div
        ref={rasterWrapRef}
        className={cn(
          "absolute inset-0 overflow-hidden",
          night && "[filter:invert(0.88)_hue-rotate(180deg)]"
        )}
      >
        <RenderLayer />
      </div>
      <SelectionLayer />
      <SearchLayer onHitClick={onSearchHitClick} />
      <div
        className={cn(
          "ease-tau-out transition-opacity duration-150",
          painted ? "opacity-100" : "pointer-events-none opacity-0"
        )}
      >
        <AnnotationLayer renderers={nativeRenderers} />
        <PdfLinkLayer
          onLinkHoverEnter={onLinkHoverEnter}
          onLinkHoverLeave={onLinkHoverLeave}
          onLinkActivate={onLinkActivate}
        />
        <PageLayer
          pageIndex={page.pageIndex}
          scale={page.transform.viewScale}
          width={page.transform.contentWidth}
        />
      </div>
      <SnapshotLayer />
    </div>
  );
}

/* ───────── 查找（关键词 = v3 searchPlugin 全文检索；按意思找 = AI 索引） ───────── */

function useFind({
  pdf,
  mainDbName,
  index,
  onNavigate,
}: {
  pdf: Pdf;
  mainDbName: string;
  index: ReturnType<typeof usePdfIndex>;
  onNavigate: (target: PdfCitationTarget) => void;
}) {
  const search = useSearch();
  const searchState = useSearchState();
  const hits = useSearchHits();

  const [isOpen, setOpen] = useState(false);
  const [mode, setMode] = useState<FindMode>("keyword");
  const [query, setQuery] = useState("");
  const [semantic, setSemantic] = useState<PdfSearchResult[]>([]);
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [notice, setNotice] = useState<{
    key: "find.keywordEmpty" | "find.indexUnavailable" | "find.semanticEmpty" | "find.failed";
    error?: string;
  } | null>(null);

  // 关键词：输入停 250ms 检索整本，跳到第一个命中
  useEffect(() => {
    if (!isOpen || mode !== "keyword") {
      search.clear();
      return;
    }
    const keyword = query.trim();
    if (!keyword) {
      search.clear();
      setNotice(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setNotice(null);
      void search
        .search({ text: keyword })
        .then(() => {
          if (cancelled) return;
          const count = search.getHitCount();
          setNotice(count > 0 ? null : { key: "find.keywordEmpty" });
          if (count > 0) search.goToHit(0);
        })
        .catch(() => {
          if (!cancelled) setNotice({ key: "find.failed" });
        });
    }, KEYWORD_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      search.cancel();
    };
  }, [isOpen, mode, query, search]);

  const submitSemantic = useMemoizedFn(async () => {
    const text = query.trim();
    if (!text) return;
    setSemanticLoading(true);
    setNotice(null);
    try {
      const status = index.status?.state === "ready" ? index.status : await index.ensure();
      if (status.state === "failed") {
        setNotice({ key: "find.indexUnavailable", error: status.error });
        setSemantic([]);
        return;
      }
      const results = await searchPdfContent({ pdfId: pdf.id, mainDbName, query: text, limit: 10 });
      setSemantic(results);
      if (results.length === 0) setNotice({ key: "find.semanticEmpty" });
    } catch (error) {
      console.error("[pdf-reader] 按意思找失败", error);
      setNotice({ key: "find.failed" });
    } finally {
      setSemanticLoading(false);
    }
  });

  const rows = useMemo<FindResultRow[]>(
    () =>
      mode === "keyword"
        ? hits.map(hit => ({
            page: hit.pageIndex + 1,
            before: hit.snippet?.before ?? "",
            match: hit.snippet?.match ?? "",
            after: hit.snippet?.after ?? "",
          }))
        : semantic.map(result => ({
            page: result.pageNumber,
            before: "",
            match: "",
            after: result.snippet || result.content,
            score: result.score,
          })),
    [mode, hits, semantic]
  );

  const loading = mode === "keyword" ? searchState.status === "searching" : semanticLoading;
  const current = mode === "keyword" ? Math.max(0, searchState.activeHitIndex) : 0;

  return {
    isOpen,
    mode,
    query,
    rows,
    current,
    loading,
    notice: notice
      ? pdfText(notice.key, { error: notice.error || pdfText("index.buildFailed") })
      : null,
    open: useCallback(() => setOpen(true), []),
    close: useCallback(() => {
      setOpen(false);
      search.clear();
      setSemantic([]);
      setNotice(null);
    }, [search]),
    setQuery,
    setMode: (next: FindMode) => {
      setMode(next);
      setNotice(null);
      if (next !== "keyword") search.clear();
    },
    submitSemantic: () => void submitSemantic(),
    pick: (i: number) => {
      if (mode === "keyword") {
        search.goToHit(i);
      } else {
        const result = semantic[i];
        if (result) {
          onNavigate({
            pageNumber: result.pageNumber,
            previewText: result.snippet || result.content,
          });
        }
      }
    },
    prev: () => {
      if (hits.length > 0) search.previousHit();
    },
    next: () => {
      if (hits.length > 0) search.nextHit();
    },
  };
}
