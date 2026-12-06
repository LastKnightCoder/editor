/**
 * 阅读区 · 资料：按类型呈现——PDF（桌面端默认原件阅读与高亮标注，支持原件/文本切换）、
 * 音视频（带字幕跟读）、网页、图片、笔记（可编辑）、文档（转换后的文本）。
 * 原件 PDF 模式将「基于本篇生成」收进头部轻菜单，底部留给 PDF HUD；其余模式保留底部快捷生成栏。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  CornerUpLeft,
  ExternalLink,
  Highlighter,
  ListTree,
  MoreHorizontal,
  X,
} from "lucide-react";
import {
  Button,
  FadeScroll,
  IconButton,
  Menu,
  Popover,
  Segmented,
  Tooltip,
  cn,
  toast,
} from "@tau/ui";
import type { RegisteredPluginNotebookOutput } from "@/app/plugins/notebook-outputs";
import { addVLIndexTask } from "@/commands";
import type { OutlineHeader } from "@/components/ContentOutline";
import { StageHeader } from "@/components/StageHeader";
import { isElectron } from "@/electron";
import type { LeftTab } from "@/features/pdfs/reader/readerPrefs";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import type { GenerateAppKey } from "@/features/vibe-learning/outputs/registry";
import { useResourceStatus } from "@/hooks/useVibeLearningStatus";
import { useVideoProviders } from "@/hooks/useVideoProviders";
import { missingAsrAssets, openAsrAssets } from "@/services/prerequisites";
import {
  isOnlineVideoSourceType,
  type VLNote,
  type VLResource,
  type VLResourceCardSummary,
} from "@/types/vibe-learning";
import { defaultTranscriptionSelection } from "@/utils/transcription";
import { formatVLCitationTime, type VLCitationTarget } from "@/utils/vlCitation";
import type { NotebookChatQuote } from "../ChatPanel";
import {
  isAudioVideoType,
  isDocument,
  isInlineMediaType,
  openResourceExternally,
  resourceIcon,
} from "../resourceKinds";
import { extractTranscriptTimeMs } from "../search/notebookSearch";
import type { CitationJumpRequest, MarkdownReaderRef } from "./MarkdownReader";
import { GenerateMenuButton, QuickGenerateBar } from "./QuickGenerateBar";
import type { ReadingExcerptHandler } from "./readingExcerpt";
import { ResourceBriefCard } from "./ResourceBriefCard";
import { SelectionActionBar, type SelectionPillState } from "./SelectionActionBar";
import { useResourceOutline } from "./useResourceOutline";
import type { PdfStageLiveStatus } from "./viewers/PdfResourceViewer";
import { canUseNativePdfStage } from "./viewers/pdfResourceBridge";
import { ResourceViewerBody } from "./viewers/ResourceViewerBody";

const t = notebookTranslator.t;

const TYPE_LABEL: Record<string, string> = {
  pdf: "PDF",
  doc: "Word",
  docx: "Word",
  get ppt() {
    return t("kind.ppt");
  },
  get pptx() {
    return t("kind.ppt");
  },
  xls: "Excel",
  xlsx: "Excel",
  get txt() {
    return t("resource.text");
  },
  md: "Markdown",
  get audio() {
    return t("resource.audio");
  },
  get video() {
    return t("resource.video");
  },
  get image() {
    return t("resource.image");
  },
  get html() {
    return t("resource.web");
  },
  get other() {
    return t("resource.file");
  },
};

const SOURCE_LABEL: Record<string, string> = {
  get remote() {
    return t("resource.link");
  },
  get note() {
    return t("resource.fromNote");
  },
  get material() {
    return t("resource.fromExcerpt");
  },
};

/** 在线视频的来源名取自提供方插件，providers 为当前已启用的提供方。 */
function metaOf(
  resource: VLResource,
  providers: readonly { id: string; name: string }[],
  isNativePdf: boolean,
  pdfLiveStatus: PdfStageLiveStatus | null
) {
  if (isNativePdf) {
    const parts = ["PDF"];
    if (pdfLiveStatus) {
      parts.push(
        pdfLiveStatus.totalPages
          ? t("pdf.pageProgress", {
              page: pdfLiveStatus.currentPage,
              total: pdfLiveStatus.totalPages,
            })
          : t("pdf.pageLocation", { page: pdfLiveStatus.currentPage })
      );
      if (pdfLiveStatus.annotationCount > 0) {
        parts.push(t("pdf.annotationCount", { count: pdfLiveStatus.annotationCount }));
      }
    }
    return parts.join(" · ");
  }
  const source = resource.sourceType;
  const parts = [
    (source &&
      (SOURCE_LABEL[source] ??
        (isOnlineVideoSourceType(source)
          ? (providers.find(provider => provider.id === source)?.name ?? source)
          : undefined))) ||
      TYPE_LABEL[resource.resourceType],
  ];
  if (isDocument(resource)) parts.push(t("resource.converted"));
  return parts.filter(Boolean).join(" · ");
}

export interface JumpReturnNotice {
  title: string;
  onReturn: () => void;
  onDismiss: () => void;
}

interface ResourceStageProps {
  resource: VLResource;
  projectId: number;
  mainDbName: string;
  chatOpen: boolean;
  onToggleChat: () => void;
  onClose: () => void;
  onGenerate: (key: GenerateAppKey, resourceId: number) => void;
  onGenerateOutput: (output: RegisteredPluginNotebookOutput, resourceId: number) => void;
  jumpTarget?: CitationJumpRequest | null;
  returnNotice?: JumpReturnNotice | null;
  onAskQuote?: (quote: NotebookChatQuote) => void;
  /** Notebook 现有笔记列表（供划词摘录切换目标笔记） */
  notes?: VLNote[];
  /** 当前 Notebook 记忆的摘录目标笔记 ID */
  preferredExcerptNoteId?: number | null;
  /** 划词摘录为带 :vlref 角标的笔记引用块 */
  onExcerptQuote?: ReadingExcerptHandler;
  /** 该资料的轻量名片（供顶部可折叠导读卡渲染） */
  card?: VLResourceCardSummary;
  cardsReady?: boolean;
  /** 老资料尚无名片时打开索引与名片升级弹窗 */
  onOpenUpgrade?: () => void;
  /** 音视频点击时间轴目录分段时跳转到对应位置 */
  onJumpSection?: (target: VLCitationTarget) => void;
  /** 原件 PDF 实时状态上报（页码 / 标注摘要），供 Notebook 对话上下文消费 */
  onPdfStatusChange?: (status: PdfStageLiveStatus | null) => void;
  /** 存量老 PDF 惰性绑定 pdfId 后通知宿主刷新资料列表 */
  onResourceLinked?: () => void;
}

export function ResourceStage(props: ResourceStageProps) {
  useNotebookI18n();
  const {
    resource,
    projectId,
    mainDbName,
    jumpTarget,
    returnNotice,
    onAskQuote,
    notes = [],
    preferredExcerptNoteId = null,
    onExcerptQuote,
    card,
    cardsReady = false,
    onOpenUpgrade,
    onJumpSection,
    onPdfStatusChange,
    onResourceLinked,
  } = props;
  const Icon = resourceIcon(resource);
  const { providers } = useVideoProviders();
  const { status, failure, refresh } = useResourceStatus(resource, mainDbName);
  const [retrying, setRetrying] = useState(false);
  const [docHeaders, setDocHeaders] = useState<OutlineHeader[]>([]);
  const [tocOpen, setTocOpen] = useState(false);
  const handleDocHeadersChange = useCallback((next: OutlineHeader[]) => {
    setDocHeaders(next);
  }, []);

  const supportsNativePdf = canUseNativePdfStage(resource, isElectron);
  const [pdfViewMode, setPdfViewMode] = useState<"pdf" | "markdown">("pdf");
  const [pdfLeftOpen, setPdfLeftOpen] = useState(false);
  const [pdfLeftTabRequest, setPdfLeftTabRequest] = useState<{
    tab: LeftTab;
    nonce: number;
  } | null>(null);
  const [pdfBriefOpen, setPdfBriefOpen] = useState(false);
  const [pdfLiveStatus, setPdfLiveStatus] = useState<PdfStageLiveStatus | null>(null);
  const [pdfFallbackNotice, setPdfFallbackNotice] = useState<string | null>(null);

  const isNativePdfActive = supportsNativePdf && pdfViewMode === "pdf";
  const isMediaResource = isAudioVideoType(resource.resourceType);
  const { outline: mediaOutline } = useResourceOutline({
    mainDbName,
    projectId,
    resourceId: resource.id,
    enabled: isMediaResource && Boolean(resource.markdownPath),
  });
  const bodyHostRef = useRef<HTMLDivElement>(null);
  const markdownReaderRef = useRef<MarkdownReaderRef>(null);
  const [selectionPill, setSelectionPill] = useState<SelectionPillState | null>(null);
  const dismissSelection = useCallback(() => setSelectionPill(null), []);

  useEffect(() => {
    setSelectionPill(null);
    setTocOpen(false);
    setDocHeaders([]);
    setPdfViewMode("pdf");
    setPdfLeftOpen(false);
    setPdfLeftTabRequest(null);
    setPdfBriefOpen(false);
    setPdfLiveStatus(null);
    setPdfFallbackNotice(null);
  }, [resource.id]);

  // 显式带页码或标注 ID 的引用到达时，自动切回原件 PDF 视图定位
  useEffect(() => {
    if (!supportsNativePdf || !jumpTarget) return;
    if (
      (typeof jumpTarget.page === "number" && jumpTarget.page > 0) ||
      (typeof jumpTarget.annotationId === "number" && jumpTarget.annotationId > 0)
    ) {
      setPdfFallbackNotice(null);
      setPdfViewMode("pdf");
    }
  }, [supportsNativePdf, jumpTarget]);

  const handlePdfStatusChange = useCallback(
    (next: PdfStageLiveStatus | null) => {
      setPdfLiveStatus(next);
      onPdfStatusChange?.(next);
    },
    [onPdfStatusChange]
  );

  useEffect(() => {
    if (!isNativePdfActive) {
      setPdfLiveStatus(null);
      onPdfStatusChange?.(null);
    }
  }, [isNativePdfActive, onPdfStatusChange]);

  const handleSwitchToTextView = useCallback(
    (notice?: string) => {
      if (!resource.markdownPath) return;
      setPdfViewMode("markdown");
      setPdfFallbackNotice(notice ?? null);
    },
    [resource.markdownPath]
  );

  const handleTogglePdfDrawer = useCallback(() => {
    if (pdfLeftOpen) {
      setPdfLeftOpen(false);
      return;
    }
    const targetTab: LeftTab = pdfLiveStatus && pdfLiveStatus.annotationCount > 0 ? "anns" : "toc";
    setPdfLeftTabRequest({ tab: targetTab, nonce: Date.now() });
    setPdfLeftOpen(true);
  }, [pdfLeftOpen, pdfLiveStatus]);

  const handleBodyMouseUp = (event: React.MouseEvent) => {
    if (isNativePdfActive) return;
    if (
      event.target instanceof Element &&
      event.target.closest("button, input, textarea, video, audio, [role=button]")
    )
      return;
    if ((!onAskQuote && !onExcerptQuote) || !bodyHostRef.current) return;
    const selection = window.getSelection();
    const snapshot = markdownReaderRef.current?.getSelectionSnapshot();
    const rawText = (snapshot?.text ?? selection?.toString() ?? "").trim();
    if (!selection || selection.rangeCount === 0 || rawText.length < 2) {
      setSelectionPill(null);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!bodyHostRef.current.contains(range.commonAncestorContainer)) {
      setSelectionPill(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      setSelectionPill(null);
      return;
    }
    const timeMs = isMediaResource ? extractTranscriptTimeMs(rawText) : undefined;
    setSelectionPill({
      text: rawText,
      startLine: snapshot?.startLine,
      endLine: snapshot?.endLine,
      timeMs,
      x: rect.left + rect.width / 2,
      y: rect.top,
      bottom: rect.bottom,
    });
  };

  const retry = async () => {
    setRetrying(true);
    try {
      await addVLIndexTask({
        resourceId: resource.id,
        projectId,
        mainDbName,
        originalPath: resource.originalPath,
        resourceName: resource.name,
        markdownPath: resource.markdownPath || undefined,
        type: "full",
      });
      await refresh();
    } catch (error) {
      console.error("Reprocess resource failed:", error);
      toast.error(t("resource.queueFailed"));
    } finally {
      setRetrying(false);
    }
  };

  const canShowBrief =
    Boolean(card) || (cardsReady && status === "completed" && Boolean(resource.markdownPath));
  const briefCard =
    resource.markdownPath || isMediaResource ? (
      <ResourceBriefCard
        card={card}
        canGenerateCard={cardsReady && status === "completed" && Boolean(resource.markdownPath)}
        durationSec={resource.duration ?? undefined}
        onGenerateCard={onOpenUpgrade}
      />
    ) : null;

  const isMarkdownBody =
    !isNativePdfActive &&
    ((Boolean(jumpTarget) && Boolean(resource.markdownPath) && !isMediaResource) ||
      (resource.sourceType !== "note" &&
        !isInlineMediaType(resource.resourceType) &&
        !(status === "failed" && !resource.markdownPath)));

  const mediaSections =
    mediaOutline?.sections.filter(
      section =>
        typeof section.timeMs === "number" && Number.isFinite(section.timeMs) && section.timeMs >= 0
    ) ?? [];
  const hasToc = isNativePdfActive
    ? false
    : isMarkdownBody
      ? docHeaders.length > 0
      : isMediaResource && Boolean(onJumpSection) && mediaSections.length > 0;
  const minHeaderLevel = docHeaders.reduce((min, h) => Math.min(min, h.level), 6);

  const editableNotes = notes.filter(note => note.type === "note" && note.contentId > 0);
  const defaultExcerptTitle = t("excerpt.defaultNoteTitle");
  const resolvedExcerptNote =
    (typeof preferredExcerptNoteId === "number"
      ? editableNotes.find(note => note.id === preferredExcerptNoteId)
      : undefined) ?? editableNotes.find(note => note.title.trim() === defaultExcerptTitle.trim());
  const pdfExcerptActionLabel = t("excerpt.action", {
    title: resolvedExcerptNote?.title || defaultExcerptTitle,
  });
  const changePdfViewMode = (next: string) => {
    if (next !== "pdf" && next !== "markdown") return;
    if (next === "markdown" && !resource.markdownPath) return;
    setPdfFallbackNotice(null);
    setPdfViewMode(next);
  };

  return (
    <div className="@container/resource-stage flex h-full min-h-0 min-w-0 flex-col">
      <StageHeader
        icon={<Icon className="size-4" strokeWidth={1.75} />}
        title={resource.name}
        meta={
          supportsNativePdf ? (
            <span className="hidden @[850px]/resource-stage:inline">
              {metaOf(resource, providers, isNativePdfActive, pdfLiveStatus)}
            </span>
          ) : (
            metaOf(resource, providers, isNativePdfActive, pdfLiveStatus)
          )
        }
        chatOpen={props.chatOpen}
        onToggleChat={props.onToggleChat}
        onClose={props.onClose}
        actions={
          <>
            {supportsNativePdf && (
              <Segmented
                label={t("pdf.viewModeLabel")}
                size="sm"
                className="hidden shrink-0 @[640px]/resource-stage:inline-flex"
                value={pdfViewMode}
                onValueChange={changePdfViewMode}
              >
                <Segmented.Item value="pdf" label={t("pdf.modeOriginal")} />
                <Segmented.Item
                  value="markdown"
                  label={t("pdf.modeText")}
                  disabled={!resource.markdownPath}
                />
              </Segmented>
            )}
            {isNativePdfActive && resource.markdownPath && (
              <GenerateMenuButton
                onGenerate={key => props.onGenerate(key, resource.id)}
                onGenerateOutput={output => props.onGenerateOutput(output, resource.id)}
              />
            )}
            {isNativePdfActive && (
              <Tooltip content={t("pdf.toggleAnnotations")} placement="bottom">
                <button
                  type="button"
                  aria-label={t("pdf.toggleAnnotations")}
                  aria-pressed={pdfLeftOpen}
                  onClick={handleTogglePdfDrawer}
                  className={cn(
                    "text-tau-sm ease-tau-out inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2 font-medium transition-colors duration-[150ms]",
                    pdfLeftOpen
                      ? "bg-selected text-accent-text"
                      : "text-ink-2 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <Highlighter className="size-3.5" strokeWidth={1.75} />
                  <span className="hidden tabular-nums @[640px]/resource-stage:inline">
                    {pdfLiveStatus && pdfLiveStatus.annotationCount > 0
                      ? t("pdf.annotationsShort", { count: pdfLiveStatus.annotationCount })
                      : t("pdf.drawerShort")}
                  </span>
                </button>
              </Tooltip>
            )}
            {supportsNativePdf && (
              <Menu
                align="end"
                trigger={
                  <IconButton aria-label={t("common.more")}>
                    <MoreHorizontal className="size-4" strokeWidth={1.75} />
                  </IconButton>
                }
              >
                <Menu.RadioGroup value={pdfViewMode} onValueChange={changePdfViewMode}>
                  <Menu.RadioItem value="pdf">{t("pdf.modeOriginal")}</Menu.RadioItem>
                  <Menu.RadioItem value="markdown" disabled={!resource.markdownPath}>
                    {t("pdf.modeText")}
                  </Menu.RadioItem>
                </Menu.RadioGroup>
                {isNativePdfActive && canShowBrief && (
                  <Menu.CheckboxItem
                    checked={pdfBriefOpen}
                    onCheckedChange={setPdfBriefOpen}
                    icon={<BookOpen className="size-4" strokeWidth={1.75} />}
                  >
                    {t("pdf.toggleBrief")}
                  </Menu.CheckboxItem>
                )}
                <Menu.Item
                  icon={<ExternalLink className="size-4" strokeWidth={1.75} />}
                  onSelect={() => void openResourceExternally(resource)}
                >
                  {t("resource.openOriginal")}
                </Menu.Item>
              </Menu>
            )}
            {hasToc && (
              <Popover
                open={tocOpen}
                onOpenChange={setTocOpen}
                placement="bottom-end"
                arrow={false}
                trigger={
                  <IconButton
                    aria-label={isMediaResource ? t("toc.timelineTitle") : t("toc.title")}
                    title={isMediaResource ? t("toc.timelineTitle") : t("toc.title")}
                  >
                    <ListTree className="size-4" strokeWidth={1.75} />
                  </IconButton>
                }
              >
                <div className="flex max-h-[360px] w-[272px] flex-col p-1.5">
                  <div className="text-tau-micro text-ink-3 flex shrink-0 items-center justify-between px-2 pt-1 pb-1.5">
                    <span className="font-medium">
                      {isMediaResource ? t("toc.timelineTitle") : t("toc.title")}
                    </span>
                    <span className="tabular-nums">
                      {isMediaResource ? mediaSections.length : docHeaders.length}
                    </span>
                  </div>
                  <FadeScroll className="min-h-0 flex-1">
                    {isMediaResource ? (
                      <div className="flex flex-col gap-0.5 pr-1">
                        {mediaSections.map((section, idx) => (
                          <button
                            key={`${section.startLine}-${idx}`}
                            type="button"
                            onClick={() => {
                              onJumpSection?.({
                                databaseName: mainDbName,
                                projectId,
                                resourceId: resource.id,
                                resourceName: resource.name,
                                startLine: section.startLine,
                                endLine: section.endLine,
                                startOffset: section.startOffset,
                                endOffset: section.endOffset,
                                timeMs: section.timeMs,
                                previewText: section.title,
                              });
                              setTocOpen(false);
                            }}
                            className="hover:bg-hover text-tau-sm text-ink-2 hover:text-ink-1 flex w-full cursor-pointer items-start gap-2 rounded-[6px] px-2 py-1.5 text-left transition-colors"
                          >
                            {typeof section.timeMs === "number" && (
                              <span className="bg-accent-soft text-accent-text mt-0.5 shrink-0 rounded px-1 py-px font-mono text-[11px] tabular-nums">
                                {formatVLCitationTime(section.timeMs)}
                              </span>
                            )}
                            <span className="line-clamp-2 min-w-0 flex-1">{section.title}</span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-0.5 pr-1">
                        {docHeaders.map((header, idx) => (
                          <button
                            key={header.id}
                            type="button"
                            onClick={() => {
                              markdownReaderRef.current?.scrollToHeading(idx);
                              setTocOpen(false);
                            }}
                            style={{
                              paddingLeft: `${8 + Math.max(0, header.level - minHeaderLevel) * 12}px`,
                            }}
                            className="hover:bg-hover text-tau-sm text-ink-2 hover:text-ink-1 w-full cursor-pointer truncate rounded-[6px] py-1 pr-2 text-left transition-colors"
                          >
                            {header.title}
                          </button>
                        ))}
                      </div>
                    )}
                  </FadeScroll>
                </div>
              </Popover>
            )}
            {isDocument(resource) && !supportsNativePdf && (
              <Tooltip content={t("resource.openOriginal")} placement="bottom">
                <IconButton
                  aria-label={t("resource.openOriginal")}
                  onClick={() => void openResourceExternally(resource)}
                >
                  <ExternalLink className="size-4" strokeWidth={1.75} />
                </IconButton>
              </Tooltip>
            )}
          </>
        }
      />

      {returnNotice && (
        <div className="border-line-2 bg-hover/50 text-tau-micro text-ink-2 flex shrink-0 items-center gap-2 border-b px-4 py-1.5">
          <CornerUpLeft className="text-accent-text size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="shrink-0">{t("citation.jumped")}</span>
          <button
            type="button"
            onClick={returnNotice.onReturn}
            className="text-accent-text hover:bg-accent-soft min-w-0 cursor-pointer truncate rounded-[5px] px-1.5 py-0.5 font-medium transition-colors"
          >
            {t("citation.returnTo", { title: returnNotice.title })}
          </button>
          <span className="flex-1" />
          <IconButton
            aria-label={t("citation.dismissReturn")}
            title={t("citation.dismissReturn")}
            onClick={returnNotice.onDismiss}
            className="size-5 shrink-0"
          >
            <X className="size-3" strokeWidth={1.75} />
          </IconButton>
        </div>
      )}

      {pdfFallbackNotice && !isNativePdfActive && supportsNativePdf && (
        <div className="border-line-2 bg-accent-soft/45 text-tau-micro text-accent-text flex shrink-0 items-center gap-2 border-b px-4 py-1.5">
          <span className="min-w-0 flex-1 truncate">{pdfFallbackNotice}</span>
          <button
            type="button"
            onClick={() => {
              setPdfFallbackNotice(null);
              setPdfViewMode("pdf");
            }}
            className="hover:bg-accent-soft shrink-0 cursor-pointer rounded-[5px] px-1.5 py-0.5 font-medium transition-colors"
          >
            {t("pdf.backToOriginal")}
          </button>
          <IconButton
            aria-label={t("citation.dismissReturn")}
            onClick={() => setPdfFallbackNotice(null)}
            className="size-5 shrink-0"
          >
            <X className="size-3" strokeWidth={1.75} />
          </IconButton>
        </div>
      )}

      {status === "failed" && (
        <div role="alert" className="text-danger mx-4 mb-3 flex flex-wrap items-center gap-3">
          <p className="text-tau-meta min-w-0 flex-1 break-words">
            {failure?.error || t("resource.processingFailed")}
          </p>
          {failure?.needsAssets && (
            <Button
              size="sm"
              variant="secondary"
              onClick={async () =>
                openAsrAssets(await missingAsrAssets(defaultTranscriptionSelection()))
              }
            >
              {t("resource.downloadTranscription")}
            </Button>
          )}
          <Button size="sm" variant="secondary" loading={retrying} onClick={() => void retry()}>
            {t("common.retry")}
          </Button>
        </div>
      )}

      {isNativePdfActive && pdfBriefOpen && briefCard && (
        <div className="shrink-0 px-4 pt-2">{briefCard}</div>
      )}

      <div ref={bodyHostRef} onMouseUp={handleBodyMouseUp} className="flex min-h-0 flex-1 flex-col">
        <ResourceViewerBody
          resource={resource}
          projectId={projectId}
          mainDbName={mainDbName}
          status={status}
          jumpTarget={jumpTarget}
          briefCard={briefCard}
          isMarkdownBody={isMarkdownBody}
          isNativePdfActive={isNativePdfActive}
          pdfLeftOpen={pdfLeftOpen}
          onPdfLeftOpenChange={setPdfLeftOpen}
          pdfLeftTabRequest={pdfLeftTabRequest}
          pdfExcerptActionLabel={pdfExcerptActionLabel}
          onAskQuote={onAskQuote}
          onExcerptQuote={onExcerptQuote}
          onPdfStatusChange={handlePdfStatusChange}
          onSwitchToTextView={handleSwitchToTextView}
          onResourceLinked={onResourceLinked}
          markdownReaderRef={markdownReaderRef}
          onDocHeadersChange={handleDocHeadersChange}
        />
      </div>

      {!isNativePdfActive && (
        <SelectionActionBar
          selection={selectionPill}
          hostRef={bodyHostRef}
          resourceId={resource.id}
          resourceName={resource.name}
          notes={notes}
          preferredExcerptNoteId={preferredExcerptNoteId}
          onAskQuote={onAskQuote}
          onExcerptQuote={onExcerptQuote}
          onDismiss={dismissSelection}
        />
      )}

      {resource.markdownPath && !isNativePdfActive && (
        <QuickGenerateBar
          onGenerate={key => props.onGenerate(key, resource.id)}
          onGenerateOutput={output => props.onGenerateOutput(output, resource.id)}
        />
      )}
    </div>
  );
}
