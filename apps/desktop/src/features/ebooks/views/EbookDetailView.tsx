/**
 * 电子书阅读页：与 PdfDetailView 对称——顶栏面包屑（左面板开关 · 电子书 / 《书名》 · 状态胶囊）+ 阅读区，
 * AI 对话由壳层唯一 ChatDock 承载，通过 useActivePageChatContext 注入当前电子书上下文与章节/CFI 跳转回调。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileX, PanelLeft } from "lucide-react";
import { Button, IconButton, Loading, cn, toast } from "@tau/ui";
import { patchEbookMeta, recordEbookOpen, recordEbookProgress } from "@/commands";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { getDatabaseConnection } from "@/services/command-context";
import { useShellStore } from "@/app/shellStore";
import { useSidebarCollapsedWhile } from "@/app/useSidebarCollapsedWhile";
import { usePage, usePageBreadcrumb, usePageParams } from "@/page/PageProvider";
import {
  openChatSessionInDock,
  openChatWithQuote,
  useActivePageChatContext,
  type ActivePageChatContext,
  type EbookQuote,
  type PdfFollowUpContext,
} from "@/services/active-page-chat-context";
import { useAppContextProvider } from "@/hooks/useAppContextProvider";
import type { Ebook, EbookReadingStatus } from "@/types";
import type { EbookCitationTarget } from "@/utils/ebookCitation";
import type { AnnotationFilter } from "@/features/pdfs/reader/annotationModel";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";
import { useDatabaseReady } from "@/features/pdfs/queries";
import { ebookDisplayTitle, ebookText, useEbookI18n } from "../i18n";
import { buildEbookAnnotationsContextBlock } from "../model";
import {
  ebookDetailKey,
  ebookLibraryKey,
  invalidateEbookMeta,
  useEbookAnnotations,
  useEbookDetail,
  useEbookIndex,
} from "../queries";
import { EbookReaderMeta } from "../components/EbookReaderMeta";
import { useEbookReaderPrefs } from "../reader/readerPrefs";
import { useEbookFile } from "../reader/useEbookFile";
import { EbookReader, type EbookLocationSnapshot } from "../reader/EbookReader";

const PAGE_KEY = "ebook-detail";
const PROGRESS_SAVE_DELAY = 1500;
const READER_COMMANDS = { patchEbookMeta, recordEbookOpen, recordEbookProgress };

export function EbookDetailView() {
  usePdfI18n();
  useEbookI18n();

  const { bookId, annotation } = usePageParams<{ bookId: number; annotation?: number }>();
  const { navigator } = usePage();
  const { book, loading } = useEbookDetail(bookId);
  const title = book ? ebookDisplayTitle(book) : null;
  const leftOpen = useEbookReaderPrefs(s => s.leftOpen);
  const toggleLeft = useEbookReaderPrefs(s => s.toggleLeft);
  const [resplitNonce, setResplitNonce] = useState(0);
  useSidebarCollapsedWhile(true);

  const breadcrumb = useMemo(
    () => (
      <span className="text-tau-meta flex min-w-0 items-center gap-1.5">
        {book && (
          <IconButton
            title={leftOpen ? pdfText("reader.hideLeft") : pdfText("reader.showLeft")}
            aria-label={pdfText("reader.leftPanel")}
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
        {book && (
          <EbookReaderMeta
            key={book.id}
            book={book}
            onResplit={book.format === "txt" ? () => setResplitNonce(n => n + 1) : undefined}
          />
        )}
      </span>
    ),
    [navigator, title, book, leftOpen, toggleLeft]
  );
  usePageBreadcrumb(PAGE_KEY, breadcrumb);

  if (loading) return <Loading />;

  return (
    <div className="flex h-full min-h-0 w-full flex-col px-4 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg flex min-h-0 flex-1 overflow-hidden">
        {book ? (
          <EbookReaderPage
            book={book}
            annotationId={annotation ?? null}
            resplitNonce={resplitNonce}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-center">
            <FileX className="text-ink-3 size-7" strokeWidth={1.5} />
            <p className="text-ink-1 text-[15px] font-semibold">{ebookText("reader.deleted")}</p>
            <p className="text-tau-meta text-ink-2">{ebookText("reader.deletedHint")}</p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => navigator.push("pdfs", {})}
            >
              {ebookText("reader.backToList")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function EbookReaderPage({
  book,
  annotationId,
  resplitNonce,
}: {
  book: Ebook;
  annotationId: number | null;
  resplitNonce: number;
}) {
  usePdfI18n();
  useEbookI18n();

  const { chatId, chapter, cfi } = usePageParams<{
    chatId?: string;
    chapter?: number;
    cfi?: string;
  }>();
  const { navigator } = usePage();
  const client = useQueryClient();
  const { database } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(READER_COMMANDS, database);
  const file = useEbookFile(book);
  const index = useEbookIndex(book, file.resolvedPath);
  const { annotations } = useEbookAnnotations(book.id);
  const title = ebookDisplayTitle(book);

  const statusRef = useRef<EbookReadingStatus>(book.readingStatus ?? "unread");
  statusRef.current = book.readingStatus ?? "unread";
  const statusRequest = useRef(0);
  const isCurrentConnection = useCallback(
    () => getDatabaseConnection(database)?.connectionId === connectionId,
    [database, connectionId]
  );

  const invalidateLibrary = useCallback(() => {
    if (isCurrentConnection())
      return client.invalidateQueries({ queryKey: ebookLibraryKey(database) });
  }, [client, database, isCurrentConnection]);

  const syncReadingStatus = useCallback(
    (next: EbookReadingStatus) => {
      if (!isCurrentConnection()) return;
      statusRef.current = next;
      client.setQueryData<Ebook | null>(ebookDetailKey(database, book.id, connectionId), prev =>
        prev ? { ...prev, readingStatus: next } : prev
      );
      void invalidateLibrary();
    },
    [client, database, book.id, connectionId, invalidateLibrary, isCurrentConnection]
  );

  const undoStatus = useCallback(
    (previous: EbookReadingStatus) => {
      const request = ++statusRequest.current;
      void commands
        .patchEbookMeta(book.id, { readingStatus: previous })
        .then(() => {
          if (request !== statusRequest.current || !isCurrentConnection()) return;
          syncReadingStatus(previous);
          return invalidateEbookMeta(client, database);
        })
        .catch(() => toast.error(pdfText("batch.failed")));
    },
    [commands, book.id, client, database, syncReadingStatus, isCurrentConnection]
  );

  useEffect(() => {
    const before = statusRef.current;
    const request = ++statusRequest.current;
    void commands
      .recordEbookOpen(book.id)
      .then(next => {
        if (request !== statusRequest.current || !isCurrentConnection()) return;
        if (next && next !== before) {
          syncReadingStatus(next);
          if (before === "unread" && next === "reading") {
            toast.success(ebookText("reader.autoReading"), {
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
      .catch(error => console.warn("[ebooks] 记录打开状态失败", error));
  }, [commands, book.id, syncReadingStatus, undoStatus, invalidateLibrary, isCurrentConnection]);

  const [jumpTarget, setJumpTarget] = useState<EbookCitationTarget | null>(null);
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
    if (!chatId && !cfi && chapter == null) return;
    const intent = JSON.stringify([chatId, chapter, cfi]);
    if (routeIntent.current === intent) return;
    routeIntent.current = intent;
    if (chatId) openChatSessionInDock(chatId, database);
    if (cfi || (typeof chapter === "number" && chapter >= 0)) {
      setJumpTarget({ bookId: book.id, chapterIndex: chapter, cfi });
    }
    navigator.push("ebook-detail", { bookId: book.id, annotation: annotationId ?? undefined });
  }, [chatId, chapter, cfi, book.id, annotationId, navigator, database]);

  useEffect(() => {
    if (!chatId && !cfi && chapter == null) routeIntent.current = null;
  }, [chatId, chapter, cfi]);

  const [currentLoc, setCurrentLoc] = useState<EbookLocationSnapshot>({
    cfi: book.lastCfi ?? "",
    chapterTitle: book.lastChapterTitle ?? "",
    spineIndex: 0,
    progress: book.progress ?? 0,
    chapterCount: book.chapterCount ?? 0,
    atEnd: false,
    linearChapterCount: 0,
    href: null,
  });

  useAppContextProvider("ebook-detail", "电子书阅读", () => ({
    bookId: book.id,
    format: book.format,
    title,
    author: book.author ?? null,
    fileName: book.fileName,
    chapterIndex: currentLoc.spineIndex,
    chapterTitle: currentLoc.chapterTitle || null,
    cfi: currentLoc.cfi || null,
    progress: currentLoc.progress,
    chapterCount: currentLoc.chapterCount || book.chapterCount || null,
    readingStatus: book.readingStatus ?? "unread",
    tags: book.tags ?? [],
  }));

  const bookVersionRef = useRef(book.updateTime);
  bookVersionRef.current = book.updateTime;
  const pendingLoc = useRef<EbookLocationSnapshot | null>(null);
  const saveTimer = useRef<number | null>(null);

  const flushProgress = useCallback(() => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const loc = pendingLoc.current;
    pendingLoc.current = null;
    if (!loc || !isCurrentConnection() || bookVersionRef.current !== book.updateTime) return;
    const before = statusRef.current;
    const request = ++statusRequest.current;
    void commands
      .recordEbookProgress({
        id: book.id,
        sourceUpdateTime: book.updateTime,
        cfi: loc.cfi || null,
        chapterTitle: loc.chapterTitle || null,
        progress: loc.progress,
        chapterCount: loc.chapterCount || null,
        atEnd: loc.atEnd,
        linearChapterCount: loc.linearChapterCount,
      })
      .then(next => {
        if (
          request !== statusRequest.current ||
          !isCurrentConnection() ||
          bookVersionRef.current !== book.updateTime
        )
          return;
        client.setQueryData<Ebook | null>(ebookDetailKey(database, book.id, connectionId), prev =>
          prev
            ? {
                ...prev,
                lastCfi: loc.cfi || prev.lastCfi,
                lastChapterTitle: loc.chapterTitle || prev.lastChapterTitle,
                progress: loc.progress,
                chapterCount: loc.chapterCount || prev.chapterCount,
                ...(next ? { readingStatus: next } : {}),
              }
            : prev
        );
        if (next && next !== before) {
          syncReadingStatus(next);
          if (before === "reading" && next === "done") {
            toast.success(ebookText("reader.autoDone"), {
              action: { label: pdfText("action.undo"), onClick: () => undoStatus(before) },
            });
          }
        } else {
          void invalidateLibrary();
        }
      })
      .catch(error => console.warn("[ebooks] 保存阅读进度失败", error));
  }, [
    book.id,
    book.updateTime,
    connectionId,
    client,
    commands,
    database,
    invalidateLibrary,
    isCurrentConnection,
    syncReadingStatus,
    undoStatus,
  ]);

  useEffect(() => flushProgress, [flushProgress]);

  const onProgressChange = useCallback(
    (loc: EbookLocationSnapshot) => {
      setCurrentLoc(loc);
      pendingLoc.current = loc;
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(flushProgress, PROGRESS_SAVE_DELAY);
    },
    [flushProgress]
  );

  const chatOpen = useShellStore(s => s.assistView === "chat");

  const ensureChatIndex = useCallback(() => {
    if (!index.status || index.status.state === "pending" || index.status.state === "failed") {
      void index.ensure().catch(() => undefined);
    }
    return true;
  }, [index]);

  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;

  const pageChatContext = useMemo<ActivePageChatContext>(() => {
    const statusHint =
      index.preparing || index.status?.state === "building" || index.status?.state === "pending"
        ? { state: "building" as const, label: pdfText("index.building") }
        : index.status?.state === "failed"
          ? { state: "failed" as const, label: pdfText("index.failed") }
          : null;
    const pct = Math.round(Math.max(0, Math.min(1, currentLoc.progress)) * 100);

    return {
      pageKey: PAGE_KEY,
      databaseName: database,
      entityKey: `ebook:${book.id}`,
      lineageNode: { kind: "ebook", id: book.id },
      kind: "ebook",
      entityId: book.id,
      title,
      badgeLabel: currentLoc.chapterTitle
        ? `${title} · ${currentLoc.chapterTitle}`
        : `${title} · ${pct}%`,
      beforeSend: ensureChatIndex,
      buildTurnContext: ({ includeAnnotations, annotationScope }) => {
        const lines = [
          `<active_ebook id="${book.id}" format="${book.format}" title="${title}" chapterIndex="${currentLoc.spineIndex}" chapterTitle="${currentLoc.chapterTitle}" progress="${pct}%" totalChapters="${currentLoc.chapterCount || book.chapterCount || ""}" indexState="${index.status?.state ?? "unknown"}" />`,
          `用户当前正在阅读电子书《${title}》（bookId=${book.id}，当前第 ${currentLoc.spineIndex + 1} 章${currentLoc.chapterTitle ? `「${currentLoc.chapterTitle}」` : ""}，进度 ${pct}%）。需要检索或读取本书内容时请使用 search_ebook / read_ebook_chapters / get_ebook_structure / get_ebook_annotations 工具并传入 bookId=${book.id}；引用原文证据时使用行内语法 :ebookref[章节名｜简短摘要]{bookId=${book.id} chapterIndex=X}。`,
        ];
        if (includeAnnotations) {
          const block = buildEbookAnnotationsContextBlock(
            annotationsRef.current,
            (annotationScope ?? "all") as AnnotationFilter
          ).block;
          if (block) lines.push(block);
        }
        return lines.join("\n\n");
      },
      pdfAnnotations: {
        totalCount: annotations.length,
        matchedCount: scope =>
          buildEbookAnnotationsContextBlock(annotationsRef.current, scope).includedCount,
      },
      statusHint,
      onNavigateEbookCitation: target => {
        setJumpTarget({ ...target });
        return true;
      },
      onNavigateEbookAnnotation: id => {
        if (!annotationsRef.current.some(record => record.id === id)) return false;
        setJumpAnnotationRequest({ id, nonce: Date.now() });
        return true;
      },
    };
  }, [
    database,
    book.id,
    book.format,
    book.chapterCount,
    title,
    currentLoc.spineIndex,
    currentLoc.chapterTitle,
    currentLoc.progress,
    currentLoc.chapterCount,
    index.preparing,
    index.status?.state,
    annotations.length,
    ensureChatIndex,
  ]);
  useActivePageChatContext(pageChatContext, true);

  const onAskAI = useCallback(
    (quote: EbookQuote, followUp?: PdfFollowUpContext) => {
      openChatWithQuote({ kind: "ebook", quote, followUp }, pageChatContext);
    },
    [pageChatContext]
  );

  return (
    <EbookReader
      book={book}
      file={file}
      index={index}
      initialCfi={cfi}
      jumpTarget={jumpTarget}
      jumpAnnotationRequest={jumpAnnotationRequest}
      onProgressChange={onProgressChange}
      onAskAI={onAskAI}
      resplitNonce={resplitNonce}
      onOpenChat={chatOpen ? undefined : () => useShellStore.getState().showAssist("chat")}
    />
  );
}
