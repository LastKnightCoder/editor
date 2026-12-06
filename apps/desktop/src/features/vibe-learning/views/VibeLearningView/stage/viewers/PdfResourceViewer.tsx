/**
 * Notebook 内的原件 PDF 阅读与高亮标注视图：
 * 复用 PDF 域的 EmbedPDF v3 阅读器与 pdf_annotations 数据层；
 * 对尚未绑定 pdfId 的存量 PDF 资料按内容 SHA-256 哈希惰性建档/去重并回写 source_meta_info。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useMemoizedFn } from "ahooks";
import { Button, Loading } from "@tau/ui";
import { getPdfById, importPdf, readBinaryFile, recordPdfPage, savePdfThumbnail } from "@/commands";
import { readVLResourceLines, updateVLResource } from "@/commands/vibe-learning";
import { ErrorState } from "@/components/ErrorState";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import { syncLastPage, usePdfLastPage } from "@/features/pdfs/lastPage";
import { sanitizePdfMetadata } from "@/features/pdfs/model";
import { invalidatePdfMeta, useDatabaseReady } from "@/features/pdfs/queries";
import { PdfReader } from "@/features/pdfs/reader/PdfReader";
import type {
  PdfEmbeddedExcerptPayload,
  PdfEmbeddedOptions,
  PdfTextSearchJump,
} from "@/features/pdfs/reader/ReaderLayout";
import type { PdfQuote } from "@/features/pdfs/reader/annotationModel";
import { usePdfAnnotationList } from "@/features/pdfs/reader/data";
import { pdfSourceFingerprint } from "@/features/pdfs/reader/nativeAnnotationSource";
import { buildAnnotationsContextBlock } from "@/features/pdfs/reader/pdfQuickAi";
import type { LeftTab } from "@/features/pdfs/reader/readerPrefs";
import {
  initialReadingPosition,
  useReadingPositions,
  type ReadingPosition,
} from "@/features/pdfs/reader/readingPosition";
import { inspectPdfForImport } from "@/features/pdfs/thumbnails";
import { useDatabaseCommands, useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import { bindDatabaseCommands } from "@/services/command-context";
import { captureLibraryFiles } from "@/services/library-files";
import { isMaterialActionActive, type MaterialActionScope } from "@/services/material-action-scope";
import type { Pdf } from "@/types";
import type { VLResource } from "@/types/vibe-learning";
import { resolveLocalMediaPath } from "@/utils/localMediaPath";
import type { PdfCitationTarget } from "@/utils/pdfCitation";
import { remoteResourceToLocal } from "@/utils/resouce";
import type { NotebookChatQuote } from "../../ChatPanel";
import type { CitationJumpRequest } from "../MarkdownReader";
import type { ReadingExcerptHandler } from "../readingExcerpt";
import {
  extractPdfSearchSnippet,
  parsePdfResourceMeta,
  resolvePdfCitationJump,
  serializePdfResourceMeta,
} from "./pdfResourceBridge";

const t = notebookTranslator.t;
const PAGE_SAVE_DELAY = 500;
const READER_COMMANDS = { recordPdfPage, readVLResourceLines };
const EMBEDDED_OPTIONS: PdfEmbeddedOptions = {
  defaultLeftOpen: false,
  hideRelatedAndDock: true,
  defaultMarginOpen: false,
};

/** 避免 StrictMode 双挂或快速切回时重复触发同一份老 PDF 的惰性建档 */
const inFlightResolutions = new Map<string, Promise<{ pdf: Pdf; linked: boolean }>>();

export interface PdfStageLiveStatus {
  pdfId: number;
  currentPage: number;
  totalPages: number | null;
  annotationCount: number;
  annotationsBlock: string;
}

interface PdfResourceViewerProps {
  resource: VLResource;
  projectId: number;
  mainDbName: string;
  jumpTarget?: CitationJumpRequest | null;
  leftOpen: boolean;
  onLeftOpenChange: (open: boolean) => void;
  leftTabRequest?: { tab: LeftTab; nonce: number } | null;
  excerptActionLabel?: string;
  onAskQuote?: (quote: NotebookChatQuote) => void;
  onExcerptQuote?: ReadingExcerptHandler;
  onStatusChange?: (status: PdfStageLiveStatus | null) => void;
  onSwitchToTextView?: (notice?: string) => void;
  onResourceLinked?: () => void;
}

async function resolveOrLinkPdf(
  resource: Pick<VLResource, "id" | "name" | "originalPath" | "sourceMetaInfo">,
  mainDbName: string,
  connectionId: string | undefined
): Promise<{ pdf: Pdf; linked: boolean }> {
  const scope = { databaseName: mainDbName, connectionId };
  const commands = bindDatabaseCommands({ getPdfById, updateVLResource }, scope);

  const meta = parsePdfResourceMeta(resource.sourceMetaInfo);
  if (meta?.pdfId) {
    try {
      const existing = await commands.getPdfById(meta.pdfId);
      if (existing) return { pdf: existing, linked: false };
    } catch {
      // 原 PDF 库条目可能已被删除，回退到按原文件重新绑定
    }
  }

  const isRemote = /^https?:\/\//i.test(resource.originalPath);
  const { context } = await bindDatabaseCommands(
    { captureLibraryFiles },
    scope
  ).captureLibraryFiles();
  const bound = bindDatabaseCommands(
    { importPdf, savePdfThumbnail, readBinaryFile, updateVLResource },
    context
  );
  const resolvedPath = isRemote
    ? await remoteResourceToLocal(resource.originalPath, undefined, context)
    : await resolveLocalMediaPath(resource.originalPath, context);
  const rawBytes = await bound.readBinaryFile(resolvedPath);
  const bytes = rawBytes.slice();
  const contentHash = await pdfSourceFingerprint(bytes);
  const inspected = await inspectPdfForImport(bytes).catch(() => ({
    metadata: {},
    image: null,
    pageCount: null,
  }));
  const embedded = sanitizePdfMetadata(inspected.metadata, resource.name);

  const { pdf, created } = await bound.importPdf({
    fileName: resource.name,
    filePath: isRemote ? "" : resource.originalPath,
    isLocal: !isRemote,
    remoteUrl: isRemote ? resource.originalPath : "",
    tags: [],
    category: "",
    title: embedded.title,
    author: embedded.author,
    contentHash,
  });

  if (created && inspected.image && inspected.pageCount != null) {
    void bound.savePdfThumbnail(pdf.id, inspected.image, inspected.pageCount).catch(error => {
      console.warn(`[notebook-pdf] 保存缩略图失败: pdfId=${pdf.id}`, error);
    });
  }

  try {
    const linked = await bound.updateVLResource({
      id: resource.id,
      sourceMetaInfo: serializePdfResourceMeta({ pdfId: pdf.id, linkedFrom: "lazy" }),
    });
    return { pdf, linked: Boolean(linked) };
  } catch (error) {
    console.warn(`[notebook-pdf] 回写 source_meta_info 失败: resourceId=${resource.id}`, error);
  }

  return { pdf, linked: false };
}

function LinkedPdfStage(props: PdfResourceViewerProps & { pdf: Pdf }) {
  const { page, ready, database, connectionId } = usePdfLastPage(props.pdf);
  if (!ready) return <Loading minHeight={0} className="min-w-0 flex-1" />;
  return (
    <LinkedPdfSession
      key={`${database}:${connectionId}:${props.pdf.id}`}
      {...props}
      lastPage={page}
    />
  );
}

function LinkedPdfSession({
  pdf,
  resource,
  projectId,
  mainDbName,
  jumpTarget,
  leftOpen,
  onLeftOpenChange,
  leftTabRequest,
  excerptActionLabel,
  onAskQuote,
  onExcerptQuote,
  onStatusChange,
  onSwitchToTextView,
  lastPage,
}: PdfResourceViewerProps & { pdf: Pdf; lastPage: number }) {
  useNotebookI18n();
  const client = useQueryClient();
  const { database } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(READER_COMMANDS, mainDbName);
  const isCurrentConnection = useCallback(
    () => isMaterialActionActive({ databaseName: mainDbName, connectionId }),
    [mainDbName, connectionId]
  );
  const rawAnnotations = usePdfAnnotationList(pdf.id);
  const annotationRecords = useMemo(() => rawAnnotations ?? [], [rawAnnotations]);

  const [initialPosition] = useState(() =>
    jumpTarget ? null : initialReadingPosition(pdf.id, lastPage)
  );
  const [currentPage, setCurrentPage] = useState<number>(initialPosition?.page ?? lastPage ?? 1);
  const [totalPages, setTotalPages] = useState<number | null>(pdf.pageCount ?? null);

  const pendingPosition = useRef<{
    connectionId: string | undefined;
    position: ReadingPosition;
  } | null>(null);
  const savedPage = useRef<{ connectionId: string | undefined; page: number | null }>({
    connectionId,
    page: lastPage,
  });
  if (savedPage.current.connectionId !== connectionId)
    savedPage.current = { connectionId, page: null };
  const saveTimer = useRef<number | null>(null);

  const flushPosition = useCallback(() => {
    const pending = pendingPosition.current;
    if (pending && pending.connectionId !== connectionId) return;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    pendingPosition.current = null;
    if (!pending || !isCurrentConnection()) return;
    const { position } = pending;
    useReadingPositions.getState().save(pdf.id, position);
    if (position.page === savedPage.current.page) return;
    savedPage.current.page = position.page;
    void commands
      .recordPdfPage(pdf.id, position.page)
      .then(status => {
        if (status && isCurrentConnection() && savedPage.current.page === position.page)
          syncLastPage(client, database, pdf.id, position.page, connectionId);
      })
      .catch(error => {
        if (isCurrentConnection() && savedPage.current.page === position.page)
          savedPage.current.page = null;
        console.warn("[notebook-pdf] 记录阅读位置失败", error);
      });
  }, [client, database, pdf.id, connectionId, commands, isCurrentConnection]);

  useEffect(() => flushPosition, [flushPosition]);

  const handlePositionChange = useCallback(
    (position: ReadingPosition) => {
      if (!isCurrentConnection()) return;
      setCurrentPage(position.page);
      pendingPosition.current = { connectionId, position };
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(flushPosition, PAGE_SAVE_DELAY);
    },
    [flushPosition, connectionId, isCurrentConnection]
  );

  const annotationsBlock = useMemo(
    () => buildAnnotationsContextBlock(annotationRecords, "all", { maxChars: 2_200 }).block,
    [annotationRecords]
  );

  useEffect(() => {
    onStatusChange?.({
      pdfId: pdf.id,
      currentPage,
      totalPages,
      annotationCount: annotationRecords.length,
      annotationsBlock,
    });
  }, [onStatusChange, pdf.id, currentPage, totalPages, annotationRecords.length, annotationsBlock]);

  useEffect(() => () => onStatusChange?.(null), [onStatusChange]);

  // 将 Notebook 的 :vlref 引用目标映射为 PDF 原件定位（标注 ID → 页码 → 全文搜索 → 自动回退文本视图）
  const [pdfJump, setPdfJump] = useState<{
    seq: number;
    target?: PdfCitationTarget;
    annotation?: { id: number; nonce: number };
    textSearch?: PdfTextSearchJump;
  } | null>(null);
  const handledJumpSeqRef = useRef<number>(0);
  const currentJumpSeqRef = useRef<number | undefined>(undefined);
  currentJumpSeqRef.current = jumpTarget?.seq;
  const annotationExists = jumpTarget?.annotationId
    ? rawAnnotations?.some(record => record.id === jumpTarget.annotationId)
    : false;
  const activeJump = pdfJump?.seq === jumpTarget?.seq ? pdfJump : null;
  const switchToText = useMemoizedFn((notice: string) => onSwitchToTextView?.(notice));

  useEffect(() => {
    if (!jumpTarget || jumpTarget.seq === handledJumpSeqRef.current) return;
    let cancelled = false;
    const isActive = () =>
      !cancelled && currentJumpSeqRef.current === jumpTarget.seq && isCurrentConnection();
    const triggerFallback = () => {
      if (!isActive()) return;
      handledJumpSeqRef.current = jumpTarget.seq;
      switchToText(t("pdf.citationFallbackNotice"));
    };
    const searchFor = (snippet: string) => {
      if (!isActive()) return;
      setPdfJump({
        seq: jumpTarget.seq,
        textSearch: {
          seq: jumpTarget.seq,
          snippet,
          onFound: () => {
            if (isActive()) handledJumpSeqRef.current = jumpTarget.seq;
          },
          onNotFound: triggerFallback,
        },
      });
    };
    const resolveJump = async () => {
      if (jumpTarget.annotationId && annotationExists === undefined) return;
      const resolved = resolvePdfCitationJump(jumpTarget, pdf.id, { annotationExists });
      if (resolved.kind === "annotation") {
        handledJumpSeqRef.current = jumpTarget.seq;
        setPdfJump({
          seq: jumpTarget.seq,
          annotation: { id: resolved.annotationId, nonce: jumpTarget.seq },
        });
        return;
      }
      if (resolved.kind === "page") {
        handledJumpSeqRef.current = jumpTarget.seq;
        setPdfJump({ seq: jumpTarget.seq, target: resolved.target });
        return;
      }
      if (resolved.kind === "search") {
        searchFor(resolved.snippet);
        return;
      }
      if (!jumpTarget.startLine || jumpTarget.startLine < 1) {
        triggerFallback();
        return;
      }
      const result = await commands.readVLResourceLines({
        resourceId: resource.id,
        projectId,
        mainDbName,
        startLine: jumpTarget.startLine,
        endLine: jumpTarget.endLine ?? jumpTarget.startLine + 3,
      });
      if (!isActive()) return;
      const snippet = extractPdfSearchSnippet(result.content);
      if (snippet.length >= 6) searchFor(snippet);
      else triggerFallback();
    };
    setPdfJump(null);
    void resolveJump().catch(triggerFallback);
    return () => {
      cancelled = true;
    };
  }, [
    jumpTarget,
    pdf.id,
    resource.id,
    projectId,
    mainDbName,
    annotationExists,
    commands,
    isCurrentConnection,
    switchToText,
  ]);

  const handleAskAI = useMemoizedFn(
    (quote: PdfQuote, followUp?: { actionLabel: string; answer: string }) => {
      if (!onAskQuote) return;
      const bodyText = followUp?.answer.trim()
        ? [quote.text, `[${followUp.actionLabel}]`, followUp.answer.trim()]
            .filter(Boolean)
            .join("\n\n")
        : quote.text;
      onAskQuote({
        resourceId: resource.id,
        sourceName: resource.name,
        locationLabel: t("pdf.pageLocation", { page: quote.pageNumber }),
        text: bodyText.slice(0, 1200),
        imageUrl: quote.imageUrl,
      });
    }
  );

  const handleExcerpt = useMemoizedFn(
    async (payload: PdfEmbeddedExcerptPayload, scope: MaterialActionScope): Promise<boolean> => {
      if (!onExcerptQuote || !isMaterialActionActive(scope)) return false;
      const saved = await onExcerptQuote(
        {
          resourceId: resource.id,
          resourceName: resource.name,
          text: payload.text,
          note: payload.note,
          imageUrl: payload.imageUrl,
          page: payload.pageNumber,
          annotationId: payload.annotationId,
        },
        { kind: "default" },
        scope
      );
      return Boolean(saved);
    }
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <PdfReader
        key={pdf.id}
        pdf={pdf}
        fallbackPath={resource.originalPath}
        embedded={EMBEDDED_OPTIONS}
        initialPosition={initialPosition}
        jumpTarget={activeJump?.target ?? null}
        jumpAnnotationId={activeJump?.annotation ?? null}
        jumpTextFallback={activeJump?.textSearch ?? null}
        onPositionChange={handlePositionChange}
        onPageCountChange={setTotalPages}
        leftOpenControlled={leftOpen}
        onLeftOpenChange={onLeftOpenChange}
        leftTabRequest={leftTabRequest}
        onAskAI={onAskQuote ? handleAskAI : undefined}
        excerptActionLabel={onExcerptQuote ? excerptActionLabel : undefined}
        onExcerpt={onExcerptQuote ? handleExcerpt : undefined}
      />
    </div>
  );
}

export function PdfResourceViewer(props: PdfResourceViewerProps) {
  useNotebookI18n();
  const { resource, mainDbName, onSwitchToTextView, onResourceLinked, onStatusChange } = props;
  const client = useQueryClient();
  const [pdf, setPdf] = useState<Pdf | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [retrySeq, setRetrySeq] = useState(0);
  const connectionId = useDatabaseConnectionId(mainDbName);

  const handleLinked = useMemoizedFn(() => {
    void invalidatePdfMeta(client, mainDbName);
    onResourceLinked?.();
  });

  const { id: resourceId, name: resourceName, originalPath, sourceMetaInfo } = resource;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPdf(null);
    onStatusChange?.(null);

    const isActive = () =>
      !cancelled && isMaterialActionActive({ databaseName: mainDbName, connectionId });
    const dedupKey = JSON.stringify([
      mainDbName,
      connectionId,
      resourceId,
      originalPath,
      sourceMetaInfo,
    ]);
    let pending = inFlightResolutions.get(dedupKey);
    if (!pending) {
      pending = resolveOrLinkPdf(
        { id: resourceId, name: resourceName, originalPath, sourceMetaInfo },
        mainDbName,
        connectionId
      ).finally(() => {
        if (inFlightResolutions.get(dedupKey) === pending) {
          inFlightResolutions.delete(dedupKey);
        }
      });
      inFlightResolutions.set(dedupKey, pending);
    }

    void pending
      .then(({ pdf: resolved, linked }) => {
        if (!isActive()) return;
        setPdf(resolved);
        if (linked) handleLinked();
      })
      .catch(err => {
        if (isActive()) {
          console.error("[notebook-pdf] 原件加载/绑定失败:", err);
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      })
      .finally(() => {
        if (isActive()) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    resourceId,
    originalPath,
    sourceMetaInfo,
    resourceName,
    mainDbName,
    connectionId,
    retrySeq,
    handleLinked,
    onStatusChange,
  ]);

  if (loading) {
    return <Loading minHeight={0} className="min-w-0 flex-1" />;
  }

  if (error || !pdf) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 px-6">
        <ErrorState
          size="page"
          error={error ?? undefined}
          title={t("pdf.loadFailed")}
          description={t("pdf.loadFailedHint")}
          className="max-w-[440px]"
        />
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setRetrySeq(seq => seq + 1)}>
            {t("common.retry")}
          </Button>
          {resource.markdownPath && onSwitchToTextView && (
            <Button size="sm" variant="primary" onClick={() => onSwitchToTextView()}>
              {t("pdf.switchToText")}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return <LinkedPdfStage {...props} pdf={pdf} />;
}
