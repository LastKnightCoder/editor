import { notebookTranslator, notebookCount, useNotebookI18n } from "@/features/vibe-learning/i18n";
import { isElectron } from "@/electron";
import { useHtmlPreviewUrl } from "@/utils/html-preview";
import { compilePPT, decodePPTFiles } from "@/services/ppt/document";
import { withPPTRuntime } from "@/utils/ppt-runtime";
import { memo, useEffect, useRef, useState, useMemo } from "react";
import { Descendant } from "slate";
import {
  MoreHorizontal,
  Sparkles,
  History,
  CreditCard,
  Trash2,
  Maximize,
  Minimize,
  Download,
  Image,
  FileText,
  Import,
} from "lucide-react";
import { useMemoizedFn, useUnmount } from "ahooks";
import InsertNoteToTreeModal from "@/components/InsertNoteToTreeModal";
import { sanitizeFileName } from "@/utils/file-name";
import { captureBlobWithSnapdom } from "@/utils/snapdom-export";

import { EditorRef } from "@tau/editor";
import Editor from "@/components/ContentEditor";
import { EditorBottomSpace } from "@/components/EditorBottomSpace";
import { ErrorBoundary } from "@tau/ui";
import MindMapRenderer from "@/components/ChatSidebar/MindMapRenderer";
import { VLNote } from "@/types/vibe-learning";
import {
  createVLNote,
  updateVLNote,
  deleteVLNote,
  ensureVLNoteResource,
} from "@/commands/vibe-learning";
import { createContent, getContentById } from "@/commands";
import { buildCardFromContent, isContentIsCard } from "@/commands/card";
import { buildArticleFromContent, isContentIsArticle } from "@/commands/article";
import { getContentLength, getEditorText, getMarkdown } from "@/utils";
import { originalPPTSource } from "@/services/ppt/migrate";
import { cleanPPTHtmlContent } from "@/services/ppt/legacy-html";
import { cleanReportHtmlContent } from "@/constants/prompts/report-generation";
import { buildDefaultEpubMetadata, exportSlateToEpubWithDialog } from "@/utils/epub-export";
import { exportSlateToPdfWithDialog } from "@/utils/pdf-export";
import { usePage } from "@/page/PageProvider";
import { toast, ConfirmDialog, Button, IconButton, Menu, Spinner } from "@tau/ui";
import { NOTE_ICONS } from "../appMeta";
import { StageHeader } from "@/components/StageHeader";
const t = notebookTranslator.t;

const DEFAULT_CONTENT: Descendant[] = [
  {
    type: "paragraph",
    children: [{ type: "formatted", text: "" }],
  },
];

const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
};

const downloadTextFile = (content: string, filename: string, mimeType: string) =>
  downloadBlob(new Blob([content], { type: mimeType }), filename);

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
  } = props;
  const { navigator } = usePage();

  const editorRef = useRef<EditorRef>(null);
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

  // 标题是否有变化
  const titleChangedRef = useRef(false);

  // 是否是思维导图类型笔记
  const isMindMap = currentNote?.type === "mindmap";

  // 是否是 PPT 类型笔记
  const isPPT = currentNote?.type === "ppt";

  // 是否是报告类型笔记
  const isReport = currentNote?.type === "report";

  useEffect(() => {
    if (currentNote?.contentId) {
      isContentIsCard(currentNote.contentId).then(setIsCard);
      isContentIsArticle(currentNote.contentId).then(setIsArticle);
    } else {
      setIsCard(false);
      setIsArticle(false);
    }
  }, [currentNote?.contentId]);

  // 思维导图的 Markdown 内容
  const mindMapMarkdown = useMemo(() => {
    if (!isMindMap) return "";
    return getMarkdown(content);
  }, [isMindMap, content]);

  const ppt = useMemo(() => {
    if (!isPPT) return { html: "" };
    try {
      const files = decodePPTFiles(content);
      return {
        html: files
          ? compilePPT(files).html
          : withPPTRuntime(originalPPTSource(content) ?? cleanPPTHtmlContent(getMarkdown(content))),
      };
    } catch (error) {
      return { html: "", error: (error as Error).message };
    }
  }, [isPPT, content]);
  const pptDeckHtml = ppt.html;
  const pptPreviewUrl = useHtmlPreviewUrl(pptDeckHtml);

  // 报告的 HTML 内容（从代码块中提取并清理）
  const reportHtmlContent = useMemo(() => {
    if (!isReport) return "";
    const markdown = getMarkdown(content);
    return cleanReportHtmlContent(markdown);
  }, [isReport, content]);

  // 报告预览 URL
  const reportPreviewUrl = useHtmlPreviewUrl(reportHtmlContent);

  const mindMapExportRef = useRef<HTMLDivElement>(null);
  /** 导图 / PPT / 报告的画布区：全屏即对它调用系统全屏 */
  const canvasRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sync = () => setIsFullscreen(document.fullscreenElement === canvasRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  useEffect(() => {
    const loadContent = async () => {
      setLoading(true);
      try {
        if (note) {
          // 编辑现有笔记
          setTitle(note.title);
          setCurrentNote(note);
          setContentId(note.contentId);
          const contentData = await getContentById(note.contentId);
          if (contentData) {
            setContent(contentData.content);
          }
        } else {
          // 新建笔记
          setTitle("");
          setCurrentNote(null);
          setContentId(null);
          setContent(DEFAULT_CONTENT);
        }
      } catch (error) {
        console.error("Failed to load note content:", error);
        toast.error(t("note.loadFailed"));
      } finally {
        setLoading(false);
      }
    };
    loadContent();
  }, [note]);

  // 仅处理 VLNote 的 title 更新和新建笔记
  const saveNote = useMemoizedFn(async () => {
    if (!titleChangedRef.current && currentNote) return currentNote;

    setSaving(true);
    try {
      const count = getContentLength(content);
      const autoTitle = title || getEditorText(content, 20) || "无标题笔记";

      if (currentNote && contentId) {
        let latestNote = currentNote;
        if (title !== currentNote.title) {
          const updated = await updateVLNote({
            id: currentNote.id,
            title: autoTitle,
          });
          if (updated) {
            setCurrentNote(updated);
            latestNote = updated;
            onNoteChanged?.();
          }
        }
        titleChangedRef.current = false;
        return latestNote;
      } else {
        const newContentId = await createContent(content, count);
        if (!newContentId) {
          throw new Error("Failed to create content");
        }
        setContentId(newContentId);

        const newNote = await createVLNote({
          projectId,
          contentId: newContentId,
          title: autoTitle,
        });
        setCurrentNote(newNote);
        setTitle(newNote.title);
        onNoteSaved(newNote);
        titleChangedRef.current = false;
        return newNote;
      }
    } catch (error) {
      console.error("Failed to save note:", error);
      toast.error(t("note.saveFailed"));
      return null;
    } finally {
      setSaving(false);
    }
  });

  // 组件卸载时保存标题
  useUnmount(() => {
    if (titleChangedRef.current) {
      saveNote();
    }
  });

  const handleContentChange = useMemoizedFn((newContent: Descendant[]) => {
    setContent(newContent);
  });

  const handleTitleChange = useMemoizedFn((e: React.ChangeEvent<HTMLInputElement>) => {
    setTitle(e.target.value);
    titleChangedRef.current = true;
  });

  // 完成标题编辑
  const handleTitleBlur = useMemoizedFn(() => {
    setIsEditingTitle(false);
    if (titleChangedRef.current) {
      saveNote();
    }
  });

  // 转为卡片
  const handleConvertToCard = useMemoizedFn(async () => {
    // 先保存笔记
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

  // 转为文章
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

  // 插入到项目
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

  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const handleDelete = useMemoizedFn(() => {
    if (!currentNote) {
      onBack();
      return;
    }
    setDeleteConfirmOpen(true);
  });

  // 切换全屏显示（系统全屏，Esc 退出）
  const handleToggleFullscreen = useMemoizedFn(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void canvasRef.current?.requestFullscreen();
  });

  const handleDownloadPPT = useMemoizedFn(() => {
    if (!pptDeckHtml.trim()) {
      toast.error(t("note.noPpt"));
      return;
    }
    const filename = `${sanitizeFileName(title, "演示文稿")}.html`;
    downloadTextFile(pptDeckHtml, filename, "text/html;charset=utf-8");
    toast.success(t("note.pptDownloaded"));
  });

  const handleDownloadReport = useMemoizedFn(() => {
    if (!reportHtmlContent.trim()) {
      toast.error(t("note.noReport"));
      return;
    }
    const filename = `${sanitizeFileName(title, "报告")}.html`;
    downloadTextFile(reportHtmlContent, filename, "text/html;charset=utf-8");
    toast.success(t("note.reportDownloaded"));
  });

  const handleDownloadMarkdown = useMemoizedFn(() => {
    const markdown = getMarkdown(content);
    if (!markdown.trim()) {
      toast.error(t("note.noContent"));
      return;
    }
    const filename = `${sanitizeFileName(title, "笔记")}.md`;
    downloadTextFile(markdown, filename, "text/markdown;charset=utf-8");
    toast.success(t("note.downloaded"));
  });

  const handleExportEpub = useMemoizedFn(async () => {
    if (exportingDocumentFormat) return;

    setExportingDocumentFormat("epub");
    try {
      const metadata = buildDefaultEpubMetadata({
        content,
        title,
      });
      const result = await exportSlateToEpubWithDialog({
        content,
        metadata,
        defaultFileName: sanitizeFileName(title, "笔记"),
      });

      if (result.canceled) {
        return;
      }

      if (result.filePath) {
        if (result.warnings.length > 0) {
          toast.warning(notebookCount("note.epubWarnings", result.warnings.length));
        } else {
          toast.success(t("note.epubExported"));
        }
        return;
      }

      toast.error(result.warnings[0] || t("note.epubFailed"));
    } catch (error) {
      console.error("Export EPUB failed:", error);
      toast.error(t("note.epubFailed"));
    } finally {
      setExportingDocumentFormat(null);
    }
  });

  const handleExportPdf = useMemoizedFn(async () => {
    if (exportingDocumentFormat) return;

    setExportingDocumentFormat("pdf");
    try {
      const metadata = buildDefaultEpubMetadata({
        content,
        title,
      });
      const result = await exportSlateToPdfWithDialog({
        content,
        metadata,
        defaultFileName: sanitizeFileName(title, "笔记"),
      });

      if (result.canceled) {
        return;
      }

      if (result.filePath) {
        if (result.warnings.length > 0) {
          toast.warning(notebookCount("note.pdfWarnings", result.warnings.length));
        } else {
          toast.success(t("note.pdfExported"));
        }
        return;
      }

      toast.error(result.warnings[0] || t("note.pdfFailed"));
    } catch (error) {
      console.error("Export PDF failed:", error);
      toast.error(t("note.pdfFailed"));
    } finally {
      setExportingDocumentFormat(null);
    }
  });

  // 思维导图导出为图片（PNG）
  const handleExportMindMapImage = useMemoizedFn(async () => {
    if (exportingMindMapImage) return;
    const exportElement = mindMapExportRef.current;
    if (!exportElement) {
      toast.error(t("note.noMap"));
      return;
    }

    // 优先导出「思维导图真实画布层」（包含 svg 连线 + 节点的那层）
    // 该层通常有显式 width/height（bounds），且 transform 仅用于 pan/zoom
    const mindMapSvg = exportElement.querySelector(
      "svg.pointer-events-none"
    ) as SVGSVGElement | null;
    const canvasElement = (mindMapSvg?.parentElement || null) as HTMLElement | null;
    const captureTarget = canvasElement || exportElement;

    const rect = captureTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      toast.error(t("note.mapNotReady"));
      return;
    }

    setExportingMindMapImage(true);
    try {
      // snapdom 在克隆 DOM 时可能丢失百分比高度约束，导致导出为空白
      // 这里临时把目标节点设为显式像素宽高 + 放开 overflow，确保能正确布局并被捕获
      // 同时针对画布层去掉 transform，避免 pan/zoom 把内容移出画布导致截图为空
      const originalStyle = {
        width: captureTarget.style.width,
        height: captureTarget.style.height,
        maxHeight: captureTarget.style.maxHeight,
        overflow: captureTarget.style.overflow,
        transform: captureTarget.style.transform,
        transformOrigin: captureTarget.style.transformOrigin,
        background: captureTarget.style.background,
      };

      // 尽量使用原本的 bounds 尺寸（若存在），否则回退到当前可见 rect
      const computed = window.getComputedStyle(captureTarget);
      const computedWidth = parseFloat(computed.width) || rect.width;
      const computedHeight = parseFloat(computed.height) || rect.height;

      captureTarget.style.width = `${Math.ceil(computedWidth)}px`;
      captureTarget.style.height = `${Math.ceil(computedHeight)}px`;
      captureTarget.style.maxHeight = "none";
      captureTarget.style.overflow = "visible";
      captureTarget.style.transformOrigin = "top left";
      captureTarget.style.transform = "none";
      // 兜底背景，避免导出透明/纯白难以分辨（主题背景通常在更外层）
      if (!captureTarget.style.background) {
        captureTarget.style.background = computed.backgroundColor || "#ffffff";
      }

      // 等待遮罩层/布局更新，避免截图内容不完整
      await new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });

      const blob = await captureBlobWithSnapdom(captureTarget, {
        dpr: window.devicePixelRatio || 2,
        type: "png",
        quality: 0.95,
        filter: element => {
          const el = element as HTMLElement | null;
          return !el?.hasAttribute?.("data-export-mask");
        },
        filterMode: "hide",
      });

      captureTarget.style.width = originalStyle.width;
      captureTarget.style.height = originalStyle.height;
      captureTarget.style.maxHeight = originalStyle.maxHeight;
      captureTarget.style.overflow = originalStyle.overflow;
      captureTarget.style.transform = originalStyle.transform;
      captureTarget.style.transformOrigin = originalStyle.transformOrigin;
      captureTarget.style.background = originalStyle.background;

      const filename = `${sanitizeFileName(title, "思维导图")}.png`;
      downloadBlob(blob, filename);
      toast.success(t("note.imageExported"));
    } catch (e) {
      console.error("Export mindmap image failed:", e);
      toast.error(t("note.exportFailed"));
    } finally {
      setExportingMindMapImage(false);
    }
  });

  // 更多菜单项
  interface MenuItem {
    key: string;
    icon: React.ReactNode;
    label: string;
    danger?: boolean;
    onClick: () => void;
  }

  const moreMenuItems: MenuItem[] =
    isMindMap || isPPT || isReport
      ? [
          {
            key: "fullscreen",
            icon: isFullscreen ? (
              <Minimize className="size-4" strokeWidth={1.75} />
            ) : (
              <Maximize className="size-4" strokeWidth={1.75} />
            ),
            label: isFullscreen ? t("note.exitFullscreen") : t("note.fullscreen"),
            onClick: handleToggleFullscreen,
          },
          ...(isPPT
            ? [
                {
                  key: "add-to-resources",
                  icon: <Import className="size-4" strokeWidth={1.75} />,
                  label: t("note.addResources"),
                  onClick: handleAddToResourceList,
                },
                {
                  key: "download-html",
                  icon: <Download className="size-4" strokeWidth={1.75} />,
                  label: t("note.downloadHtml"),
                  onClick: handleDownloadPPT,
                },
              ]
            : []),
          ...(isReport
            ? [
                {
                  key: "add-to-resources",
                  icon: <Import className="size-4" strokeWidth={1.75} />,
                  label: t("note.addResources"),
                  onClick: handleAddToResourceList,
                },
                {
                  key: "download-html",
                  icon: <Download className="size-4" strokeWidth={1.75} />,
                  label: t("note.downloadHtml"),
                  onClick: handleDownloadReport,
                },
              ]
            : []),
          ...(isMindMap
            ? [
                {
                  key: "add-to-resources",
                  icon: <Import className="size-4" strokeWidth={1.75} />,
                  label: t("note.addResources"),
                  onClick: handleAddToResourceList,
                },
                {
                  key: "download-md",
                  icon: <Download className="size-4" strokeWidth={1.75} />,
                  label: t("note.downloadMarkdown"),
                  onClick: handleDownloadMarkdown,
                },
                {
                  key: "export-pdf",
                  icon: <FileText className="size-4" strokeWidth={1.75} />,
                  label:
                    exportingDocumentFormat === "pdf"
                      ? t("note.exportingPdf")
                      : t("note.exportPdf"),
                  onClick: handleExportPdf,
                },
                {
                  key: "export-epub",
                  icon: <FileText className="size-4" strokeWidth={1.75} />,
                  label:
                    exportingDocumentFormat === "epub"
                      ? t("note.exportingEpub")
                      : t("note.exportEpub"),
                  onClick: handleExportEpub,
                },
                {
                  key: "export-image",
                  icon: <Image className="size-4" strokeWidth={1.75} />,
                  label: exportingMindMapImage ? t("note.exporting") : t("note.exportImage"),
                  onClick: handleExportMindMapImage,
                },
              ]
            : []),
          {
            key: "delete",
            icon: <Trash2 className="size-4" strokeWidth={1.75} />,
            label: t("note.delete"),
            danger: true,
            onClick: handleDelete,
          },
        ]
      : [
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
          {
            key: "add-to-resources",
            icon: <Import className="size-4" strokeWidth={1.75} />,
            label: t("note.addResources"),
            onClick: handleAddToResourceList,
          },
          {
            key: "insert-to-project",
            icon: <Import className="size-4" strokeWidth={1.75} />,
            label: t("note.insertProject"),
            onClick: handleInsertToProject,
          },
          {
            key: "download-md",
            icon: <Download className="size-4" strokeWidth={1.75} />,
            label: t("note.downloadMarkdown"),
            onClick: handleDownloadMarkdown,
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
            label:
              exportingDocumentFormat === "epub" ? t("note.exportingEpub") : t("note.exportEpub"),
            onClick: handleExportEpub,
          },
          {
            key: "delete",
            icon: <Trash2 className="size-4" strokeWidth={1.75} />,
            label: t("note.delete"),
            danger: true,
            onClick: handleDelete,
          },
        ];

  const handleBack = useMemoizedFn(async () => {
    if (titleChangedRef.current) {
      await saveNote();
    }
    onBack();
  });

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        <Spinner className="size-5" />
      </div>
    );
  }

  const NoteIcon = NOTE_ICONS[currentNote?.type ?? "note"];
  const aiEdit =
    currentNote && isPPT && onEditPPT
      ? () => onEditPPT(currentNote)
      : currentNote && isReport && onEditReport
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

      {/* 编辑器区域 */}
      <div
        ref={canvasRef}
        className={
          isMindMap || isPPT || isReport
            ? "rounded-tau-md bg-surface mx-4 mb-4 min-h-0 flex-1 overflow-hidden [&:fullscreen]:m-0 [&:fullscreen]:rounded-none"
            : "min-h-0 flex-1 overflow-auto"
        }
      >
        <div
          className={
            isMindMap || isPPT || isReport
              ? "h-full"
              : "mx-auto flex min-h-full max-w-[760px] flex-col px-10 pt-2"
          }
        >
          <ErrorBoundary>
            {isMindMap ? (
              <div ref={mindMapExportRef} className="relative h-full">
                {exportingMindMapImage && (
                  <div
                    data-export-mask
                    className="bg-surface/80 absolute inset-0 z-10 flex items-center justify-center backdrop-blur-[1px]"
                  >
                    <div className="text-tau-meta text-ink-2 flex items-center gap-2">
                      <Spinner className="size-4" />
                      {t("note.exportingImage")}
                    </div>
                  </div>
                )}
                <MindMapRenderer code={mindMapMarkdown} fillContainer />
              </div>
            ) : isPPT && ppt.error ? (
              <p role="alert">{ppt.error}</p>
            ) : isPPT ? (
              <div className="h-full bg-black">
                {isElectron ? (
                  <webview
                    src={pptPreviewUrl}
                    partition="persist:ppt-preview"
                    webpreferences="sandbox=true,contextIsolation=true,nodeIntegration=false"
                    allowpopups={false}
                    style={{
                      width: "100%",
                      height: "100%",
                      border: "none",
                    }}
                  />
                ) : (
                  <iframe
                    src={pptPreviewUrl}
                    className="h-full w-full border-0"
                    sandbox="allow-scripts allow-same-origin"
                    title={t("note.pptPreview")}
                  />
                )}
              </div>
            ) : isReport ? (
              <div className="bg-surface h-full">
                {isElectron ? (
                  <webview
                    src={reportPreviewUrl}
                    partition="persist:report-preview"
                    webpreferences="sandbox=true,contextIsolation=true,nodeIntegration=false"
                    allowpopups={false}
                    style={{
                      width: "100%",
                      height: "100%",
                      border: "none",
                    }}
                  />
                ) : (
                  <iframe
                    src={reportPreviewUrl}
                    className="h-full w-full border-0"
                    sandbox="allow-scripts allow-same-origin"
                    title={t("note.reportPreview")}
                  />
                )}
              </div>
            ) : (
              <>
                <Editor
                  contentId={contentId || undefined}
                  key={currentNote?.id || "new"}
                  ref={editorRef}
                  initValue={content}
                  onChange={handleContentChange}
                  readonly={false}
                  editingContext={{ entityType: "vl-note", entityId: currentNote?.id }}
                />
                <EditorBottomSpace editorRef={editorRef} grow />
              </>
            )}
          </ErrorBoundary>
        </div>
      </div>

      {/* 插入到项目弹窗 */}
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
