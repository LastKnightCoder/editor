import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
/**
 * 阅读区 · 资料：按类型呈现——音视频（带字幕跟读）、网页、图片、笔记（可编辑）、
 * 文档（转换后的文本）。底部一行「基于这份资料」直接起生成，只预选当前这份。
 */

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  CornerUpLeft,
  ExternalLink,
  ListTree,
  Loader2,
  MoreHorizontal,
  Plus,
  Quote,
  Sparkles,
  X,
} from "lucide-react";
import type { Descendant } from "slate";
import { Button, IconButton, Menu, Popover, Tooltip, toast } from "@tau/ui";

import Editor from "@/components/ContentEditor";
import { ErrorBoundary } from "@tau/ui";
import LocalImage from "@/components/LocalImage";
import { FadeScroll } from "@tau/ui";
import { addVLIndexTask, getContentById } from "@/commands";
import { useResourceStatus } from "@/hooks/useVibeLearningStatus";
import { missingAsrAssets, openAsrAssets } from "@/services/prerequisites";
import { defaultTranscriptionSelection } from "@/utils/transcription";
import {
  isOnlineVideoSourceType,
  type NoteSourceMeta,
  type VLNote,
  type VLResource,
  type VLResourceCardSummary,
} from "@/types/vibe-learning";
import { formatVLCitationTime, type VLCitationTarget } from "@/utils/vlCitation";
import type { OutlineHeader } from "@/components/ContentOutline";
import { ResourceBriefCard } from "./ResourceBriefCard";
import { useResourceOutline } from "./useResourceOutline";
import { useVideoProviders } from "@/hooks/useVideoProviders";

import VideoPreview from "../ResourcePreview/VideoPreview";
import AudioPreview from "../ResourcePreview/AudioPreview";
import HtmlPreview from "../ResourcePreview/HtmlPreview";
import { GENERATE_APPS, type GenerateAppKey } from "../appMeta";
import {
  notebookOutputIcon,
  useNotebookOutputs,
  type RegisteredPluginNotebookOutput,
} from "@/app/plugins/notebook-outputs";
import { isDocument, openResourceExternally, resourceIcon } from "../resourceKinds";
import { MarkdownReader, type CitationJumpRequest, type MarkdownReaderRef } from "./MarkdownReader";
import type { ExcerptTargetOption, ReadingExcerptPayload } from "./readingExcerpt";
import { extractTranscriptTimeMs } from "../search/notebookSearch";
import type { NotebookChatQuote } from "../ChatPanel";
import { StageHeader } from "@/components/StageHeader";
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
function metaOf(resource: VLResource, providers: readonly { id: string; name: string }[]) {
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

/** 快捷生成：前 4 个常用应用直接给按钮，其余收进更多 */
const QUICK: GenerateAppKey[] = ["outline", "highlights", "mindmap", "quiz"];

function QuickGenerate({
  onGenerate,
  onGenerateOutput,
}: {
  onGenerate: (key: GenerateAppKey) => void;
  onGenerateOutput: (output: RegisteredPluginNotebookOutput) => void;
}) {
  useNotebookI18n();
  const outputs = useNotebookOutputs();
  const quick = GENERATE_APPS.filter(a => QUICK.includes(a.key));
  const rest = GENERATE_APPS.filter(a => !QUICK.includes(a.key));
  return (
    <div className="@container flex shrink-0 justify-center px-4 pt-2 pb-3">
      <div className="bg-surface border-line-1 rounded-tau-lg shadow-lift flex items-center gap-0.5 border p-1">
        <span className="text-tau-sm text-accent-text flex items-center gap-1 px-2 font-medium whitespace-nowrap">
          <Sparkles className="size-3.5" strokeWidth={1.75} />
          <span className="hidden @[560px]:inline">{t("resource.basedOn")}</span>
        </span>
        <span aria-hidden className="bg-line-1 mx-1 h-4 w-px shrink-0" />
        {/* 窄栏收起文字：≥560 全显，440–560 隐去前缀文字，<440 只留图标 */}
        {quick.map(app => (
          <Fragment key={app.key}>
            <Button
              className="hidden @[440px]:inline-flex"
              variant="ghost"
              size="sm"
              icon={app.icon}
              onClick={() => onGenerate(app.key)}
            >
              {app.label}
            </Button>
            <Tooltip content={app.label} placement="top">
              <IconButton
                className="size-[28px] @[440px]:hidden"
                aria-label={app.label}
                onClick={() => onGenerate(app.key)}
              >
                <app.icon className="size-4" strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
          </Fragment>
        ))}
        <Menu
          align="end"
          trigger={
            <IconButton className="size-[28px]" aria-label={t("resource.moreGenerate")}>
              <MoreHorizontal className="size-4" strokeWidth={1.75} />
            </IconButton>
          }
        >
          {rest.map(app => (
            <Menu.Item
              key={app.key}
              icon={<app.icon className="size-4" strokeWidth={1.75} />}
              onSelect={() => onGenerate(app.key)}
            >
              {app.label}
            </Menu.Item>
          ))}
          {outputs.map(output => {
            const Icon = notebookOutputIcon(output);
            return (
              <Menu.Item
                key={output.id}
                icon={<Icon className="size-4" strokeWidth={1.75} />}
                onSelect={() => onGenerateOutput(output)}
              >
                {output.definition.title}
              </Menu.Item>
            );
          })}
        </Menu>
      </div>
    </div>
  );
}

/** 来自笔记的资料：就地编辑原笔记（实时保存） */
function NoteResourceBody({ meta }: { meta: NoteSourceMeta }) {
  useNotebookI18n();
  const [content, setContent] = useState<Descendant[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setContent(null);
    getContentById(meta.contentId)
      .then(data => {
        if (!cancelled && data) setContent(data.content);
      })
      .catch(err => {
        if (cancelled) return;
        console.error("Failed to load note content:", err);
        toast.error(t("resource.loadNoteFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [meta.contentId]);

  if (loading)
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 className="text-ink-3 size-5 animate-spin" strokeWidth={1.75} />
      </div>
    );
  if (!content)
    return (
      <div className="text-tau-meta text-ink-3 flex flex-1 items-center justify-center">
        {t("resource.noteMissing")}
      </div>
    );
  return (
    <FadeScroll className="min-h-0 flex-1">
      <div className="mx-auto max-w-[760px] px-10 pt-2 pb-16">
        <ErrorBoundary>
          <Editor
            key={meta.contentId}
            contentId={meta.contentId}
            initValue={content}
            readonly={false}
            onChange={next => {
              setContent(next);
            }}
            editingContext={{ entityType: "vl-resource", entityId: meta.originalId }}
          />
        </ErrorBoundary>
      </div>
    </FadeScroll>
  );
}

function parseNoteMeta(resource: VLResource): NoteSourceMeta | null {
  if (resource.sourceType !== "note" || !resource.sourceMetaInfo) return null;
  try {
    return JSON.parse(resource.sourceMetaInfo) as NoteSourceMeta;
  } catch {
    return null;
  }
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
  onExcerptQuote?: (
    excerpt: ReadingExcerptPayload,
    target: ExcerptTargetOption
  ) => Promise<boolean> | boolean;
  /** 该资料的轻量名片（供顶部可折叠导读卡渲染） */
  card?: VLResourceCardSummary;
  cardsReady?: boolean;
  /** 老资料尚无名片时打开索引与名片升级弹窗 */
  onOpenUpgrade?: () => void;
  /** 音视频点击时间轴目录分段时跳转到对应位置 */
  onJumpSection?: (target: VLCitationTarget) => void;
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
  } = props;
  const Icon = resourceIcon(resource);
  const noteMeta = parseNoteMeta(resource);
  const { providers } = useVideoProviders();
  const { status, failure, refresh } = useResourceStatus(resource, mainDbName);
  const [retrying, setRetrying] = useState(false);
  const [docHeaders, setDocHeaders] = useState<OutlineHeader[]>([]);
  const [tocOpen, setTocOpen] = useState(false);
  const handleDocHeadersChange = useCallback((next: OutlineHeader[]) => {
    setDocHeaders(next);
  }, []);
  const isMediaResource = resource.resourceType === "video" || resource.resourceType === "audio";
  const { outline: mediaOutline } = useResourceOutline({
    mainDbName,
    projectId,
    resourceId: resource.id,
    enabled: isMediaResource && Boolean(resource.markdownPath),
  });
  const pillRef = useRef<HTMLDivElement>(null);
  const bodyHostRef = useRef<HTMLDivElement>(null);
  const markdownReaderRef = useRef<MarkdownReaderRef>(null);
  const [selectionPill, setSelectionPill] = useState<{
    text: string;
    startLine?: number;
    endLine?: number;
    timeMs?: number;
    x: number;
    y: number;
    bottom: number;
  } | null>(null);
  const [excerptMenuOpen, setExcerptMenuOpen] = useState(false);
  const [excerptSaving, setExcerptSaving] = useState(false);

  const editableNotes = notes.filter(note => note.type === "note" && note.contentId > 0);
  const defaultExcerptTitle = t("excerpt.defaultNoteTitle");
  const resolvedExcerptNote =
    (typeof preferredExcerptNoteId === "number"
      ? editableNotes.find(note => note.id === preferredExcerptNoteId)
      : undefined) ?? editableNotes.find(note => note.title.trim() === defaultExcerptTitle.trim());
  const excerptTargetLabel = resolvedExcerptNote?.title || defaultExcerptTitle;

  useEffect(() => {
    setSelectionPill(null);
    setExcerptMenuOpen(false);
    setTocOpen(false);
    setDocHeaders([]);
  }, [resource.id]);

  // 阅读区划词浮出「问 AI / 摘录」：只在选中非空文本时出现，点击外部或滚动即收起
  useEffect(() => {
    if (!onAskQuote && !onExcerptQuote) return;
    const hide = () => {
      setSelectionPill(null);
      setExcerptMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-vl-selection-pill], [data-vl-excerpt-menu]")) return;
      hide();
    };
    const onScroll = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("[data-vl-selection-pill], [data-vl-excerpt-menu]")) return;
      hide();
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onAskQuote, onExcerptQuote]);

  useLayoutEffect(() => {
    const pill = pillRef.current;
    const host = bodyHostRef.current;
    if (!pill || !host || !selectionPill) return;
    const bounds = host.getBoundingClientRect();
    const width = pill.offsetWidth;
    const height = pill.offsetHeight;
    const left = Math.max(8, bounds.left + 8);
    const right = Math.min(window.innerWidth - 8, bounds.right - 8);
    pill.style.left = `${Math.max(left, Math.min(right - width, selectionPill.x - width / 2))}px`;
    const top = selectionPill.y - height - 8;
    pill.style.top = `${Math.max(bounds.top, Math.min(window.innerHeight - height - 8, top >= bounds.top ? top : selectionPill.bottom + 8))}px`;
  }, [selectionPill]);

  const handleBodyMouseUp = (event: React.MouseEvent) => {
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
      setExcerptMenuOpen(false);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!bodyHostRef.current.contains(range.commonAncestorContainer)) {
      setSelectionPill(null);
      setExcerptMenuOpen(false);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      setSelectionPill(null);
      setExcerptMenuOpen(false);
      return;
    }
    const timeMs = isMediaResource ? extractTranscriptTimeMs(rawText) : undefined;
    setExcerptMenuOpen(false);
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

  const triggerExcerpt = async (target: ExcerptTargetOption) => {
    if (!selectionPill || !onExcerptQuote || excerptSaving) return;
    setExcerptSaving(true);
    try {
      const saved = await onExcerptQuote(
        {
          resourceId: resource.id,
          resourceName: resource.name,
          text: selectionPill.text,
          startLine: selectionPill.startLine,
          endLine: selectionPill.endLine,
          timeMs: selectionPill.timeMs,
        },
        target
      );
      if (!saved) return;
      setSelectionPill(null);
      setExcerptMenuOpen(false);
      window.getSelection()?.removeAllRanges();
    } finally {
      setExcerptSaving(false);
    }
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
    (Boolean(jumpTarget) && Boolean(resource.markdownPath) && !isMediaResource) ||
    (resource.sourceType !== "note" &&
      !["video", "audio", "html", "image"].includes(resource.resourceType) &&
      !(status === "failed" && !resource.markdownPath));

  const markdownReader = (
    <MarkdownReader
      ref={markdownReaderRef}
      resource={resource}
      projectId={projectId}
      mainDbName={mainDbName}
      jumpTarget={jumpTarget}
      topSlot={briefCard}
      onHeadersChange={handleDocHeadersChange}
    />
  );

  const mediaSections =
    mediaOutline?.sections.filter(
      section =>
        typeof section.timeMs === "number" && Number.isFinite(section.timeMs) && section.timeMs >= 0
    ) ?? [];
  const hasToc = isMarkdownBody
    ? docHeaders.length > 0
    : isMediaResource && Boolean(onJumpSection) && mediaSections.length > 0;
  const minHeaderLevel = docHeaders.reduce((min, h) => Math.min(min, h.level), 6);
  const body = (() => {
    if (
      jumpTarget &&
      resource.markdownPath &&
      resource.resourceType !== "video" &&
      resource.resourceType !== "audio"
    )
      return markdownReader;
    if (resource.sourceType === "note")
      return noteMeta ? (
        <NoteResourceBody meta={noteMeta} />
      ) : (
        <div className="text-tau-meta text-ink-3 flex flex-1 items-center justify-center">
          {t("resource.invalidNote")}
        </div>
      );
    switch (resource.resourceType) {
      case "video":
        return (
          <div className="min-h-0 flex-1">
            <VideoPreview resource={resource} jumpTarget={jumpTarget} />
          </div>
        );
      case "audio":
        return (
          <div className="min-h-0 flex-1">
            <AudioPreview resource={resource} jumpTarget={jumpTarget} />
          </div>
        );
      case "html":
        return (
          <div className="rounded-tau-md mx-4 mb-2 min-h-0 flex-1 overflow-hidden">
            <HtmlPreview resource={resource} />
          </div>
        );
      case "image":
        return (
          <div className="flex min-h-0 flex-1 items-center justify-center px-8 pb-6">
            <LocalImage
              url={resource.originalPath}
              alt={resource.name}
              className="rounded-tau-md max-h-full max-w-full object-contain"
            />
          </div>
        );
      default:
        if (status === "failed" && !resource.markdownPath) return null;
        return markdownReader;
    }
  })();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <StageHeader
        icon={<Icon className="size-4" strokeWidth={1.75} />}
        title={resource.name}
        meta={metaOf(resource, providers)}
        chatOpen={props.chatOpen}
        onToggleChat={props.onToggleChat}
        onClose={props.onClose}
        actions={
          <>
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
            {isDocument(resource) && (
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
      <div ref={bodyHostRef} onMouseUp={handleBodyMouseUp} className="flex min-h-0 flex-1 flex-col">
        {!isMarkdownBody && briefCard}
        {body}
      </div>
      {selectionPill && (onAskQuote || onExcerptQuote) && (
        <div
          ref={pillRef}
          data-vl-selection-pill
          style={{
            left: `${selectionPill.x}px`,
            top: `${selectionPill.y}px`,
          }}
          className="bg-surface border-line-1 rounded-tau-md shadow-float fixed z-50 flex items-center gap-0.5 border p-1"
        >
          {onAskQuote && (
            <button
              type="button"
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                onAskQuote({
                  resourceId: resource.id,
                  sourceName: resource.name,
                  text: selectionPill.text.slice(0, 600),
                });
                setSelectionPill(null);
                setExcerptMenuOpen(false);
                window.getSelection()?.removeAllRanges();
              }}
              className="text-tau-sm text-accent-text hover:bg-accent-soft inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 font-medium transition-colors"
            >
              <Sparkles className="size-3.5" strokeWidth={1.75} />
              {t("reading.askAi")}
            </button>
          )}
          {onAskQuote && onExcerptQuote && (
            <span className="bg-line-1 mx-0.5 h-4 w-px shrink-0" aria-hidden="true" />
          )}
          {onExcerptQuote && (
            <div className="relative flex items-center">
              <button
                type="button"
                disabled={excerptSaving}
                onMouseDown={event => event.preventDefault()}
                onClick={() => void triggerExcerpt({ kind: "default" })}
                className="text-tau-sm text-ink-1 hover:bg-hover inline-flex h-7 max-w-[190px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 font-medium transition-colors disabled:opacity-60"
              >
                {excerptSaving ? (
                  <Loader2
                    className="text-accent-text size-3.5 shrink-0 animate-spin"
                    strokeWidth={1.75}
                  />
                ) : (
                  <Quote className="text-accent-text size-3.5 shrink-0" strokeWidth={1.75} />
                )}
                <span className="truncate">
                  {t("excerpt.action", { title: excerptTargetLabel })}
                </span>
              </button>
              <Popover
                open={excerptMenuOpen}
                onOpenChange={setExcerptMenuOpen}
                placement="bottom-end"
                arrow={false}
                trigger={
                  <button
                    type="button"
                    disabled={excerptSaving}
                    aria-label={t("excerpt.chooseTarget")}
                    title={t("excerpt.chooseTarget")}
                    onMouseDown={event => event.preventDefault()}
                    className="text-ink-3 hover:bg-hover hover:text-ink-1 grid h-7 w-6 cursor-pointer place-items-center rounded-[7px] transition-colors disabled:opacity-60"
                  >
                    <ChevronDown className="size-3.5" strokeWidth={1.75} />
                  </button>
                }
              >
                <div data-vl-excerpt-menu className="w-[228px] p-1.5">
                  <div className="text-tau-micro text-ink-3 px-2 pt-0.5 pb-1.5 font-medium">
                    {t("excerpt.menuTitle")}
                  </div>
                  <div className="max-h-[180px] overflow-y-auto">
                    {editableNotes.length === 0 ? (
                      <button
                        type="button"
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => void triggerExcerpt({ kind: "default" })}
                        className="hover:bg-hover text-tau-sm text-ink-1 flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors"
                      >
                        <span className="truncate">{defaultExcerptTitle}</span>
                        <span className="text-tau-tiny text-accent-text shrink-0">
                          {t("excerpt.defaultBadge")}
                        </span>
                      </button>
                    ) : (
                      editableNotes.map(note => {
                        const isTarget = resolvedExcerptNote?.id === note.id;
                        return (
                          <button
                            key={note.id}
                            type="button"
                            onMouseDown={event => event.preventDefault()}
                            onClick={() => void triggerExcerpt({ kind: "note", noteId: note.id })}
                            className="hover:bg-hover text-tau-sm text-ink-1 flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors"
                          >
                            <span className="min-w-0 flex-1 truncate">
                              {note.title || t("common.untitledNote")}
                            </span>
                            {isTarget && (
                              <Check
                                className="text-accent-text size-3.5 shrink-0"
                                strokeWidth={2}
                              />
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                  <div className="border-line-2 my-1 border-t" />
                  <button
                    type="button"
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => void triggerExcerpt({ kind: "new" })}
                    className="hover:bg-hover text-tau-sm text-accent-text flex w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-2 py-1.5 text-left font-medium transition-colors"
                  >
                    <Plus className="size-3.5 shrink-0" strokeWidth={1.75} />
                    <span>{t("excerpt.newNoteAction")}</span>
                  </button>
                </div>
              </Popover>
            </div>
          )}
        </div>
      )}
      {resource.markdownPath && (
        <QuickGenerate
          onGenerate={key => props.onGenerate(key, resource.id)}
          onGenerateOutput={output => props.onGenerateOutput(output, resource.id)}
        />
      )}
    </div>
  );
}
