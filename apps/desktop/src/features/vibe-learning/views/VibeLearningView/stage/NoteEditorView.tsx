import { memo, useEffect, useRef, useState } from "react";
import type { Descendant } from "slate";
import {
  CreditCard,
  Download,
  FileText,
  History,
  Image,
  Import,
  Maximize,
  Minimize,
  MoreHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useMemoizedFn, useUnmount } from "ahooks";
import { Button, ConfirmDialog, ErrorBoundary, IconButton, Menu, Spinner, toast } from "@tau/ui";
import InsertNoteToTreeModal from "@/components/InsertNoteToTreeModal";
import { StageHeader } from "@/components/StageHeader";
import { createContent, getContentById } from "@/commands";
import { buildArticleFromContent, isContentIsArticle } from "@/commands/article";
import { buildCardFromContent, isContentIsCard } from "@/commands/card";
import {
  createVLNote,
  deleteVLNote,
  ensureVLNoteResource,
  updateVLNote,
} from "@/commands/vibe-learning";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import { getNoteSurface, NOTE_ICONS } from "@/features/vibe-learning/outputs/registry";
import { usePage } from "@/page/PageProvider";
import type { VLNote, VLResource } from "@/types/vibe-learning";
import { getContentLength, getEditorText } from "@/utils";
import type { VLCitationTarget } from "@/utils/vlCitation";
import { DocumentNoteStage } from "./outputs/DocumentNoteStage";
import { MindMapNoteStage } from "./outputs/MindMapNoteStage";
import {
  exportMindMapElementToPng,
  exportNoteEpub,
  exportNoteMarkdown,
  exportNotePdf,
  exportNotePptHtml,
  exportNoteReportHtml,
} from "./outputs/noteExport";
import { PPTNoteStage } from "./outputs/PPTNoteStage";
import { ReportNoteStage } from "./outputs/ReportNoteStage";

const t = notebookTranslator.t;

const DEFAULT_CONTENT: Descendant[] = [
  {
    type: "paragraph",
    children: [{ type: "formatted", text: "" }],
  },
];

interface MenuItem {
  key: string;
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}

interface NoteEditorViewProps {
  projectId: number;
  mainDbName: string;
  note: VLNote | null;
  /** 关闭阅读区（先保存未落库的标题） */
  onBack: () => void;
  onNoteSaved: (note: VLNote) => void;
  onResourcesChange: () => void;
  /** 标题等元信息已落库（目录刷新） */
  onNoteChanged?: () => void;
  chatOpen: boolean;
  onToggleChat: () => void;
  onEditPPT?: (note: VLNote) => void;
  onEditReport?: (note: VLNote) => void;
  /** 有本次运行内的生成任务时：回看生成过程 */
  onShowTrace?: () => void;
  /** 项目资料列表（供深度报告引用角标解析标题） */
  resources?: VLResource[];
  /** 深度报告点击引用角标跳转到原文 */
  onCitationClick?: (target: VLCitationTarget) => void;
}

const NoteEditorView = memo((props: NoteEditorViewProps) => {
  useNotebookI18n();
  const {
    projectId,
    mainDbName,
    note,
    onBack,
    onNoteSaved,
    onResourcesChange,
    onNoteChanged,
    chatOpen,
    onToggleChat,
    onEditPPT,
    onEditReport,
    onShowTrace,
    resources,
    onCitationClick,
  } = props;
  const { navigator } = usePage();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(note?.title || "");
  const [content, setContent] = useState<Descendant[]>(DEFAULT_CONTENT);
  const [currentNote, setCurrentNote] = useState<VLNote | null>(note);
  const [contentId, setContentId] = useState<number | null>(note?.contentId || null);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [exportingMindMapImage, setExportingMindMapImage] = useState(false);
  const [exportingDocumentFormat, setExportingDocumentFormat] = useState<"pdf" | "epub" | null>(
    null
  );
  const [isCard, setIsCard] = useState(false);
  const [isArticle, setIsArticle] = useState(false);
  const [insertProjectModalOpen, setInsertProjectModalOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const titleChangedRef = useRef(false);
  const contentDirtyRef = useRef(false);
  const currentNoteRef = useRef<VLNote | null>(note);
  const loadedNoteIdRef = useRef<number | null>(null);
  const latestTitleRef = useRef(note?.title || "");
  const latestContentRef = useRef<Descendant[]>(DEFAULT_CONTENT);
  const saveInFlightRef = useRef<Promise<VLNote | null> | null>(null);
  const mindMapExportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const surface = getNoteSurface(currentNote?.type);
  const isCanvasSurface = surface !== "document";

  useEffect(() => {
    let cancelled = false;
    if (currentNote?.contentId) {
      isContentIsCard(currentNote.contentId).then(result => {
        if (!cancelled) setIsCard(result);
      });
      isContentIsArticle(currentNote.contentId).then(result => {
        if (!cancelled) setIsArticle(result);
      });
    } else {
      setIsCard(false);
      setIsArticle(false);
    }
    return () => {
      cancelled = true;
    };
  }, [currentNote?.contentId]);

  useEffect(() => {
    const sync = () => setIsFullscreen(document.fullscreenElement === canvasRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  useEffect(() => {
    // 只有正文已加载或在本地新建的笔记才能跳过重读，保留编辑上下文。
    if (note && loadedNoteIdRef.current === note.id) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const loadContent = async () => {
      loadedNoteIdRef.current = null;
      setLoading(true);
      try {
        if (note) {
          setTitle(note.title);
          latestTitleRef.current = note.title;
          setCurrentNote(note);
          currentNoteRef.current = note;
          setContentId(note.contentId);
          titleChangedRef.current = false;
          contentDirtyRef.current = false;
          const contentData = await getContentById(note.contentId);
          if (cancelled) return;
          if (contentData) {
            setContent(contentData.content);
            latestContentRef.current = contentData.content;
            loadedNoteIdRef.current = note.id;
          }
        } else {
          setTitle("");
          latestTitleRef.current = "";
          setCurrentNote(null);
          currentNoteRef.current = null;
          setContentId(null);
          titleChangedRef.current = false;
          contentDirtyRef.current = false;
          setContent(DEFAULT_CONTENT);
          latestContentRef.current = DEFAULT_CONTENT;
        }
      } catch (error) {
        if (cancelled) return;
        console.error("Failed to load note content:", error);
        toast.error(t("note.loadFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void loadContent();
    return () => {
      cancelled = true;
    };
  }, [note]);

  // 去重并发保存，避免退出/失焦重复创建笔记
  const saveNote = useMemoizedFn(async (): Promise<VLNote | null> => {
    if (saveInFlightRef.current) return saveInFlightRef.current;

    const activeNote = currentNoteRef.current;
    const nextTitle = latestTitleRef.current;
    const nextContent = latestContentRef.current;
    const hasTitleChange = titleChangedRef.current;
    const hasUnsavedNewContent = !activeNote && contentDirtyRef.current;

    if (!hasTitleChange && !hasUnsavedNewContent && activeNote) return activeNote;

    const count = getContentLength(nextContent);
    const hasNonEmptyDraft =
      nextTitle.trim().length > 0 || count > 0 || getEditorText(nextContent, 1).trim().length > 0;
    if (!activeNote && !hasNonEmptyDraft) {
      titleChangedRef.current = false;
      contentDirtyRef.current = false;
      return null;
    }

    const run = (async () => {
      setSaving(true);
      try {
        const autoTitle =
          nextTitle.trim() || getEditorText(nextContent, 20).trim() || t("common.untitledNote");

        if (activeNote && activeNote.contentId) {
          let latestNote = activeNote;
          if (nextTitle !== activeNote.title) {
            const updated = await updateVLNote({ id: activeNote.id, title: autoTitle });
            if (updated) {
              currentNoteRef.current = updated;
              setCurrentNote(updated);
              latestNote = updated;
              onNoteChanged?.();
            }
          }
          titleChangedRef.current = false;
          return latestNote;
        }

        const newContentId = await createContent(nextContent, count);
        if (!newContentId) throw new Error("Failed to create content");
        setContentId(newContentId);

        const newNote = await createVLNote({
          projectId,
          contentId: newContentId,
          title: autoTitle,
        });
        currentNoteRef.current = newNote;
        loadedNoteIdRef.current = newNote.id;
        setCurrentNote(newNote);
        latestTitleRef.current = newNote.title;
        setTitle(newNote.title);
        onNoteSaved(newNote);
        titleChangedRef.current = false;
        contentDirtyRef.current = false;
        return newNote;
      } catch (error) {
        console.error("Failed to save note:", error);
        toast.error(t("note.saveFailed"));
        return null;
      } finally {
        setSaving(false);
        saveInFlightRef.current = null;
      }
    })();

    saveInFlightRef.current = run;
    return run;
  });

  useUnmount(() => {
    if (titleChangedRef.current || (!currentNoteRef.current && contentDirtyRef.current)) {
      void saveNote();
    }
  });

  const handleContentChange = useMemoizedFn((newContent: Descendant[]) => {
    latestContentRef.current = newContent;
    setContent(newContent);
    if (!currentNoteRef.current) {
      contentDirtyRef.current =
        getContentLength(newContent) > 0 || getEditorText(newContent, 1).trim().length > 0;
    }
  });

  const handleEditorBlur = useMemoizedFn(() => {
    if (!currentNoteRef.current && contentDirtyRef.current) {
      void saveNote();
    }
  });

  const handleTitleChange = useMemoizedFn((e: React.ChangeEvent<HTMLInputElement>) => {
    latestTitleRef.current = e.target.value;
    setTitle(e.target.value);
    titleChangedRef.current = true;
  });

  const handleTitleBlur = useMemoizedFn(() => {
    setIsEditingTitle(false);
    if (titleChangedRef.current) void saveNote();
  });

  const handleConvertToCard = useMemoizedFn(async () => {
    const savedNote = await saveNote();
    if (!savedNote || !savedNote.contentId) {
      toast.error(t("note.saveFirst"));
      return;
    }
    try {
      const card = await buildCardFromContent(savedNote.contentId);
      setIsCard(true);
      toast.success(t("note.cardCreated"));
      navigator.push("card-detail", { id: card.id });
    } catch (error) {
      console.error("Failed to create card:", error);
      toast.error(t("note.cardFailed"));
    }
  });

  const handleConvertToArticle = useMemoizedFn(async () => {
    const savedNote = await saveNote();
    if (!savedNote || !savedNote.contentId) {
      toast.error(t("note.saveFirst"));
      return;
    }
    try {
      const article = await buildArticleFromContent(savedNote.contentId);
      setIsArticle(true);
      toast.success(t("note.articleCreated"));
      navigator.push("article-detail", { id: article.id });
    } catch (error) {
      console.error("Failed to create article:", error);
      toast.error(t("note.articleFailed"));
    }
  });

  const handleInsertToProject = useMemoizedFn(async () => {
    const savedNote = await saveNote();
    if (!savedNote || !savedNote.contentId) {
      toast.error(t("note.saveFirst"));
      return;
    }
    setInsertProjectModalOpen(true);
  });

  const handleAddToResourceList = useMemoizedFn(async () => {
    const savedNote = await saveNote();
    if (!savedNote || !savedNote.contentId) {
      toast.error(t("note.saveFirst"));
      return;
    }
    try {
      const result = await ensureVLNoteResource({
        projectId,
        mainDbName,
        contentId: savedNote.contentId,
        title: savedNote.title,
        noteType: savedNote.type,
        originalId: savedNote.id,
      });
      if (result.created) {
        onResourcesChange();
        toast.success(t("note.added"));
        return;
      }
      toast.info(t("note.alreadyAdded"));
    } catch (resourceError) {
      console.error("Failed to ensure note resource:", resourceError);
      toast.warning(t("note.addFailed"));
    }
  });

  const handleDelete = useMemoizedFn(() => {
    if (!currentNote) {
      onBack();
      return;
    }
    setDeleteConfirmOpen(true);
  });

  const handleToggleFullscreen = useMemoizedFn(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void canvasRef.current?.requestFullscreen();
  });

  const handleExportEpub = useMemoizedFn(async () => {
    if (exportingDocumentFormat) return;
    setExportingDocumentFormat("epub");
    try {
      await exportNoteEpub(content, title);
    } finally {
      setExportingDocumentFormat(null);
    }
  });

  const handleExportPdf = useMemoizedFn(async () => {
    if (exportingDocumentFormat) return;
    setExportingDocumentFormat("pdf");
    try {
      await exportNotePdf(content, title);
    } finally {
      setExportingDocumentFormat(null);
    }
  });

  const handleExportMindMapImage = useMemoizedFn(async () => {
    if (exportingMindMapImage) return;
    await exportMindMapElementToPng(mindMapExportRef.current, title, setExportingMindMapImage);
  });

  const handleBack = useMemoizedFn(async () => {
    if (titleChangedRef.current || (!currentNoteRef.current && contentDirtyRef.current)) {
      await saveNote();
    }
    onBack();
  });

  const addToResourcesItem: MenuItem = {
    key: "add-to-resources",
    icon: <Import className="size-4" strokeWidth={1.75} />,
    label: t("note.addResources"),
    onClick: handleAddToResourceList,
  };
  const deleteItem: MenuItem = {
    key: "delete",
    icon: <Trash2 className="size-4" strokeWidth={1.75} />,
    label: t("note.delete"),
    danger: true,
    onClick: handleDelete,
  };
  const fullscreenItem: MenuItem = {
    key: "fullscreen",
    icon: isFullscreen ? (
      <Minimize className="size-4" strokeWidth={1.75} />
    ) : (
      <Maximize className="size-4" strokeWidth={1.75} />
    ),
    label: isFullscreen ? t("note.exitFullscreen") : t("note.fullscreen"),
    onClick: handleToggleFullscreen,
  };
  const documentExportItems: MenuItem[] = [
    {
      key: "download-md",
      icon: <Download className="size-4" strokeWidth={1.75} />,
      label: t("note.downloadMarkdown"),
      onClick: () => exportNoteMarkdown(content, title),
    },
    {
      key: "export-pdf",
      icon: <FileText className="size-4" strokeWidth={1.75} />,
      label: exportingDocumentFormat === "pdf" ? t("note.exportingPdf") : t("note.exportPdf"),
      onClick: handleExportPdf,
    },
    {
      key: "export-epub",
      icon: <FileText className="size-4" strokeWidth={1.75} />,
      label: exportingDocumentFormat === "epub" ? t("note.exportingEpub") : t("note.exportEpub"),
      onClick: handleExportEpub,
    },
  ];

  const moreMenuItems: MenuItem[] = (() => {
    switch (surface) {
      case "ppt":
        return [
          fullscreenItem,
          addToResourcesItem,
          {
            key: "download-html",
            icon: <Download className="size-4" strokeWidth={1.75} />,
            label: t("note.downloadHtml"),
            onClick: () => exportNotePptHtml(content, title),
          },
          deleteItem,
        ];
      case "report":
        return [
          fullscreenItem,
          addToResourcesItem,
          {
            key: "download-html",
            icon: <Download className="size-4" strokeWidth={1.75} />,
            label: t("note.downloadHtml"),
            onClick: () => exportNoteReportHtml(content, title),
          },
          deleteItem,
        ];
      case "mindmap":
        return [
          fullscreenItem,
          addToResourcesItem,
          ...documentExportItems,
          {
            key: "export-image",
            icon: <Image className="size-4" strokeWidth={1.75} />,
            label: exportingMindMapImage ? t("note.exporting") : t("note.exportImage"),
            onClick: handleExportMindMapImage,
          },
          deleteItem,
        ];
      case "document":
        return [
          ...(!isCard
            ? [
                {
                  key: "convert-to-card",
                  icon: <CreditCard className="size-4" strokeWidth={1.75} />,
                  label: t("note.toCard"),
                  onClick: handleConvertToCard,
                },
              ]
            : []),
          ...(!isArticle
            ? [
                {
                  key: "convert-to-article",
                  icon: <FileText className="size-4" strokeWidth={1.75} />,
                  label: t("note.toArticle"),
                  onClick: handleConvertToArticle,
                },
              ]
            : []),
          addToResourcesItem,
          {
            key: "insert-to-project",
            icon: <Import className="size-4" strokeWidth={1.75} />,
            label: t("note.insertProject"),
            onClick: handleInsertToProject,
          },
          ...documentExportItems,
          deleteItem,
        ];
    }
  })();

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        <Spinner className="size-5" />
      </div>
    );
  }

  const NoteIcon = NOTE_ICONS[currentNote?.type ?? "note"];
  const aiEdit =
    currentNote && surface === "ppt" && onEditPPT
      ? () => onEditPPT(currentNote)
      : currentNote && surface === "report" && onEditReport
        ? () => onEditReport(currentNote)
        : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <StageHeader
        icon={<NoteIcon className="size-4" strokeWidth={1.75} />}
        title={
          isEditingTitle ? (
            <input
              type="text"
              value={title}
              onChange={handleTitleChange}
              onBlur={handleTitleBlur}
              onKeyDown={e => e.key === "Enter" && handleTitleBlur()}
              placeholder={t("common.untitledNote")}
              autoFocus
              className="text-ink-1 placeholder:text-ink-3 w-[min(420px,40vw)] border-none bg-transparent p-0 font-semibold outline-none"
            />
          ) : (
            <button
              type="button"
              title={t("note.rename")}
              className="text-ink-1 max-w-full cursor-text truncate text-left font-semibold"
              onClick={() => setIsEditingTitle(true)}
            >
              {title || t("common.untitledNote")}
            </button>
          )
        }
        meta={saving ? t("note.saving") : undefined}
        chatOpen={chatOpen}
        onToggleChat={onToggleChat}
        onClose={handleBack}
        actions={
          <>
            {onShowTrace && (
              <Button variant="ghost" size="sm" icon={History} onClick={onShowTrace}>
                {t("stage.process")}
              </Button>
            )}
            {aiEdit && (
              <Button variant="ghost" size="sm" icon={Sparkles} onClick={aiEdit}>
                {t("kind.aiEdit")}
              </Button>
            )}
            <Menu
              align="end"
              trigger={
                <IconButton aria-label={t("common.more")}>
                  <MoreHorizontal className="size-4" strokeWidth={1.75} />
                </IconButton>
              }
            >
              {moreMenuItems.map(item => (
                <Menu.Item
                  key={item.key}
                  icon={item.icon}
                  danger={item.danger}
                  onSelect={item.onClick}
                >
                  {item.label}
                </Menu.Item>
              ))}
            </Menu>
          </>
        }
      />

      <div
        ref={canvasRef}
        className={
          isCanvasSurface
            ? "rounded-tau-md bg-surface mx-4 mb-4 min-h-0 flex-1 overflow-hidden [&:fullscreen]:m-0 [&:fullscreen]:rounded-none"
            : "min-h-0 flex-1 overflow-auto"
        }
      >
        <div
          className={
            isCanvasSurface ? "h-full" : "mx-auto flex min-h-full max-w-[760px] flex-col px-10 pt-2"
          }
        >
          <ErrorBoundary>
            {surface === "mindmap" ? (
              <MindMapNoteStage
                content={content}
                exportRef={mindMapExportRef}
                exportingImage={exportingMindMapImage}
              />
            ) : surface === "ppt" ? (
              <PPTNoteStage content={content} />
            ) : surface === "report" ? (
              <ReportNoteStage
                content={content}
                projectId={projectId}
                mainDbName={mainDbName}
                resources={resources}
                onCitationClick={onCitationClick}
              />
            ) : (
              <DocumentNoteStage
                contentId={contentId}
                noteId={currentNote?.id}
                content={content}
                onChange={handleContentChange}
                onBlur={handleEditorBlur}
              />
            )}
          </ErrorBoundary>
        </div>
      </div>

      <InsertNoteToTreeModal
        mode="project"
        open={insertProjectModalOpen}
        noteTitle={title}
        noteContent={content}
        sourceContentId={contentId}
        {...(currentNote ? { source: { kind: "vl-note" as const, id: currentNote.id } } : {})}
        onCancel={() => setInsertProjectModalOpen(false)}
        onSuccess={() => setInsertProjectModalOpen(false)}
      />

      <ConfirmDialog
        open={deleteConfirmOpen}
        onOpenChange={setDeleteConfirmOpen}
        title={t("note.delete")}
        description={t("note.deleteDescription")}
        danger
        confirmText={t("common.delete")}
        onConfirm={async () => {
          if (!currentNote) return;
          setDeleteConfirmOpen(false);
          try {
            await deleteVLNote(currentNote.id);
            toast.success(t("note.deleted"));
            onBack();
          } catch (error) {
            console.error("Failed to delete note:", error);
            toast.error(t("note.deleteFailed"));
          }
        }}
      />
    </div>
  );
});

NoteEditorView.displayName = "NoteEditorView";

export default NoteEditorView;
