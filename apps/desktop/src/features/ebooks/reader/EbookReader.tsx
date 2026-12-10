/**
 * EPUB 核心阅读器：
 * - 挂载 @tau/epub-engine 的 foliate-view，注入暖纸/护眼绿/纯白/深夜排版 CSS 与流式/翻页/双栏布局
 * - 负责标注渲染（含 quoteContext 兜底）、划词/连续划线、脚注预读、插图灯箱、全书查找、跳转栈、页边批注
 * - 复用 Tau 统一概念：关联文档（ContentDock）、关联白板（WhiteboardDock）、AI 对话（ChatDock）、问 AI 轻量气泡
 */

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  applyRendererLayout,
  buildEbookContentCss,
  createFoliateViewElement,
  createTxtBookFromSplit,
  decodeTxtBytes,
  normalizeTxtParseOptions,
  drawFlashOutline,
  extractQuoteContext,
  findQuoteRangeInDocument,
  getOverlayerDrawer,
  isLikelyFootnoteAnchor,
  isMobiDrmError,
  isMobiDrmProtected,
  isSafeEbookExternalUrl,
  resolveEbookPalette,
  resolveFootnotePreview,
  type EbookDrawAnnotationDetail,
  type EbookLoadDetail,
  type EbookLinkDetail,
  type EbookMarkupStyle,
  type EbookPaletteColors,
  type EbookQuoteContext,
  type EbookRelocateDetail,
  type EbookShowAnnotationDetail,
  type EbookTocItem,
  type FoliateViewElement,
} from "@tau/epub-engine";
import { FileX, StickyNote } from "lucide-react";
import { Loading, cn, toast } from "@tau/ui";
import { createScopedCard } from "@/commands/card";
import { recordLineage } from "@/commands/lineage";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { initializeEbookLocation } from "./readerLocation";
import { splitTxtInWorker } from "../txtSplitPreview";
import { prepareTxtResplit } from "./resplitTxt";
import { getDatabaseConnection, bindDatabaseCommands } from "@/services/command-context";
import {
  captureMaterialActionScope,
  isMaterialActionActive,
} from "@/services/material-action-scope";
import { syncEbookAnnotationOverlays } from "./annotationOverlay";
import { createEbookImageAction } from "./ebookImage";
import { getEbookAnnotations, getEbookBookmarks, openExternal, showInFolder } from "@/commands";
import { EntityPicker } from "@/components/EntityPicker";
import InsertNoteToTreeModal from "@/components/InsertNoteToTreeModal";
import { openContentInDock } from "@/features/content-dock/openInDock";
import { useCurrentDockTarget } from "@/services/active-dock-target";
import type { EbookQuote, PdfFollowUpContext } from "@/services/active-page-chat-context";
import { defaultCardEventBus } from "@/utils/event-bus/card-event-bus";
import { getContentLength } from "@/utils/helper";
import { importFromMarkdown } from "@/utils/markdown";
import { copyFileToLocal } from "@/utils/resouce";
import { captureLibraryFiles } from "@/services/library-files";
import { materialQuoteMarkdown } from "@/entity/material-markdown";
import type { EbookCitationTarget } from "@/utils/ebookCitation";
import useTheme from "@/hooks/useTheme";
import useSettingStore from "@/stores/useSettingStore";
import { useFindOwner } from "@/components/GlobalFindBar/findOwner";
import { useOverlayDismiss } from "@/page/PageProvider";
import { usePageKeydown } from "@/page/usePageKeydown";
import { PageViewportContext } from "@/page/viewport";
import { COLOR_SPECS, PICKABLE_COLORS } from "@/features/pdfs/reader/annotationModel";
import type { QuickAiAction, QuickAiTextAction } from "@/features/pdfs/reader/pdfQuickAi";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";
import { EHighlightColor, type Ebook, type EbookAnnotation, type Note } from "@/types";
import { ebookDisplayTitle, ebookText, useEbookI18n } from "../i18n";
import { ebookNotePlainText } from "../model";
import { useEbookActions, useEbookAnnotations, useEbookBookmarks, useEbookIndex } from "../queries";
import { TxtSplitDialog } from "../components/TxtSplitDialog";
import { useEbookReaderPrefs } from "./readerPrefs";
import type { EbookFileSource } from "./useEbookFile";
import { useEbookRelatedActions, useEbookRelatedItems } from "./ebookRelated";
import {
  appendAiAnswerToNotes,
  streamEbookQuickAi,
  type EbookQuickAiBubbleState,
} from "./ebookQuickAi";
import { EbookLeftPanel } from "./components/EbookLeftPanel";
import { EbookHud } from "./components/EbookHud";
import { EbookFloatToolbar } from "./components/EbookFloatToolbar";
import { EbookNoteCard } from "./components/EbookNoteCard";
import { EbookQuickAiBubble } from "./components/EbookQuickAiBubble";
import { EbookMarginColumn } from "./components/EbookMarginColumn";
import { EbookFindBar, type EbookFindMatch } from "./components/EbookFindBar";
import { EbookFootnoteCard, type EbookFootnoteState } from "./components/EbookFootnoteCard";
import { EbookLightbox, type EbookLightboxImage } from "./components/EbookLightbox";
import { EbookExportDialog } from "./components/EbookExportDialog";

const RESPLIT_COMMANDS = { getEbookAnnotations, getEbookBookmarks };

export interface EbookLocationSnapshot {
  cfi: string;
  chapterTitle: string;
  spineIndex: number;
  progress: number;
  chapterCount: number;
  atEnd: boolean;
  linearChapterCount: number;
  href: string | null;
}

interface EbookReaderProps {
  book: Ebook;
  file: EbookFileSource;
  index: ReturnType<typeof useEbookIndex>;
  initialCfi?: string | null;
  jumpTarget: EbookCitationTarget | null;
  jumpAnnotationRequest: { id: number; nonce: number } | null;
  onProgressChange: (loc: EbookLocationSnapshot) => void;
  onAskAI: (quote: EbookQuote, followUp?: PdfFollowUpContext) => void;
  onOpenChat?: () => void;
  resplitNonce?: number;
}

interface ActiveToolbarState {
  x: number;
  y: number;
  cfi: string;
  spineIndex: number;
  chapterTitle: string;
  progress: number;
  quoteText: string;
  quoteContext: EbookQuoteContext;
  annotation?: EbookAnnotation;
}

interface JumpHistoryItem {
  cfi: string;
  label: string;
}

function readHostPaperPalette(isDark: boolean): EbookPaletteColors {
  if (typeof window === "undefined") {
    return isDark
      ? {
          background: "#1c1917",
          foreground: "#e5dfd5",
          muted: "#9a9186",
          accent: "#d97757",
          selection: "rgba(217, 119, 87, 0.28)",
          line: "#332e29",
          isDark: true,
        }
      : {
          background: "#f8f5ef",
          foreground: "#2b2723",
          muted: "#766e64",
          accent: "#b55233",
          selection: "rgba(181, 82, 51, 0.22)",
          line: "#e5dfd5",
          isDark: false,
        };
  }
  const style = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    background: pick("--tau-surface", isDark ? "#1c1917" : "#f8f5ef"),
    foreground: pick("--tau-ink-1", isDark ? "#e5dfd5" : "#2b2723"),
    muted: pick("--tau-ink-3", isDark ? "#9a9186" : "#766e64"),
    accent: pick("--tau-accent", isDark ? "#d97757" : "#b55233"),
    selection: isDark ? "rgba(217, 119, 87, 0.28)" : "rgba(181, 82, 51, 0.22)",
    line: pick("--tau-line-1", isDark ? "#332e29" : "#e5dfd5"),
    isDark,
  };
}

function clampAnchor(
  stage: HTMLElement | null,
  rawX: number,
  rawY: number,
  width = 360,
  height = 240
) {
  if (!stage) return { x: Math.max(16, rawX), y: Math.max(16, rawY) };
  const rect = stage.getBoundingClientRect();
  return {
    x: Math.max(16, Math.min(rawX, Math.max(16, rect.width - width - 16))),
    y: Math.max(16, Math.min(rawY, Math.max(16, rect.height - height - 16))),
  };
}

function rangeAnchorInStage(stage: HTMLElement | null, doc: Document, range: Range) {
  const rangeRect = range.getBoundingClientRect();
  const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
  const frameRect = frameEl?.getBoundingClientRect();
  const stageRect = stage?.getBoundingClientRect();
  const absX = (frameRect?.left ?? 0) + rangeRect.left + rangeRect.width / 2;
  const absY = (frameRect?.top ?? 0) + rangeRect.top;
  return {
    x: absX - (stageRect?.left ?? 0),
    y: absY - (stageRect?.top ?? 0),
    bottomY: (frameRect?.top ?? 0) + rangeRect.bottom - (stageRect?.top ?? 0),
  };
}

export function EbookReader({
  book,
  file,
  index,
  initialCfi,
  jumpTarget,
  jumpAnnotationRequest,
  onProgressChange,
  onAskAI,
  onOpenChat,
  resplitNonce = 0,
}: EbookReaderProps) {
  usePdfI18n();
  useEbookI18n();
  const { isDark } = useTheme();
  const viewport = useContext(PageViewportContext);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const databaseName = useSettingStore(s => s.setting.database.active);
  const { commands: resplitCommands, connectionId } = useDatabaseCommands(
    RESPLIT_COMMANDS,
    databaseName
  );
  const bookTitle = ebookDisplayTitle(book);

  const leftOpen = useEbookReaderPrefs(s => s.leftOpen);
  const leftTab = useEbookReaderPrefs(s => s.leftTab);
  const setLeftTab = useEbookReaderPrefs(s => s.setLeftTab);
  const marginOpen = useEbookReaderPrefs(s => s.marginOpen);
  const toggleMargin = useEbookReaderPrefs(s => s.toggleMargin);
  const setMarginOpen = useEbookReaderPrefs(s => s.setMarginOpen);
  const continuousHighlight = useEbookReaderPrefs(s => s.continuousHighlight);
  const toggleContinuous = useEbookReaderPrefs(s => s.toggleContinuousHighlight);
  const lastColor = useEbookReaderPrefs(s => s.lastColor);
  const setLastColor = useEbookReaderPrefs(s => s.setLastColor);
  const lastStyle = useEbookReaderPrefs(s => s.lastStyle);
  const setLastStyle = useEbookReaderPrefs(s => s.setLastStyle);
  const typography = useEbookReaderPrefs(s => s.typography);
  const patchTypography = useEbookReaderPrefs(s => s.patchTypography);
  const resetTypography = useEbookReaderPrefs(s => s.resetTypography);

  const {
    annotations,
    add: addAnnotation,
    update: updateAnnotation,
    remove: removeAnnotation,
  } = useEbookAnnotations(book.id);
  const { bookmarks, add: addBookmark, remove: removeBookmark } = useEbookBookmarks(book.id);
  const { related } = useEbookRelatedItems(book.id);
  const relatedActions = useEbookRelatedActions(book.id, bookTitle);
  const dockTarget = useCurrentDockTarget();

  const stageRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateViewElement | null>(null);
  const openedBookRef = useRef<number | null>(null);
  const readerLifetimeRef = useRef<AbortController | null>(null);
  const boundDocsRef = useRef(new WeakSet<Document>());
  const flashTimerRef = useRef<number | null>(null);
  const hoverFootnoteTimerRef = useRef<number | null>(null);
  const [marginPins, setMarginPins] = useState<Array<{ ann: EbookAnnotation; top: number }>>([]);
  const [hoveredPinId, setHoveredPinId] = useState<number | null>(null);
  const [viewReady, setViewReady] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [toc, setToc] = useState<EbookTocItem[]>([]);
  const [location, setLocation] = useState<EbookLocationSnapshot>({
    cfi: book.lastCfi ?? "",
    chapterTitle: book.lastChapterTitle ?? "",
    spineIndex: 0,
    progress: book.progress ?? 0,
    chapterCount: book.chapterCount ?? 0,
    atEnd: false,
    linearChapterCount: 0,
    href: null,
  });
  const locationRef = useRef(location);
  locationRef.current = location;

  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const typographyRef = useRef(typography);
  typographyRef.current = typography;
  const continuousRef = useRef({ continuousHighlight, lastColor, lastStyle });
  continuousRef.current = { continuousHighlight, lastColor, lastStyle };

  const [toolbar, setToolbar] = useState<ActiveToolbarState | null>(null);
  const [editingNote, setEditingNote] = useState<{
    annotation: EbookAnnotation;
    anchor: { x: number; y: number };
  } | null>(null);
  const [quickAi, setQuickAi] = useState<EbookQuickAiBubbleState | null>(null);
  const [savingAiMargin, setSavingAiMargin] = useState(false);
  const quickAiAbortRef = useRef<AbortController | null>(null);
  const [footnote, setFootnote] = useState<EbookFootnoteState | null>(null);
  const [lightbox, setLightbox] = useState<EbookLightboxImage | null>(null);
  const ebookActions = useEbookActions();
  const [exportOpen, setExportOpen] = useState(false);
  const [resplitOpen, setResplitOpen] = useState(false);
  const resplitAbortRef = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      resplitAbortRef.current?.abort();
    },
    [book.id, book.updateTime, connectionId]
  );
  const resplitSources = useMemo(
    () =>
      file.bytes
        ? [
            {
              id: String(book.id),
              fileName: book.fileName,
              bytes: file.bytes,
              initialOptions: book.parseOptions?.txt ?? null,
            },
          ]
        : [],
    [book.id, book.fileName, book.parseOptions, file.bytes]
  );
  const prevResplitNonce = useRef(resplitNonce);
  useEffect(() => {
    if (resplitNonce !== prevResplitNonce.current) {
      prevResplitNonce.current = resplitNonce;
      if (book.format === "txt" && file.bytes) {
        setResplitOpen(true);
      }
    }
  }, [resplitNonce, book.format, file.bytes]);
  const [findOpen, setFindOpen] = useState(false);
  const [findSearching, setFindSearching] = useState(false);
  const [findMatches, setFindMatches] = useState<EbookFindMatch[]>([]);
  const [findActive, setFindActive] = useState(0);
  const findSeqRef = useRef(0);

  const [jumpBackStack, setJumpBackStack] = useState<JumpHistoryItem[]>([]);
  const [jumpForwardStack, setJumpForwardStack] = useState<JumpHistoryItem[]>([]);

  const [projectDocModalOpen, setProjectDocModalOpen] = useState(false);
  const [docPickerOpen, setDocPickerOpen] = useState(false);
  const [wbPickerOpen, setWbPickerOpen] = useState(false);

  const linkedDocKeys = useMemo(
    () => new Set(related.documents.map(doc => `${doc.kind}:${doc.id}`)),
    [related.documents]
  );
  const linkedWbIds = useMemo(
    () => new Set(related.whiteboards.map(wb => wb.id)),
    [related.whiteboards]
  );

  const activeDocKey =
    dockTarget?.kind === "content" ? `${dockTarget.entityKind}:${dockTarget.entityId}` : null;
  const activeWhiteboardId = dockTarget?.kind === "whiteboard" ? dockTarget.whiteboardId : null;

  const currentBookmark = useMemo(
    () =>
      bookmarks.find(
        bm =>
          (location.cfi && bm.cfi === location.cfi) ||
          (bm.spineIndex === location.spineIndex &&
            Math.abs(bm.progress - location.progress) < 0.005)
      ) ?? null,
    [bookmarks, location]
  );

  const clearPopups = useCallback(() => {
    setToolbar(null);
    setFootnote(prev => (prev?.pinned ? prev : null));
  }, []);

  /** 瞬时高亮闪烁目标 CFI，方便跳转后视线聚焦 */
  const flashCfi = useCallback((cfi: string) => {
    const view = viewRef.current;
    if (!view || !cfi) return;
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    const flashKey = `__tau_flash__:${cfi}`;
    const drawOnce = () => {
      const contents = view.renderer?.getContents() ?? [];
      const resolved = view.resolveCFI(cfi);
      if (!resolved) return false;
      const hit = contents.find(c => c.index === resolved.index && c.overlayer);
      if (!hit?.overlayer) return false;
      const anchor = resolved.anchor(hit.doc);
      let range: Range | null = null;
      if (anchor instanceof Range) {
        range = anchor;
      } else if (anchor instanceof Element) {
        range = hit.doc.createRange();
        range.selectNodeContents(anchor);
      }
      if (!range) return false;
      hit.overlayer.remove(flashKey);
      hit.overlayer.add(flashKey, range, drawFlashOutline);
      flashTimerRef.current = window.setTimeout(() => {
        hit.overlayer?.remove(flashKey);
        flashTimerRef.current = null;
      }, 1150);
      return true;
    };
    if (!drawOnce()) {
      window.setTimeout(() => {
        drawOnce();
      }, 180);
    }
  }, []);

  /** 计算当前可见章节内带批注标注的右缘图钉 Y 坐标（常态不占阅读宽度） */
  const refreshMarginPins = useCallback(() => {
    const view = viewRef.current;
    const stage = stageRef.current;
    if (!view?.renderer || !stage) {
      setMarginPins([]);
      return;
    }
    const stageRect = stage.getBoundingClientRect();
    const contents = view.renderer.getContents() ?? [];
    const pins: Array<{ ann: EbookAnnotation; top: number }> = [];
    for (const item of contents) {
      const frameEl = item.doc.defaultView?.frameElement as HTMLElement | null;
      const frameRect = frameEl?.getBoundingClientRect();
      if (!frameRect) continue;
      const chapterAnns = annotationsRef.current.filter(
        a => a.spineIndex === item.index && ebookNotePlainText(a.notes).length > 0
      );
      for (const ann of chapterAnns) {
        let range: Range | null = null;
        try {
          const resolved = view.resolveCFI(ann.cfi);
          const anchor = resolved?.anchor(item.doc);
          if (
            anchor instanceof Range &&
            anchor.toString().replace(/\s+/g, " ").trim() ===
              ann.quoteText.replace(/\s+/g, " ").trim()
          )
            range = anchor;
        } catch {
          range = null;
        }
        if (!range && ann.quoteText) {
          range = findQuoteRangeInDocument(item.doc, ann.quoteText, ann.quoteContext);
        }
        if (!range) continue;
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        const top = frameRect.top + rect.top - stageRect.top;
        if (top >= 12 && top <= stageRect.height - 72) {
          pins.push({ ann, top });
        }
      }
    }
    pins.sort((a, b) => a.top - b.top);
    // 相邻图钉防重叠：至少间隔 26px
    for (let i = 1; i < pins.length; i++) {
      if (pins[i].top - pins[i - 1].top < 26) {
        pins[i].top = pins[i - 1].top + 26;
      }
    }
    setMarginPins(pins);
  }, []);

  useOverlayDismiss(() => setToolbar(null), Boolean(toolbar));
  useFindOwner(() => setFindOpen(true));

  const pushJumpOrigin = useCallback(() => {
    const loc = locationRef.current;
    if (!loc.cfi) return;
    const label = loc.chapterTitle || `${Math.round(loc.progress * 100)}%`;
    setJumpBackStack(prev => [...prev.slice(-19), { cfi: loc.cfi, label }]);
    setJumpForwardStack([]);
  }, []);

  const navigateWithHistory = useCallback(
    (
      target: string | number | { fraction: number } | { index: number },
      options?: { flash?: boolean }
    ) => {
      const view = viewRef.current;
      if (!view) return;
      if (typeof target === "string" && !target.trim()) {
        toast.warning(ebookText("reader.anchorUnavailable"));
        return;
      }
      pushJumpOrigin();
      clearPopups();
      void view.goTo(target).then(() => {
        if (options?.flash && typeof target === "string" && target.startsWith("epubcfi(")) {
          flashCfi(target);
        }
      });
    },
    [pushJumpOrigin, clearPopups, flashCfi]
  );

  const handleJumpBack = useCallback(() => {
    const view = viewRef.current;
    if (!view || jumpBackStack.length === 0) return;
    const target = jumpBackStack[jumpBackStack.length - 1];
    const current = locationRef.current;
    setJumpBackStack(prev => prev.slice(0, -1));
    if (current.cfi) {
      setJumpForwardStack(prev => [
        ...prev.slice(-19),
        {
          cfi: current.cfi,
          label: current.chapterTitle || `${Math.round(current.progress * 100)}%`,
        },
      ]);
    }
    void view.goTo(target.cfi);
  }, [jumpBackStack]);

  const handleJumpForward = useCallback(() => {
    const view = viewRef.current;
    if (!view || jumpForwardStack.length === 0) return;
    const target = jumpForwardStack[jumpForwardStack.length - 1];
    const current = locationRef.current;
    setJumpForwardStack(prev => prev.slice(0, -1));
    if (current.cfi) {
      setJumpBackStack(prev => [
        ...prev.slice(-19),
        {
          cfi: current.cfi,
          label: current.chapterTitle || `${Math.round(current.progress * 100)}%`,
        },
      ]);
    }
    void view.goTo(target.cfi);
  }, [jumpForwardStack]);

  const applyThemeAndLayout = useCallback(() => {
    const view = viewRef.current;
    if (!view?.renderer) return;
    const hostPalette = readHostPaperPalette(isDark);
    const palette = resolveEbookPalette(typography.pageTheme, hostPalette);
    const css = buildEbookContentCss(typography, palette);
    applyRendererLayout(view.renderer, typography, css);
  }, [typography, isDark]);

  const syncAnnotationsToView = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    syncEbookAnnotationOverlays(view, annotationsRef.current);
    refreshMarginPins();
  }, [refreshMarginPins]);

  const createAnnotationNow = useCallback(
    async (
      source: Pick<
        ActiveToolbarState,
        "cfi" | "spineIndex" | "chapterTitle" | "progress" | "quoteText" | "quoteContext"
      >,
      color: EHighlightColor,
      style: EbookMarkupStyle
    ) => {
      const created = await addAnnotation({
        bookId: book.id,
        cfi: source.cfi,
        spineIndex: source.spineIndex,
        chapterTitle: source.chapterTitle,
        progress: source.progress,
        quoteText: source.quoteText,
        quoteContext: source.quoteContext,
        color,
        style,
        notes: [],
      });
      return created;
    },
    [addAnnotation, book.id]
  );

  // 挂载并打开 foliate-view
  useEffect(() => {
    const host = hostRef.current;
    const bytes = file.bytes;
    if (!host || !bytes) return;
    let cancelled = false;
    const listeners = new AbortController();
    readerLifetimeRef.current = listeners;
    const timeouts = new Set<number>();
    const onDoc = <K extends keyof DocumentEventMap>(
      doc: Document,
      type: K,
      listener: (event: DocumentEventMap[K]) => void
    ) => doc.addEventListener(type, listener, { signal: listeners.signal });
    const later = (callback: () => void, delay: number) => {
      const timer = window.setTimeout(() => {
        timeouts.delete(timer);
        if (!cancelled) callback();
      }, delay);
      timeouts.add(timer);
      return timer;
    };
    setOpenError(null);
    setViewReady(false);
    setToolbar(null);
    setEditingNote(null);
    setFootnote(null);
    setQuickAi(null);
    quickAiAbortRef.current?.abort();
    setJumpBackStack([]);
    setJumpForwardStack([]);
    setFindMatches([]);

    const view = createFoliateViewElement();
    view.style.display = "block";
    view.style.width = "100%";
    view.style.height = "100%";
    host.innerHTML = "";
    host.append(view);
    viewRef.current = view;

    const handleRelocate = (event: Event) => {
      const detail = (event as CustomEvent<EbookRelocateDetail>).detail;
      if (!detail) return;
      const nextLoc: EbookLocationSnapshot = {
        cfi: detail.cfi ?? "",
        chapterTitle: detail.tocItem?.label?.trim() ?? "",
        spineIndex: detail.index,
        progress: Number.isFinite(detail.fraction) ? detail.fraction : 0,
        chapterCount: view.book?.sections?.length ?? book.chapterCount ?? 0,
        atEnd: detail.atEnd,
        linearChapterCount: detail.linearSectionCount,
        href: detail.tocItem?.href ?? null,
      };
      setLocation(nextLoc);
      onProgressChange(nextLoc);
      window.requestAnimationFrame(() => refreshMarginPins());
    };

    const handleDrawAnnotation = (event: Event) => {
      const detail = (event as CustomEvent<EbookDrawAnnotationDetail>).detail;
      if (!detail) return;
      const ann = annotationsRef.current.find(item => item.cfi === detail.annotation.value);
      const style = (ann?.style ??
        (detail.annotation.style as EbookMarkupStyle | undefined) ??
        "highlight") as EbookMarkupStyle;
      const color = ann
        ? (COLOR_SPECS[ann.color]?.pdfHex ?? "#fde58b")
        : typeof detail.annotation.color === "string"
          ? detail.annotation.color
          : "#fde58b";
      detail.draw(getOverlayerDrawer(style), { color });
    };

    const handleShowAnnotation = (event: Event) => {
      const detail = (event as CustomEvent<EbookShowAnnotationDetail>).detail;
      if (!detail) return;
      const ann = annotationsRef.current.find(item => item.cfi === detail.value);
      if (!ann) return;
      const doc = detail.range.commonAncestorContainer.ownerDocument;
      if (!doc) return;
      const pos = rangeAnchorInStage(stageRef.current, doc, detail.range);
      setFootnote(null);
      setToolbar({
        x: pos.x,
        y: Math.max(54, pos.y - 10),
        cfi: ann.cfi,
        spineIndex: ann.spineIndex,
        chapterTitle: ann.chapterTitle,
        progress: ann.progress,
        quoteText: ann.quoteText,
        quoteContext: ann.quoteContext,
        annotation: ann,
      });
    };

    const handleExternalLink = (event: Event) => {
      const detail = (event as CustomEvent<{ href?: string }>).detail;
      event.preventDefault();
      if (detail?.href && isSafeEbookExternalUrl(detail.href)) void openExternal(detail.href);
    };

    const footnoteResolvers = new WeakMap<
      Document,
      (anchor: HTMLAnchorElement, navigate: boolean) => void
    >();
    const handleLink = (event: Event) => {
      const detail = (event as CustomEvent<EbookLinkDetail>).detail;
      if (!isLikelyFootnoteAnchor(detail.a)) return;
      const resolve = footnoteResolvers.get(detail.a.ownerDocument);
      if (!resolve) return;
      event.preventDefault();
      resolve(detail.a, true);
    };
    const handleLoad = (event: Event) => {
      const detail = (event as CustomEvent<EbookLoadDetail>).detail;
      if (!detail?.doc) return;
      const { doc, index: sectionIndex } = detail;

      const openFootnoteForAnchor = (anchor: HTMLAnchorElement, fallbackNavigate: boolean) => {
        const rawHref = anchor.getAttribute("href") ?? "";
        if (!rawHref || /^https?:\/\//i.test(rawHref)) return;
        const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
        const frameRect = frameEl?.getBoundingClientRect();
        const stageRect = stageRef.current?.getBoundingClientRect();
        const rect = anchor.getBoundingClientRect();
        const rawX = (frameRect?.left ?? 0) + rect.left - (stageRect?.left ?? 0);
        const rawY = (frameRect?.top ?? 0) + rect.bottom + 8 - (stageRect?.top ?? 0);
        const href = view.book?.sections?.[sectionIndex]?.resolveHref?.(rawHref) ?? rawHref;
        void resolveFootnotePreview(view.book, href, anchor.textContent?.trim())
          .then(preview => {
            if (cancelled || viewRef.current !== view) return;
            if (preview) {
              setFootnote(prev => ({
                title: preview.title,
                text: preview.text,
                href: preview.href,
                anchor: clampAnchor(stageRef.current, rawX, rawY, 340, 220),
                pinned: prev?.href === preview.href ? prev.pinned : false,
              }));
            } else if (fallbackNavigate) {
              navigateWithHistory(href);
            }
          })
          .catch(error => {
            if (!cancelled) console.warn("[ebooks] 脚注预读失败", error);
          });
      };

      footnoteResolvers.set(doc, openFootnoteForAnchor);

      if (!boundDocsRef.current.has(doc)) {
        boundDocsRef.current.add(doc);

        onDoc(doc, "mouseup", () => {
          later(() => {
            const sel = doc.getSelection();
            if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
            const text = sel.toString().trim();
            if (!text) return;
            const range = sel.getRangeAt(0);
            let cfi = "";
            try {
              cfi = view.getCFI(sectionIndex, range);
            } catch {
              return;
            }
            if (!cfi) return;
            const quoteContext = extractQuoteContext(doc, range);
            const loc = locationRef.current;
            const cont = continuousRef.current;
            if (cont.continuousHighlight) {
              void createAnnotationNow(
                {
                  cfi,
                  spineIndex: sectionIndex,
                  chapterTitle: loc.chapterTitle,
                  progress: loc.progress,
                  quoteText: text,
                  quoteContext,
                },
                cont.lastColor,
                cont.lastStyle
              );
              sel.removeAllRanges();
              return;
            }
            const pos = rangeAnchorInStage(stageRef.current, doc, range);
            setFootnote(prev => (prev?.pinned ? prev : null));
            setToolbar({
              x: pos.x,
              y: Math.max(54, pos.y - 10),
              cfi,
              spineIndex: sectionIndex,
              chapterTitle: loc.chapterTitle,
              progress: loc.progress,
              quoteText: text,
              quoteContext,
            });
          }, 10);
        });

        onDoc(doc, "mouseover", (ev: MouseEvent) => {
          const anchor = (ev.target as HTMLElement | null)?.closest(
            "a"
          ) as HTMLAnchorElement | null;
          if (!anchor || !anchor.href || !isLikelyFootnoteAnchor(anchor)) return;
          if (hoverFootnoteTimerRef.current !== null) {
            window.clearTimeout(hoverFootnoteTimerRef.current);
          }
          hoverFootnoteTimerRef.current = later(() => {
            openFootnoteForAnchor(anchor, false);
          }, 320);
        });

        onDoc(doc, "mouseout", (ev: MouseEvent) => {
          const anchor = (ev.target as HTMLElement | null)?.closest("a");
          if (anchor && hoverFootnoteTimerRef.current !== null) {
            window.clearTimeout(hoverFootnoteTimerRef.current);
            hoverFootnoteTimerRef.current = null;
          }
        });

        onDoc(doc, "click", (ev: MouseEvent) => {
          const target = ev.target as HTMLElement | null;
          if (!target) return;

          // 1. 点击插图打开灯箱
          if (target.tagName === "IMG") {
            const img = target as HTMLImageElement;
            if (img.naturalWidth >= 48 || img.width >= 48) {
              ev.preventDefault();
              ev.stopPropagation();
              setToolbar(null);
              setLightbox({ src: img.src, alt: img.alt || "" });
            }
            return;
          }

          const anchor = target.closest("a") as HTMLAnchorElement | null;
          if (anchor && isLikelyFootnoteAnchor(anchor)) return;

          // 3. 普通点击清空未选中的工具条（保留钉住的脚注卡）
          const sel = doc.getSelection();
          if (!sel || sel.isCollapsed) {
            setToolbar(null);
            setFootnote(prev => (prev?.pinned ? prev : null));
          }
        });

        // 仅当本阅读页处于前台激活态时，把 iframe 内快捷键转发给宿主窗口
        onDoc(doc, "keydown", (ev: KeyboardEvent) => {
          if (viewportRef.current && !viewportRef.current.active) return;
          if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "f") {
            ev.preventDefault();
            setFindOpen(true);
            return;
          }
          const forwardKeys = new Set([
            "ArrowLeft",
            "ArrowRight",
            "Escape",
            "a",
            "A",
            "b",
            "B",
            "m",
            "M",
            "d",
            "D",
            "n",
            "N",
            "c",
            "C",
            "q",
            "Q",
            "1",
            "2",
            "3",
            "4",
            "5",
            "[",
            "]",
          ]);
          if (forwardKeys.has(ev.key)) {
            window.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: ev.key,
                code: ev.code,
                metaKey: ev.metaKey,
                ctrlKey: ev.ctrlKey,
                shiftKey: ev.shiftKey,
                altKey: ev.altKey,
              })
            );
          }
        });
      }

      // 应用排版样式与当前章节标注
      const hostPalette = readHostPaperPalette(isDark);
      const palette = resolveEbookPalette(typographyRef.current.pageTheme, hostPalette);
      const css = buildEbookContentCss(typographyRef.current, palette);
      applyRendererLayout(view.renderer, typographyRef.current, css);
      syncAnnotationsToView();
    };

    view.addEventListener("relocate", handleRelocate);
    view.addEventListener("draw-annotation", handleDrawAnnotation);
    view.addEventListener("show-annotation", handleShowAnnotation);
    view.addEventListener("external-link", handleExternalLink);
    view.addEventListener("load", handleLoad);
    view.addEventListener("link", handleLink);
    view.addEventListener("create-overlay", syncAnnotationsToView);

    void (async () => {
      try {
        if (book.format === "txt") {
          const options = normalizeTxtParseOptions(book.parseOptions?.txt);
          const decoded = decodeTxtBytes(bytes, options.encoding);
          const split = await splitTxtInWorker(
            decoded.text,
            options,
            decoded.detectedEncoding,
            listeners.signal
          );
          if (cancelled) return;
          await view.open(createTxtBookFromSplit(split, book.fileName));
        } else if (book.format === "mobi" || book.format === "azw3") {
          if (isMobiDrmProtected(bytes)) {
            throw new Error(ebookText("feedback.drmUnsupported", { name: book.fileName }));
          }
          const mobiFile = new File([bytes.slice().buffer], book.fileName, {
            type: "application/x-mobipocket-ebook",
          });
          await view.open(mobiFile);
        } else {
          const epubFile = new File([bytes.slice().buffer], book.fileName, {
            type: "application/epub+zip",
          });
          await view.open(epubFile);
        }
        if (cancelled) {
          view.close();
          view.remove();
          return;
        }
        setToc(view.book?.toc ?? []);
        const startLoc =
          openedBookRef.current === book.id ? book.lastCfi : initialCfi || book.lastCfi;
        await initializeEbookLocation(view, startLoc, book.progress);
        if (cancelled) {
          view.close();
          view.remove();
          return;
        }
        const hostPalette = readHostPaperPalette(isDark);
        const palette = resolveEbookPalette(typographyRef.current.pageTheme, hostPalette);
        const css = buildEbookContentCss(typographyRef.current, palette);
        applyRendererLayout(view.renderer, typographyRef.current, css);
        syncAnnotationsToView();
        openedBookRef.current = book.id;
        setViewReady(true);
      } catch (error) {
        if (cancelled) {
          view.close();
          view.remove();
          return;
        }
        console.error(`[ebooks] 打开 ${book.format.toUpperCase()} 失败`, error);
        listeners.abort();
        view.close();
        view.remove();
        if (viewRef.current === view) viewRef.current = null;
        setOpenError(
          isMobiDrmError(error)
            ? ebookText("feedback.drmUnsupported", { name: book.fileName })
            : error instanceof Error
              ? error.message
              : ebookText("reader.openFailed")
        );
      }
    })();

    return () => {
      cancelled = true;
      listeners.abort();
      if (readerLifetimeRef.current === listeners) readerLifetimeRef.current = null;
      for (const timer of timeouts) window.clearTimeout(timer);
      ++findSeqRef.current;
      if (hoverFootnoteTimerRef.current !== null)
        window.clearTimeout(hoverFootnoteTimerRef.current);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      view.removeEventListener("relocate", handleRelocate);
      view.removeEventListener("draw-annotation", handleDrawAnnotation);
      view.removeEventListener("show-annotation", handleShowAnnotation);
      view.removeEventListener("external-link", handleExternalLink);
      view.removeEventListener("load", handleLoad);
      view.removeEventListener("link", handleLink);
      view.removeEventListener("create-overlay", syncAnnotationsToView);
      try {
        view.close();
      } catch {
        // ignore
      }
      view.remove();
      if (viewRef.current === view) viewRef.current = null;
    };
    // 仅在文件字节或书籍版本变化时重开电子书
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.bytes, book.id, book.updateTime]);

  // 排版设置或应用明暗主题切换时即时生效，不重载整书
  useEffect(() => {
    if (!viewReady) return;
    applyThemeAndLayout();
  }, [viewReady, applyThemeAndLayout]);

  // 标注列表变更后同步绘制到当前页
  useEffect(() => {
    if (!viewReady) return;
    syncAnnotationsToView();
  }, [viewReady, annotations, syncAnnotationsToView]);

  // 响应外部引用跳转（AI 对话点击 :ebookref 或 URL 参数）
  useEffect(() => {
    if (!viewReady || !jumpTarget) return;
    const view = viewRef.current;
    if (!view) return;
    if (jumpTarget.cfi) {
      navigateWithHistory(jumpTarget.cfi, { flash: true });
    } else if (typeof jumpTarget.chapterIndex === "number" && jumpTarget.chapterIndex >= 0) {
      navigateWithHistory({ index: jumpTarget.chapterIndex });
    }
  }, [viewReady, jumpTarget, navigateWithHistory]);

  // 响应按标注 ID 跳转并瞬时闪烁
  useEffect(() => {
    if (!viewReady || !jumpAnnotationRequest) return;
    const ann = annotationsRef.current.find(a => a.id === jumpAnnotationRequest.id);
    if (!ann) return;
    navigateWithHistory(ann.cfi, { flash: true });
  }, [viewReady, jumpAnnotationRequest, navigateWithHistory]);

  const extractVisibleExcerpt = useCallback((): string => {
    const view = viewRef.current;
    const fromRange = view?.lastLocation?.range?.toString().replace(/\s+/g, " ").trim();
    if (fromRange) return fromRange.slice(0, 120);
    const firstDoc = view?.renderer?.getContents()?.[0]?.doc;
    const fallback = firstDoc?.body?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    return fallback.slice(0, 120);
  }, []);

  const handleToggleBookmark = useCallback(async () => {
    if (currentBookmark) {
      await removeBookmark(currentBookmark.id);
      toast.success(ebookText("feedback.bookmarkRemoved"));
      return;
    }
    const loc = locationRef.current;
    if (!loc.cfi) return;
    await addBookmark({
      bookId: book.id,
      cfi: loc.cfi,
      spineIndex: loc.spineIndex,
      chapterTitle: loc.chapterTitle,
      excerpt: extractVisibleExcerpt(),
      progress: loc.progress,
    });
    toast.success(ebookText("feedback.bookmarkAdded"));
  }, [currentBookmark, removeBookmark, addBookmark, book.id, extractVisibleExcerpt]);

  // 键盘快捷键（走页面栈 usePageKeydown，后台保活态绝不抢占其他页面快捷键）
  usePageKeydown(e => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey) {
      const lower = e.key.toLowerCase();
      if (lower === "f") {
        e.preventDefault();
        setFindOpen(true);
        return;
      }
      if (e.key === "[") {
        e.preventDefault();
        handleJumpBack();
        return;
      }
      if (e.key === "]") {
        e.preventDefault();
        handleJumpForward();
        return;
      }
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;

    const lower = e.key.toLowerCase();
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      void viewRef.current?.prev();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      void viewRef.current?.next();
    } else if (lower === "a") {
      e.preventDefault();
      toggleContinuous();
    } else if (lower === "b") {
      e.preventDefault();
      void handleToggleBookmark();
    } else if (lower === "m") {
      if (typographyRef.current.flow !== "paginated" || !typographyRef.current.spread) {
        e.preventDefault();
        toggleMargin();
      }
    } else if (lower === "d") {
      e.preventDefault();
      const isSpread = typographyRef.current.flow === "paginated" && typographyRef.current.spread;
      patchTypography({ flow: "paginated", spread: !isSpread });
    } else if (lower === "n" && toolbar) {
      e.preventDefault();
      void handleToolbarWriteNote();
    } else if (lower === "c" && toolbar) {
      e.preventDefault();
      void handleConvertToCard(toolbar);
    } else if (lower === "q" && toolbar) {
      e.preventDefault();
      runQuickAi("explain", {
        text: toolbar.quoteText,
        chapterTitle: toolbar.chapterTitle,
        spineIndex: toolbar.spineIndex,
        cfi: toolbar.cfi,
        progress: toolbar.progress,
        annotationId: toolbar.annotation?.id,
        anchor: { x: toolbar.x - 180, y: toolbar.y + 18 },
      });
    } else if (["1", "2", "3", "4", "5"].includes(e.key)) {
      const color = PICKABLE_COLORS[Number(e.key) - 1];
      if (color) {
        if (toolbar) void handleToolbarColor(color);
        else setLastColor(color);
      }
    }
  });

  // 浮条动作：换色/落标
  const handleToolbarColor = async (color: EHighlightColor) => {
    setLastColor(color);
    if (!toolbar) return;
    if (toolbar.annotation) {
      const updated = await updateAnnotation({ ...toolbar.annotation, color });
      setToolbar(prev => (prev ? { ...prev, annotation: updated } : null));
    } else {
      const created = await createAnnotationNow(toolbar, color, lastStyle);
      setToolbar(prev => (prev ? { ...prev, annotation: created } : null));
      toast.success(ebookText("feedback.annotationSaved"));
    }
  };

  const handleToolbarStyle = async (style: EbookMarkupStyle) => {
    setLastStyle(style);
    if (!toolbar) return;
    if (toolbar.annotation) {
      const updated = await updateAnnotation({ ...toolbar.annotation, style });
      setToolbar(prev => (prev ? { ...prev, annotation: updated } : null));
    } else {
      const created = await createAnnotationNow(toolbar, lastColor, style);
      setToolbar(prev => (prev ? { ...prev, annotation: created } : null));
    }
  };

  const handleToolbarWriteNote = async () => {
    if (!toolbar) return;
    let ann = toolbar.annotation;
    if (!ann) {
      ann = await createAnnotationNow(toolbar, lastColor, lastStyle);
    }
    const anchor = clampAnchor(stageRef.current, toolbar.x - 170, toolbar.y + 18, 340, 240);
    setToolbar(null);
    setEditingNote({ annotation: ann, anchor });
  };

  const handleDeleteAnnotation = async (ann: EbookAnnotation) => {
    setToolbar(null);
    setEditingNote(null);
    await removeAnnotation(ann.id);
    for (const item of viewRef.current?.renderer?.getContents() ?? []) {
      item.overlayer?.remove(ann.cfi);
    }
    toast.success(ebookText("feedback.annotationDeleted"), {
      action: {
        label: pdfText("action.undo"),
        onClick: () => {
          void addAnnotation({
            id: ann.id,
            bookId: ann.bookId,
            cfi: ann.cfi,
            spineIndex: ann.spineIndex,
            chapterTitle: ann.chapterTitle,
            progress: ann.progress,
            quoteText: ann.quoteText,
            quoteContext: ann.quoteContext,
            color: ann.color,
            style: ann.style,
            notes: ann.notes,
          }).catch(error => toast.error(error instanceof Error ? error.message : "恢复标注失败"));
        },
      },
    });
  };

  const handleConvertToCard = async (source: ActiveToolbarState) => {
    const scope = captureMaterialActionScope({ databaseName });
    const commands = bindDatabaseCommands({ createScopedCard, recordLineage }, scope);
    const available = () => isMaterialActionActive(scope);
    if (!available()) return;
    let ann = source.annotation;
    if (!ann) {
      ann = await createAnnotationNow(source, lastColor, lastStyle);
    }
    const note = ebookNotePlainText(ann.notes);
    const md = materialQuoteMarkdown({
      quote: ann.quoteText,
      note,
      meta: `${bookTitle} · ${ann.chapterTitle || `Ch.${ann.spineIndex + 1}`}`,
      title: bookTitle,
    });
    const content = importFromMarkdown(md);
    const card = await commands.createScopedCard(databaseName, {
      content,
      count: getContentLength(content),
      tags: book.tags ?? [],
      isTop: false,
    });
    if (available()) defaultCardEventBus.createEditor().publishCardEvent("card:created", card);
    await Promise.all([
      commands.recordLineage({
        src: { kind: "ebook", id: book.id },
        dst: { kind: "card", id: card.id },
        relation: "derived",
      }),
      commands.recordLineage({
        src: { kind: "ebook-annotation", id: ann.id },
        dst: { kind: "card", id: card.id },
        relation: "excerpt_of",
      }),
    ]);
    if (!available()) return;
    relatedActions.refresh();
    setToolbar(null);
    toast.success(ebookText("feedback.exportedCard"));
    void openContentInDock({ kind: "card", id: card.id }, { available });
  };

  const handleSendToDock = async () => {
    if (!toolbar || !dockTarget) return;
    let ann = toolbar.annotation;
    if (!ann) {
      ann = await createAnnotationNow(toolbar, lastColor, lastStyle);
    }
    if (dockTarget.kind === "content" && dockTarget.insertEbookExcerpt) {
      const ok = await dockTarget.insertEbookExcerpt({
        bookId: book.id,
        sourceTitle: bookTitle,
        chapterIndex: ann.spineIndex,
        chapterTitle: ann.chapterTitle || `Ch.${ann.spineIndex + 1}`,
        cfi: ann.cfi,
        quote: ann.quoteText,
        note: ebookNotePlainText(ann.notes) || undefined,
        annotationId: ann.id,
      });
      if (ok) {
        toast.success(pdfText("dock.insertedTo", { title: dockTarget.title }));
        setToolbar(null);
      }
      return;
    }
    if (dockTarget.kind === "whiteboard" && dockTarget.dropEbookExcerpt) {
      const ok = await dockTarget.dropEbookExcerpt({
        bookId: book.id,
        sourceTitle: bookTitle,
        chapterIndex: ann.spineIndex,
        chapterTitle: ann.chapterTitle || `Ch.${ann.spineIndex + 1}`,
        cfi: ann.cfi,
        quote: ann.quoteText,
        note: ebookNotePlainText(ann.notes) || undefined,
        color: ann.color,
        annotationId: ann.id,
      });
      if (ok) {
        toast.success(pdfText("dock.droppedToBoard"));
        setToolbar(null);
      }
      return;
    }
    await handleConvertToCard({ ...toolbar, annotation: ann });
  };

  const runQuickAi = (
    action: QuickAiAction,
    source: {
      text: string;
      chapterTitle: string;
      spineIndex: number;
      cfi: string;
      progress: number;
      annotationId?: number;
      anchor: { x: number; y: number };
    },
    image?: { data: string; mimeType: string } | null
  ) => {
    quickAiAbortRef.current?.abort();
    const controller = new AbortController();
    quickAiAbortRef.current = controller;
    const bubbleId = crypto.randomUUID();
    setToolbar(null);
    setQuickAi({
      id: bubbleId,
      action,
      anchor: clampAnchor(stageRef.current, source.anchor.x, source.anchor.y, 380, 280),
      modelLabel: "",
      status: "preparing",
      text: "",
      sourceText: source.text,
      chapterTitle: source.chapterTitle,
      spineIndex: source.spineIndex,
      cfi: source.cfi,
      progress: source.progress,
      annotationId: source.annotationId,
    });

    try {
      const stream = streamEbookQuickAi({
        bookId: book.id,
        bookTitle,
        chapterTitle: source.chapterTitle,
        mainDbName: databaseName,
        action,
        text: source.text,
        image,
        signal: controller.signal,
        onDelta: snapshot => {
          setQuickAi(prev =>
            prev?.id === bubbleId ? { ...prev, status: "streaming", text: snapshot } : prev
          );
        },
      });
      setQuickAi(prev =>
        prev?.id === bubbleId
          ? { ...prev, modelLabel: stream.modelLabel, status: "streaming" }
          : prev
      );
      void stream.result.then(outcome => {
        if (outcome.aborted) return;
        setQuickAi(prev =>
          prev?.id === bubbleId
            ? outcome.ok
              ? { ...prev, status: "done", text: outcome.text }
              : { ...prev, status: "error", error: outcome.error }
            : prev
        );
      });
    } catch (error) {
      setQuickAi(prev =>
        prev?.id === bubbleId
          ? {
              ...prev,
              status: "error",
              error: error instanceof Error ? error.message : pdfText("quickAi.failed"),
            }
          : prev
      );
    }
  };

  useEffect(
    () => () => {
      quickAiAbortRef.current?.abort();
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      if (hoverFootnoteTimerRef.current !== null)
        window.clearTimeout(hoverFootnoteTimerRef.current);
    },
    []
  );

  const captureImageAction = () => {
    const view = viewRef.current;
    const lifetime = readerLifetimeRef.current;
    if (!view || !lifetime) throw new Error("电子书阅读器已关闭");
    const action = createEbookImageAction(
      databaseName,
      lifetime.signal,
      () => viewRef.current === view
    );
    return { ...action, location: { ...locationRef.current } };
  };

  const handleSaveQuickAiAsMargin = async () => {
    if (!quickAi || savingAiMargin) return;
    setSavingAiMargin(true);
    try {
      const actionLabel = pdfText(`quickAi.action.${quickAi.action}`);
      const existing = quickAi.annotationId
        ? annotationsRef.current.find(a => a.id === quickAi.annotationId)
        : undefined;
      if (existing) {
        const notes = appendAiAnswerToNotes(existing.notes, actionLabel, quickAi.text);
        await updateAnnotation({ ...existing, notes });
      } else {
        const notes = appendAiAnswerToNotes([], actionLabel, quickAi.text);
        await addAnnotation({
          bookId: book.id,
          cfi: quickAi.cfi || locationRef.current.cfi,
          spineIndex: quickAi.spineIndex,
          chapterTitle: quickAi.chapterTitle,
          progress: quickAi.progress,
          quoteText: quickAi.sourceText,
          quoteContext: {},
          color: lastColor,
          style: lastStyle,
          notes,
        });
      }
      toast.success(ebookText("feedback.noteSaved"));
      setQuickAi(null);
    } finally {
      setSavingAiMargin(false);
    }
  };

  // 全书查找
  const handleFindSearch = useCallback(async (query: string) => {
    const view = viewRef.current;
    const seq = ++findSeqRef.current;
    if (!view || !query) {
      view?.clearSearch();
      setFindMatches([]);
      setFindActive(0);
      setFindSearching(false);
      return;
    }
    setFindSearching(true);
    setFindMatches([]);
    setFindActive(0);
    const results: EbookFindMatch[] = [];
    try {
      for await (const item of view.search({ query })) {
        if (seq !== findSeqRef.current) return;
        if (item === "done") break;
        if (typeof item === "object" && "subitems" in item && item.subitems) {
          const chapterLabel = item.label || "";
          for (const sub of item.subitems) {
            results.push({
              cfi: sub.cfi,
              chapterLabel,
              pre: sub.excerpt.pre,
              match: sub.excerpt.match,
              post: sub.excerpt.post,
            });
          }
          setFindMatches([...results]);
        }
      }
    } catch (error) {
      console.warn("[ebooks] 全书查找失败", error);
    } finally {
      if (seq === findSeqRef.current) setFindSearching(false);
    }
  }, []);

  const handleSelectFindMatch = useCallback(
    (idx: number) => {
      const target = findMatches[idx];
      if (!target) return;
      setFindActive(idx);
      navigateWithHistory(target.cfi, { flash: true });
    },
    [findMatches, navigateWithHistory]
  );

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void stageRef.current?.requestFullscreen();
    }
  }, []);

  const marginAvailable = typography.flow !== "paginated" || !typography.spread;

  if (file.error || openError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center">
        <FileX className="text-ink-3 size-7" strokeWidth={1.5} />
        <p className="text-ink-1 text-[15px] font-semibold">{ebookText("reader.openFailed")}</p>
        <p className="text-tau-meta text-ink-2 max-w-[44ch]">
          {openError ||
            (book.isLocal
              ? ebookText("reader.localFailedHint")
              : ebookText("reader.remoteFailedHint"))}
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-1 overflow-hidden">
      {leftOpen && (
        <EbookLeftPanel
          tab={leftTab}
          onTabChange={setLeftTab}
          toc={toc}
          currentHref={location.href}
          onJumpHref={href => navigateWithHistory(href)}
          annotations={annotations}
          onJumpAnnotation={ann => navigateWithHistory(ann.cfi, { flash: true })}
          onEditAnnotationNote={ann => {
            navigateWithHistory(ann.cfi, { flash: true });
            setEditingNote({
              annotation: ann,
              anchor: clampAnchor(stageRef.current, 120, 120, 340, 240),
            });
          }}
          onAskAnnotation={ann =>
            onAskAI({
              bookId: book.id,
              chapterIndex: ann.spineIndex,
              chapterTitle: ann.chapterTitle,
              cfi: ann.cfi,
              text: ann.quoteText,
              progress: ann.progress,
            })
          }
          onDeleteAnnotation={ann => void handleDeleteAnnotation(ann)}
          bookmarks={bookmarks}
          onAddBookmark={() => void handleToggleBookmark()}
          onJumpBookmark={bm => navigateWithHistory(bm.cfi)}
          onDeleteBookmark={bm => void removeBookmark(bm.id)}
          related={related}
          onOpenRelatedChat={relatedActions.openChat}
          onOpenRelatedDoc={relatedActions.openDocument}
          onOpenRelatedWhiteboard={relatedActions.openWhiteboard}
          onCreateCard={() => void relatedActions.createAndOpenCard()}
          onCreateArticle={() => void relatedActions.createAndOpenArticle()}
          onCreateProjectDoc={() => setProjectDocModalOpen(true)}
          onLinkExistingDoc={() => setDocPickerOpen(true)}
          onCreateWhiteboard={() => void relatedActions.createAndOpenWhiteboard()}
          onLinkExistingWhiteboard={() => setWbPickerOpen(true)}
        />
      )}

      <div
        ref={stageRef}
        className="bg-surface relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {(file.loading || !viewReady) && (
          <div className="bg-surface/80 absolute inset-0 z-20 grid place-items-center">
            <Loading />
          </div>
        )}

        <div ref={hostRef} className="min-h-0 w-full flex-1" />

        {/* 常态页边图钉 + 悬停预览（页边栏关闭时不占任何阅读宽度） */}
        {(!marginOpen || !marginAvailable) && marginPins.length > 0 && (
          <div className="pointer-events-none absolute inset-y-0 right-2.5 z-25 w-6">
            {marginPins.map(({ ann, top }) => {
              const hovered = hoveredPinId === ann.id;
              return (
                <div
                  key={ann.id}
                  style={{ top: `${top}px` }}
                  className="pointer-events-auto absolute right-0"
                  onMouseEnter={() => setHoveredPinId(ann.id)}
                  onMouseLeave={() => setHoveredPinId(prev => (prev === ann.id ? null : prev))}
                >
                  <button
                    type="button"
                    aria-label={pdfText("note.pinHint")}
                    title={pdfText("note.pinHint")}
                    onClick={() => {
                      setHoveredPinId(null);
                      setEditingNote({
                        annotation: ann,
                        anchor: clampAnchor(
                          stageRef.current,
                          (stageRef.current?.clientWidth ?? 500) - 376,
                          top,
                          340,
                          240
                        ),
                      });
                    }}
                    className={cn(
                      "shadow-card grid size-5 place-items-center rounded-full border border-black/10 text-white transition-transform hover:scale-110",
                      COLOR_SPECS[ann.color]?.swatch ?? "bg-tag-4"
                    )}
                  >
                    <StickyNote size={11} strokeWidth={2} />
                  </button>
                  {hovered && (
                    <div className="bg-surface border-line-1 shadow-float rounded-tau-md pointer-events-none absolute top-0 right-7 z-35 w-[240px] border p-2.5">
                      <div
                        className={cn(
                          "text-tau-micro text-ink-3 line-clamp-2 border-l-2 pl-1.5",
                          COLOR_SPECS[ann.color]?.border ?? "border-tag-4"
                        )}
                      >
                        {ann.quoteText}
                      </div>
                      <p className="text-tau-sm text-ink-1 mt-1.5 line-clamp-4 whitespace-pre-wrap">
                        {ebookNotePlainText(ann.notes)}
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <EbookFindBar
          open={findOpen}
          searching={findSearching}
          matches={findMatches}
          activeIndex={findActive}
          onSearch={handleFindSearch}
          onSelectMatch={handleSelectFindMatch}
          onClose={() => {
            ++findSeqRef.current;
            setFindOpen(false);
            setFindSearching(false);
            viewRef.current?.clearSearch();
          }}
        />

        {toolbar && (
          <EbookFloatToolbar
            x={toolbar.x}
            y={toolbar.y}
            activeColor={toolbar.annotation?.color ?? lastColor}
            activeStyle={toolbar.annotation?.style ?? lastStyle}
            isExisting={Boolean(toolbar.annotation)}
            dockTarget={dockTarget}
            onSelectColor={c => void handleToolbarColor(c)}
            onSelectStyle={s => void handleToolbarStyle(s)}
            onWriteNote={() => void handleToolbarWriteNote()}
            onToCard={() => void handleConvertToCard(toolbar)}
            onSendToDock={() => void handleSendToDock()}
            onQuickAi={(action: QuickAiTextAction) =>
              runQuickAi(action, {
                text: toolbar.quoteText,
                chapterTitle: toolbar.chapterTitle,
                spineIndex: toolbar.spineIndex,
                cfi: toolbar.cfi,
                progress: toolbar.progress,
                annotationId: toolbar.annotation?.id,
                anchor: { x: toolbar.x - 180, y: toolbar.y + 18 },
              })
            }
            onAskChat={() => {
              onAskAI({
                bookId: book.id,
                chapterIndex: toolbar.spineIndex,
                chapterTitle: toolbar.chapterTitle,
                cfi: toolbar.cfi,
                text: toolbar.quoteText,
                progress: toolbar.progress,
              });
              setToolbar(null);
            }}
            onCopy={() => {
              void navigator.clipboard.writeText(toolbar.quoteText);
              toast.success(pdfText("feedback.copied"));
              setToolbar(null);
            }}
            onDelete={
              toolbar.annotation
                ? () => void handleDeleteAnnotation(toolbar.annotation!)
                : undefined
            }
          />
        )}

        {editingNote && (
          <EbookNoteCard
            key={editingNote.annotation.id}
            annotation={editingNote.annotation}
            anchor={editingNote.anchor}
            onSave={async (notes: Note[]) => {
              await updateAnnotation({ ...editingNote.annotation, notes });
              toast.success(ebookText("feedback.noteSaved"));
              const savedId = editingNote.annotation.id;
              setEditingNote(current => (current?.annotation.id === savedId ? null : current));
            }}
            onCancel={() => setEditingNote(null)}
            onDelete={() => void handleDeleteAnnotation(editingNote.annotation)}
            onAsk={() => {
              const ann = editingNote.annotation;
              onAskAI({
                bookId: book.id,
                chapterIndex: ann.spineIndex,
                chapterTitle: ann.chapterTitle,
                cfi: ann.cfi,
                text: ann.quoteText,
                progress: ann.progress,
              });
              setEditingNote(null);
            }}
          />
        )}

        {quickAi && (
          <EbookQuickAiBubble
            bubble={quickAi}
            savingMargin={savingAiMargin}
            onCopy={() => {
              void navigator.clipboard.writeText(quickAi.text);
              toast.success(pdfText("feedback.copied"));
            }}
            onSaveAsMarginNote={() => void handleSaveQuickAiAsMargin()}
            onContinueInChat={() => {
              const actionLabel = pdfText(`quickAi.action.${quickAi.action}`);
              onAskAI(
                {
                  bookId: book.id,
                  chapterIndex: quickAi.spineIndex,
                  chapterTitle: quickAi.chapterTitle,
                  cfi: quickAi.cfi,
                  text: quickAi.sourceText,
                  progress: quickAi.progress,
                },
                { actionLabel, answer: quickAi.text }
              );
              setQuickAi(null);
            }}
            onClose={() => {
              quickAiAbortRef.current?.abort();
              setQuickAi(null);
            }}
          />
        )}

        {footnote && (
          <EbookFootnoteCard
            footnote={footnote}
            onTogglePin={() =>
              setFootnote(prev => (prev ? { ...prev, pinned: !prev.pinned } : null))
            }
            onGoToOriginal={() => {
              const href = footnote.href;
              setFootnote(null);
              navigateWithHistory(href);
            }}
            onClose={() => setFootnote(null)}
          />
        )}

        <EbookHud
          progress={location.progress}
          chapterTitle={location.chapterTitle}
          sectionIndex={location.spineIndex}
          sectionCount={location.chapterCount}
          isBookmarked={Boolean(currentBookmark)}
          onPrev={() => void viewRef.current?.prev()}
          onNext={() => void viewRef.current?.next()}
          onPrevChapter={() => navigateWithHistory({ index: Math.max(0, location.spineIndex - 1) })}
          onNextChapter={() =>
            navigateWithHistory({
              index: Math.min(Math.max(0, location.chapterCount - 1), location.spineIndex + 1),
            })
          }
          onSeekFraction={f => void viewRef.current?.goToFraction(f)}
          onToggleBookmark={() => void handleToggleBookmark()}
          typography={typography}
          onPatchTypography={patchTypography}
          onResetTypography={resetTypography}
          continuousHighlight={continuousHighlight}
          continuousColor={lastColor}
          continuousStyle={lastStyle}
          onToggleContinuous={toggleContinuous}
          onSelectContinuousColor={setLastColor}
          onSelectContinuousStyle={setLastStyle}
          onFind={() => setFindOpen(true)}
          marginOpen={marginOpen && marginAvailable}
          marginAvailable={marginAvailable}
          onToggleMargin={toggleMargin}
          onFullscreen={toggleFullscreen}
          onExport={() => setExportOpen(true)}
          onResplit={book.format === "txt" && file.bytes ? () => setResplitOpen(true) : undefined}
          onReveal={file.resolvedPath ? () => void showInFolder(file.resolvedPath!) : undefined}
          onRebuildIndex={() => {
            toast.info(ebookText("feedback.indexStarted", { title: bookTitle }));
            void index.rebuild();
          }}
          hasJumpHistory={jumpBackStack.length > 0 || jumpForwardStack.length > 0}
          jumpBack={
            jumpBackStack.length > 0
              ? { label: jumpBackStack[jumpBackStack.length - 1].label, onBack: handleJumpBack }
              : null
          }
          jumpForward={
            jumpForwardStack.length > 0
              ? {
                  label: jumpForwardStack[jumpForwardStack.length - 1].label,
                  onForward: handleJumpForward,
                }
              : null
          }
          related={related}
          activeDocKey={activeDocKey}
          activeWhiteboardId={activeWhiteboardId}
          onOpenRelatedDoc={relatedActions.openDocument}
          onOpenRelatedWhiteboard={relatedActions.openWhiteboard}
          onCreateCard={() => void relatedActions.createAndOpenCard()}
          onCreateArticle={() => void relatedActions.createAndOpenArticle()}
          onCreateProjectDoc={() => setProjectDocModalOpen(true)}
          onLinkExistingDoc={() => setDocPickerOpen(true)}
          onCreateWhiteboard={() => void relatedActions.createAndOpenWhiteboard()}
          onLinkExistingWhiteboard={() => setWbPickerOpen(true)}
          onOpenChat={onOpenChat}
        />
      </div>

      {marginOpen && marginAvailable && (
        <EbookMarginColumn
          spineIndex={location.spineIndex}
          annotations={annotations}
          onJump={ann => navigateWithHistory(ann.cfi)}
          onEdit={ann =>
            setEditingNote({
              annotation: ann,
              anchor: clampAnchor(stageRef.current, 120, 120, 340, 240),
            })
          }
          onClose={() => setMarginOpen(false)}
        />
      )}

      {lightbox && (
        <EbookLightbox
          image={lightbox}
          insertDocTitle={dockTarget?.kind === "content" ? dockTarget.title : undefined}
          onInsertToDoc={
            dockTarget?.kind === "content" && dockTarget.insertEbookExcerpt
              ? async () => {
                  const img = lightbox;
                  try {
                    const action = captureImageAction();
                    const commands = bindDatabaseCommands({ captureLibraryFiles }, action.scope);
                    const { context } = await commands.captureLibraryFiles();
                    action.assertActive();
                    const blob = await action.read(img.src);
                    const ext = blob.type.includes("png")
                      ? "png"
                      : blob.type.includes("webp")
                        ? "webp"
                        : blob.type.includes("svg")
                          ? "svg"
                          : "jpg";
                    const fileObj = new File([blob], `ebook-fig-${Date.now()}.${ext}`, {
                      type: blob.type || "image/png",
                    });
                    const savedPath = await copyFileToLocal(fileObj, fileObj.name, context);
                    action.assertActive();
                    const ok = await dockTarget.insertEbookExcerpt?.({
                      bookId: book.id,
                      sourceTitle: bookTitle,
                      chapterIndex: action.location.spineIndex,
                      chapterTitle:
                        action.location.chapterTitle || `Ch.${action.location.spineIndex + 1}`,
                      cfi: action.location.cfi,
                      quote: img.alt || undefined,
                      imageUrl: savedPath,
                    });
                    if (ok) {
                      toast.success(pdfText("dock.insertedTo", { title: dockTarget.title }));
                      setLightbox(null);
                    }
                  } catch (error) {
                    console.error("[ebooks] 插图摘入文档失败", error);
                    toast.error(pdfText("quickAi.imageReadFailed"));
                  }
                }
              : undefined
          }
          onCopy={async () => {
            try {
              const action = captureImageAction();
              const blob = await action.read(lightbox.src);
              await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
              toast.success(pdfText("feedback.copied"));
            } catch {
              toast.error(pdfText("feedback.copyFailed"));
            }
          }}
          onAskAi={async () => {
            const img = lightbox;
            setLightbox(null);
            try {
              const action = captureImageAction();
              const blob = await action.read(img.src);
              const buf = await blob.arrayBuffer();
              action.assertActive();
              let bin = "";
              const arr = new Uint8Array(buf);
              for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
              const data = btoa(bin);
              runQuickAi(
                "explain-area",
                {
                  text: img.alt,
                  chapterTitle: action.location.chapterTitle,
                  spineIndex: action.location.spineIndex,
                  cfi: action.location.cfi,
                  progress: action.location.progress,
                  anchor: { x: 120, y: 80 },
                },
                { data, mimeType: blob.type || "image/png" }
              );
            } catch {
              toast.error(pdfText("quickAi.imageReadFailed"));
            }
          }}
          onClose={() => setLightbox(null)}
        />
      )}

      <EbookExportDialog
        open={exportOpen}
        book={book}
        annotations={annotations}
        onClose={() => setExportOpen(false)}
      />

      {book.format === "txt" && file.bytes && (
        <TxtSplitDialog
          open={resplitOpen}
          mode="resplit"
          annotationCount={annotations.length}
          sources={resplitSources}
          onClose={() => {
            resplitAbortRef.current?.abort();
            setResplitOpen(false);
          }}
          onConfirm={async ({ optionsById, chapterCountById }) => {
            const nextTxt = optionsById[String(book.id)];
            const nextCount = chapterCountById[String(book.id)];
            if (!nextTxt) return;
            const bytes = file.bytes;
            if (!bytes) return;
            resplitAbortRef.current?.abort();
            const controller = new AbortController();
            resplitAbortRef.current = controller;
            const [freshAnnotations, freshBookmarks] = await Promise.all([
              resplitCommands.getEbookAnnotations(book.id),
              resplitCommands.getEbookBookmarks(book.id),
            ]);
            controller.signal.throwIfAborted();
            const range = viewRef.current?.lastLocation?.range;
            const doc = range?.startContainer.ownerDocument;
            const anchors = await prepareTxtResplit(
              bytes,
              book.fileName,
              nextTxt,
              freshAnnotations,
              freshBookmarks,
              {
                text: range?.toString().trim().slice(0, 120) ?? "",
                context:
                  range && doc ? { prefix: extractQuoteContext(doc, range).prefix } : undefined,
                progress: locationRef.current.progress,
              },
              controller.signal
            );
            controller.signal.throwIfAborted();
            await ebookActions.updateParseOptions({
              id: book.id,
              expectedUpdateTime: book.updateTime,
              parseOptions: { txt: nextTxt },
              chapterCount: nextCount,
              anchors,
            });
            if (getDatabaseConnection(databaseName)?.connectionId !== connectionId) return;
            setResplitOpen(false);
            toast.success(ebookText("reader.resplitSaved"));
            const unresolved = [...anchors.annotations, ...anchors.bookmarks].filter(
              anchor => !anchor.cfi
            ).length;
            if (unresolved)
              toast.warning(ebookText("reader.resplitUnresolved", { count: unresolved }));
            void index.rebuild().catch(() => undefined);
          }}
        />
      )}

      <InsertNoteToTreeModal
        mode="project"
        open={projectDocModalOpen}
        noteTitle={`${bookTitle} 笔记`}
        noteContent={[{ type: "paragraph", children: [{ type: "formatted", text: "" }] } as never]}
        source={{ kind: "ebook", id: book.id }}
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
        subtitle={bookTitle}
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
        subtitle={bookTitle}
        kinds={["white_board"]}
        isLinked={c => c.kind === "white_board" && linkedWbIds.has(c.id)}
        onConfirm={async picked => {
          await relatedActions.linkExistingWhiteboards(picked);
          setWbPickerOpen(false);
        }}
      />
    </div>
  );
}
