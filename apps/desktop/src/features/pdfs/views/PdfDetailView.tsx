/**
 * PDF 阅读页：一整张纸——左面板（目录 / 页面 / 标注 / 书签）+ 阅读区；
 * AI 对话统一由壳层唯一 AssistDock（ChatDock）承载，本页只通过 useActivePageChatContext
 * 声明当前 PDF 上下文、getTurnContext（含可选标注块）与页内跳页回调，绝不改动 systemPrompt 或工具表。
 */

import { pdfText, pdfFileTitle, usePdfI18n } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileX, PanelLeft } from "lucide-react";
import { Button, IconButton, Loading, cn } from "@tau/ui";
import { readBinaryFile, recordPdfOpen, recordPdfPage } from "@/commands";
import { syncLastPage } from "../lastPage";
import { useShellStore } from "@/app/shellStore";
import { useSidebarCollapsedWhile } from "@/app/useSidebarCollapsedWhile";
import { usePage, usePageBreadcrumb, usePageParams } from "@/page/PageProvider";
import {
  openChatSessionInDock,
  openChatWithQuote,
  useActivePageChatContext,
  type ActivePageChatContext,
  type PdfFollowUpContext,
} from "@/services/active-page-chat-context";
import type { Pdf } from "@/types";
import type { PdfCitationTarget } from "@/utils/pdfCitation";

import { useDatabaseReady, usePdfDetail } from "../queries";
import type { AnnotationFilter, PdfQuote } from "../reader/annotationModel";
import { usePdfAnnotationList, usePdfIndex } from "../reader/data";
import { buildAnnotationsContextBlock } from "../reader/pdfQuickAi";
import { PdfReaderView } from "../reader/PdfReader";
import { useReaderPrefs } from "../reader/readerPrefs";
import { usePdfFile } from "../reader/usePdfFile";
import {
  initialReadingPosition,
  useReadingPositions,
  type ReadingPosition,
} from "../reader/readingPosition";
import { saveThumbnailFromBytes } from "../thumbnails";

const PAGE_KEY = "pdf-detail";
/** 阅读位置写回的防抖：连续滚动只落最后的位置 */
const PAGE_SAVE_DELAY = 1500;

export function PdfDetailView() {
  const { t } = usePdfI18n();

  const { pdfId, annotation } = usePageParams<{ pdfId: number; annotation?: number }>();
  const { navigator } = usePage();
  const { pdf, loading } = usePdfDetail(pdfId);
  const title = pdf ? pdfFileTitle(pdf.fileName) : null;
  const leftOpen = useReaderPrefs(s => s.leftOpen);
  const toggleLeft = useReaderPrefs(s => s.toggleLeft);
  useSidebarCollapsedWhile(true);

  const breadcrumb = useMemo(
    () => (
      <span className="text-tau-meta flex min-w-0 items-center gap-1.5">
        {pdf && (
          <IconButton
            title={leftOpen ? t("reader.hideLeft") : t("reader.showLeft")}
            aria-label={t("reader.leftPanel")}
            aria-pressed={leftOpen}
            onClick={toggleLeft}
            className={cn("size-7", leftOpen && "bg-selected text-accent-text hover:bg-selected")}
          >
            <PanelLeft size={16} strokeWidth={1.75} />
          </IconButton>
        )}
        <button
          type="button"
          onClick={() => navigator.push("pdfs", {})}
          className="text-ink-2 hover:bg-hover hover:text-ink-1 shrink-0 rounded-[6px] px-1.5 py-0.5"
        >
          PDF
        </button>
        {title && (
          <>
            <span className="text-ink-3">/</span>
            <span className="text-ink-1 min-w-0 truncate font-medium">{title}</span>
          </>
        )}
      </span>
    ),
    [navigator, title, pdf, leftOpen, toggleLeft, t]
  );
  usePageBreadcrumb(PAGE_KEY, breadcrumb);

  if (loading) return <Loading />;

  return (
    <div className="flex h-full min-h-0 w-full flex-col px-4 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg flex min-h-0 flex-1 overflow-hidden">
        {pdf ? (
          <PdfReaderPage pdf={pdf} annotationId={annotation ?? null} />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-center">
            <FileX className="text-ink-3 size-7" strokeWidth={1.5} />
            <p className="text-ink-1 text-[15px] font-semibold">{pdfText("file.deleted")}</p>
            <p className="text-tau-meta text-ink-2">{pdfText("file.deletedHint")}</p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => navigator.push("pdfs", {})}
            >
              {pdfText("file.backToList")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function PdfReaderPage({ pdf, annotationId }: { pdf: Pdf; annotationId: number | null }) {
  usePdfI18n();

  const { chatId, page, charStart, charEnd } = usePageParams<{
    chatId?: string;
    page?: number;
    charStart?: number;
    charEnd?: number;
  }>();
  const { navigator } = usePage();
  const client = useQueryClient();
  const { database } = useDatabaseReady();
  const file = usePdfFile(pdf);
  const index = usePdfIndex(pdf, file.resolvedPath);
  const annotationRecords = usePdfAnnotationList(pdf.id) ?? [];
  const title = pdfFileTitle(pdf.fileName);

  const invalidateLibrary = useCallback(
    () => client.invalidateQueries({ queryKey: ["pdfs", "library"] }),
    [client]
  );

  useEffect(() => {
    void recordPdfOpen(pdf.id).then(invalidateLibrary);
  }, [pdf.id, invalidateLibrary]);

  const [jumpTarget, setJumpTarget] = useState<PdfCitationTarget | null>(null);
  const [jumpAnnotationRequest, setJumpAnnotationRequest] = useState<{
    id: number;
    nonce: number;
  } | null>(() => (annotationId != null ? { id: annotationId, nonce: 0 } : null));
  useEffect(() => {
    if (annotationId != null) {
      setJumpAnnotationRequest({ id: annotationId, nonce: Date.now() });
    }
  }, [annotationId]);
  const routeIntent = useRef<string | null>(null);
  useEffect(() => {
    if (!chatId && !(page && page > 0)) return;
    const intent = JSON.stringify([chatId, page, charStart, charEnd]);
    if (routeIntent.current === intent) return;
    routeIntent.current = intent;
    if (chatId) openChatSessionInDock(chatId, database);
    if (page && page > 0) setJumpTarget({ pdfId: pdf.id, pageNumber: page, charStart, charEnd });
    navigator.push("pdf-detail", { pdfId: pdf.id, annotation: annotationId ?? undefined });
  }, [chatId, page, charStart, charEnd, pdf.id, annotationId, navigator, database]);
  useEffect(() => {
    if (!chatId && !page) routeIntent.current = null;
  }, [chatId, page]);

  // 起始位置只取一次（之后 lastPage 随阅读变化）；指定了标注或页码时由目标定位
  const [initialPosition] = useState(() =>
    annotationId || (page && page > 0) ? null : initialReadingPosition(pdf.id, pdf.lastPage)
  );
  const [currentPage, setCurrentPage] = useState<number>(
    page && page > 0 ? page : (initialPosition?.page ?? pdf.lastPage ?? 1)
  );

  const pendingPosition = useRef<ReadingPosition | null>(null);
  const savedPage = useRef(pdf.lastPage ?? null);
  const saveTimer = useRef<number | null>(null);
  const flushPosition = useCallback(() => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const position = pendingPosition.current;
    if (position === null) return;
    pendingPosition.current = null;
    useReadingPositions.getState().save(pdf.id, position);
    if (position.page === savedPage.current) return;
    savedPage.current = position.page;
    syncLastPage(client, database, pdf.id, position.page);
    void recordPdfPage(pdf.id, position.page).then(invalidateLibrary);
  }, [pdf.id, client, database, invalidateLibrary]);
  // 卸载或保活隐藏（effect 停驻）时立即写回
  useEffect(() => flushPosition, [flushPosition]);

  const onPositionChange = useCallback(
    (position: ReadingPosition) => {
      pendingPosition.current = position;
      setCurrentPage(prev => (prev === position.page ? prev : position.page));
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(flushPosition, PAGE_SAVE_DELAY);
    },
    [flushPosition]
  );

  // 还没有缩略图（页数为空即从未生成）：文件就位后补一张
  const needsThumbnail = pdf.pageCount == null;
  useEffect(() => {
    if (!needsThumbnail || !file.resolvedPath) return;
    void readBinaryFile(file.resolvedPath)
      .then(bytes => saveThumbnailFromBytes(pdf.id, bytes))
      .then(invalidateLibrary);
  }, [needsThumbnail, file.resolvedPath, pdf.id, invalidateLibrary]);

  const chatOpen = useShellStore(s => s.assistView === "chat");

  const ensureChatIndex = useCallback(() => {
    if (!index.status || index.status.state === "failed") {
      void index.ensure().catch(() => undefined);
    }
    return true;
  }, [index]);

  const annotationsRef = useRef(annotationRecords);
  annotationsRef.current = annotationRecords;

  const pageChatContext = useMemo<ActivePageChatContext>(() => {
    const statusHint =
      index.preparing || index.status?.state === "building" || index.status?.state === "pending"
        ? {
            state: "building" as const,
            label: index.status?.progressLabel || pdfText("index.building"),
          }
        : index.status?.state === "failed"
          ? { state: "failed" as const, label: pdfText("index.failed") }
          : null;

    return {
      pageKey: PAGE_KEY,
      databaseName: database,
      entityKey: `pdf:${pdf.id}`,
      lineageNode: { kind: "pdf", id: pdf.id },
      kind: "pdf",
      entityId: pdf.id,
      title,
      badgeLabel: `${title} · P${currentPage}`,
      beforeSend: ensureChatIndex,
      buildTurnContext: ({ includeAnnotations, annotationScope }) => {
        const lines = [
          `<active_pdf id="${pdf.id}" fileName="${pdf.fileName}" currentPage="${currentPage}" totalPages="${pdf.pageCount ?? ""}" indexState="${index.status?.state ?? "unknown"}" />`,
          `用户当前正在阅读这份 PDF（pdfId=${pdf.id}，第 ${currentPage} 页）。需要检索或读取本篇内容时请使用 search_pdf / read_pdf_pages / get_pdf_structure / get_pdf_annotations 工具并传入 pdfId=${pdf.id}；引用原文证据时使用行内语法 :pdfref[第X页｜简短摘要]{pdfId=${pdf.id} page=X charStart=... charEnd=...}。`,
        ];
        if (includeAnnotations) {
          const block = buildAnnotationsContextBlock(
            annotationsRef.current,
            (annotationScope ?? "all") as AnnotationFilter
          ).block;
          if (block) lines.push(block);
        }
        return lines.join("\n\n");
      },
      pdfAnnotations: {
        totalCount: annotationRecords.length,
        matchedCount: scope =>
          buildAnnotationsContextBlock(annotationsRef.current, scope).includedCount,
      },
      statusHint,
      onNavigatePdfCitation: target => {
        setJumpTarget({ ...target });
        return true;
      },
      onNavigatePdfAnnotation: id => {
        if (!annotationsRef.current.some(record => record.id === id)) return false;
        setJumpAnnotationRequest({ id, nonce: Date.now() });
        return true;
      },
    };
  }, [
    database,
    pdf.id,
    pdf.fileName,
    pdf.pageCount,
    title,
    currentPage,
    index.preparing,
    index.status?.state,
    index.status?.progressLabel,
    annotationRecords.length,
    ensureChatIndex,
  ]);
  useActivePageChatContext(pageChatContext, true);

  const onAskAI = useCallback(
    (quote: PdfQuote, followUp?: PdfFollowUpContext) => {
      openChatWithQuote({ kind: "pdf", quote, followUp }, pageChatContext);
    },
    [pageChatContext]
  );

  return (
    <PdfReaderView
      pdf={pdf}
      file={file}
      index={index}
      jumpTarget={jumpTarget}
      jumpAnnotationId={jumpAnnotationRequest}
      initialPosition={initialPosition}
      onPositionChange={onPositionChange}
      onAskAI={onAskAI}
      onOpenChat={chatOpen ? undefined : () => useShellStore.getState().showAssist("chat")}
    />
  );
}
