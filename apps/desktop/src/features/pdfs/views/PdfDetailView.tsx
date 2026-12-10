/**
 * PDF 阅读页：一整张纸——左面板（目录 / 页面 / 标注 / 书签）+ 阅读区；
 * AI 对话统一由壳层唯一 AssistDock（ChatDock）承载，本页只通过 useActivePageChatContext
 * 声明当前 PDF 上下文、getTurnContext（含可选标注块）与页内跳页回调，绝不改动 systemPrompt 或工具表。
 */

import { pdfDisplayTitle, pdfText, usePdfI18n } from "../i18n";
import { ebookText, useEbookI18n } from "@/features/ebooks/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileX, PanelLeft } from "lucide-react";
import { Button, IconButton, Loading, cn, toast } from "@tau/ui";
import { patchPdfMeta, recordPdfOpen, recordPdfPage } from "@/commands";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { getDatabaseConnection } from "@/services/command-context";
import { captureLibraryFiles } from "@/services/library-files";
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
import type { Pdf, PdfReadingStatus } from "@/types";
import type { PdfCitationTarget } from "@/utils/pdfCitation";

import {
  detailKey,
  invalidatePdfMeta,
  libraryKey,
  useDatabaseReady,
  usePdfDetail,
} from "../queries";
import { PdfReaderMeta } from "../components/PdfReaderMeta";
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
import { useAppContextProvider } from "@/hooks/useAppContextProvider";

const PAGE_KEY = "pdf-detail";
/** 阅读位置写回的防抖：连续滚动只落最后的位置 */
const PAGE_SAVE_DELAY = 1500;
const READER_COMMANDS = { patchPdfMeta, recordPdfOpen, recordPdfPage, captureLibraryFiles };

export function PdfDetailView() {
  const { t } = usePdfI18n();
  useEbookI18n();

  const { pdfId, annotation } = usePageParams<{ pdfId: number; annotation?: number }>();
  const { navigator } = usePage();
  const { pdf, loading } = usePdfDetail(pdfId);
  const title = pdf ? pdfDisplayTitle(pdf) : null;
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
          {ebookText("library.title")}
        </button>
        {title && (
          <>
            <span className="text-ink-3">/</span>
            <span className="text-ink-1 min-w-0 truncate font-medium">{title}</span>
          </>
        )}
        {pdf && <PdfReaderMeta key={pdf.id} pdf={pdf} />}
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
  const { commands, connectionId } = useDatabaseCommands(READER_COMMANDS, database);
  const file = usePdfFile(pdf);
  const index = usePdfIndex(pdf, file.resolvedPath);
  const annotationRecords = usePdfAnnotationList(pdf.id) ?? [];
  const title = pdfDisplayTitle(pdf);

  const statusRef = useRef<PdfReadingStatus>(pdf.readingStatus ?? "unread");
  statusRef.current = pdf.readingStatus ?? "unread";
  const statusRequest = useRef(0);
  const isCurrentConnection = useCallback(
    () => getDatabaseConnection(database)?.connectionId === connectionId,
    [database, connectionId]
  );

  const invalidateLibrary = useCallback(() => {
    if (isCurrentConnection()) return client.invalidateQueries({ queryKey: libraryKey(database) });
  }, [client, database, isCurrentConnection]);

  const syncReadingStatus = useCallback(
    (next: PdfReadingStatus) => {
      if (!isCurrentConnection()) return;
      statusRef.current = next;
      client.setQueryData<Pdf | null>(detailKey(database, pdf.id), prev =>
        prev ? { ...prev, readingStatus: next } : prev
      );
      void invalidateLibrary();
    },
    [client, database, pdf.id, invalidateLibrary, isCurrentConnection]
  );

  const undoStatus = useCallback(
    (previous: PdfReadingStatus) => {
      const request = ++statusRequest.current;
      void commands
        .patchPdfMeta(pdf.id, { readingStatus: previous })
        .then(() => {
          if (request !== statusRequest.current || !isCurrentConnection()) return;
          syncReadingStatus(previous);
          return invalidatePdfMeta(client, database);
        })
        .catch(() => {
          toast.error(pdfText("batch.failed"));
        });
    },
    [commands, pdf.id, client, database, syncReadingStatus, isCurrentConnection]
  );

  useEffect(() => {
    const before = statusRef.current;
    const request = ++statusRequest.current;
    void commands
      .recordPdfOpen(pdf.id)
      .then(next => {
        if (request !== statusRequest.current || !isCurrentConnection()) return;
        if (next && next !== before) {
          syncReadingStatus(next);
          if (before === "unread" && next === "reading") {
            toast.success(pdfText("reader.autoReading"), {
              action: {
                label: pdfText("action.undo"),
                onClick: () => undoStatus(before),
              },
            });
          }
        } else {
          void invalidateLibrary();
        }
      })
      .catch(error => console.warn("[pdfs] 记录打开状态失败", error));
  }, [commands, pdf.id, syncReadingStatus, undoStatus, invalidateLibrary, isCurrentConnection]);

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
  useAppContextProvider("pdf-detail", "PDF 阅读", () => ({
    pdfId: pdf.id,
    title,
    fileName: pdf.fileName,
    currentPage,
    pageCount: pdf.pageCount ?? null,
    readingStatus: pdf.readingStatus ?? "unread",
    tags: pdf.tags ?? [],
  }));

  const pendingPosition = useRef<{
    database: string;
    connectionId: string | undefined;
    position: ReadingPosition;
  } | null>(null);
  const savedPage = useRef({ database, connectionId, page: pdf.lastPage ?? null });
  if (savedPage.current.database !== database || savedPage.current.connectionId !== connectionId) {
    savedPage.current = { database, connectionId, page: null };
  }
  const saveTimer = useRef<number | null>(null);
  const persistPage = useCallback(
    (pageNumber: number) => {
      const before = statusRef.current;
      const request = ++statusRequest.current;
      return commands
        .recordPdfPage(pdf.id, pageNumber)
        .then(next => {
          if (request !== statusRequest.current || !isCurrentConnection()) return;
          if (next && next !== before) {
            syncReadingStatus(next);
            if (before === "reading" && next === "done") {
              toast.success(pdfText("reader.autoDone"), {
                action: { label: pdfText("action.undo"), onClick: () => undoStatus(before) },
              });
            }
          } else void invalidateLibrary();
        })
        .catch(error => {
          if (isCurrentConnection() && savedPage.current.page === pageNumber)
            savedPage.current.page = null;
          console.warn("[pdfs] 记录阅读位置失败", error);
        });
    },
    [commands, pdf.id, syncReadingStatus, undoStatus, invalidateLibrary, isCurrentConnection]
  );

  const previousPageCount = useRef(pdf.pageCount ?? null);
  useEffect(() => {
    const wasUnknown = previousPageCount.current === null;
    const pageCount = pdf.pageCount ?? null;
    const lastPage = savedPage.current.page;
    previousPageCount.current = pageCount;
    if (
      wasUnknown &&
      pageCount !== null &&
      pageCount > 1 &&
      lastPage !== null &&
      lastPage >= pageCount
    )
      void persistPage(lastPage);
  }, [pdf.pageCount, persistPage]);

  const flushPosition = useCallback(() => {
    const pending = pendingPosition.current;
    if (pending && (pending.database !== database || pending.connectionId !== connectionId)) return;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    pendingPosition.current = null;
    if (!pending || !isCurrentConnection()) return;
    const { position } = pending;
    useReadingPositions.getState().save(pdf.id, position);
    if (position.page === savedPage.current.page) return;
    savedPage.current.page = position.page;
    syncLastPage(client, database, pdf.id, position.page, connectionId);
    void persistPage(position.page);
  }, [pdf.id, client, database, connectionId, persistPage, isCurrentConnection]);
  // 卸载或保活隐藏（effect 停驻）时立即写回
  useEffect(() => flushPosition, [flushPosition]);

  const onPositionChange = useCallback(
    (position: ReadingPosition) => {
      if (!isCurrentConnection()) return;
      pendingPosition.current = { database, connectionId, position };
      setCurrentPage(prev => (prev === position.page ? prev : position.page));
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(flushPosition, PAGE_SAVE_DELAY);
    },
    [database, connectionId, flushPosition, isCurrentConnection]
  );

  // 还没有缩略图（页数为空即从未生成）：文件就位后补一张
  const needsThumbnail = pdf.pageCount == null;
  useEffect(() => {
    if (!needsThumbnail || !file.resolvedPath) return;
    const filePath = file.resolvedPath;
    void commands
      .captureLibraryFiles()
      .then(async ({ context, commands: files }) => {
        await saveThumbnailFromBytes(pdf.id, await files.readBinaryFile(filePath), context);
        if (isCurrentConnection()) await invalidatePdfMeta(client, database);
      })
      .catch(error => console.warn("[pdfs] 补充缩略图失败", error));
  }, [commands, needsThumbnail, file.resolvedPath, pdf.id, client, database, isCurrentConnection]);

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
