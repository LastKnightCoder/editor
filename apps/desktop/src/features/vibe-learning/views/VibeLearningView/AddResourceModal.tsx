import {
  notebookTranslator,
  notebookCount,
  useNotebookI18n,
  NotebookUiError,
  notebookError,
} from "@/features/vibe-learning/i18n";
import { memo, useState, useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  Clapperboard,
  FileText,
  Globe,
  NotebookPen,
  Plus,
  Upload as UploadIcon,
} from "lucide-react";
import { useMemoizedFn } from "ahooks";
import { Button, Dialog, DialogBody, Segmented, Select, Spinner, cn, toast } from "@tau/ui";
import { ResourceSelectInput } from "@/components/ResourceSelectDialog";

import LocalImage from "@/components/LocalImage";
import { EntityPicker } from "@/components/EntityPicker";
import type { EntityCandidate, EntityKind } from "@/types/entity";
import {
  createVLResource,
  addVLIndexTask,
  ensureVLNoteResource,
  reorderVLResources,
} from "@/commands/vibe-learning";
import { uploadResource } from "@/hooks/useUploadResource";
import { desktopFetch } from "@/commands/fetch";
import { createSmartExtractProvider } from "@/utils/web-clipper/providers";
import { collectClipStream } from "@/utils/web-clipper/stream";
import { Webview } from "@tau/shared";
import type { WebviewRef } from "@tau/shared";
import { useOnlineVideoResolver, type OnlineVideoSelection } from "@/hooks/useOnlineVideoResolver";
import {
  useOnlineVideoBatch,
  useOnlineVideoList,
  useVideoBatchHeader,
  type OnlineVideoBatchTarget,
} from "@/hooks/useOnlineVideoBatch";
import {
  VideoBatchDialogContent,
  VideoBatchDialogFooter,
  VideoListHint,
} from "@/components/OnlineVideoSelectModal/VideoListRows";
import { useVideoSelectorI18n } from "@/services/video-selector.i18n";
import { useVideoProviders } from "@/hooks/useVideoProviders";
import { buildOnlineVideoMeta } from "@/types/online-video";
import { importPdf, savePdfThumbnail } from "@/commands";
import { isElectron } from "@/electron";
import { SelectPdfDialog } from "@/features/pdfs/components/SelectPdfDialog";
import { sanitizePdfMetadata } from "@/features/pdfs/model";
import { invalidatePdfMeta } from "@/features/pdfs/queries";
import { pdfSourceFingerprint } from "@/features/pdfs/reader/nativeAnnotationSource";
import { inspectPdfForImport } from "@/features/pdfs/thumbnails";
import { queryClient } from "@/queryClient";
import { bindDatabaseCommands } from "@/services/command-context";
import { captureLibraryFiles } from "@/services/library-files";
import {
  assertMaterialActionActive,
  captureMaterialActionScope,
  isMaterialActionActive,
} from "@/services/material-action-scope";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import type { Pdf } from "@/types";
import type { VLResource, VLResourceType, NoteSourceMeta } from "@/types/vibe-learning";
import { parsePdfResourceMeta, serializePdfResourceMeta } from "./stage/viewers/pdfResourceBridge";
const t = notebookTranslator.t;

const ACCEPTED_UPLOAD_TYPES =
  ".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.md,.html,.mp3,.wav,.m4a,.ogg,.flac,.aac,.mp4,.webm,.mov,.avi,.mkv,.jpg,.jpeg,.png,.gif,.webp,.bmp";

interface AddResourceModalProps {
  open: boolean;
  projectId: number;
  mainDbName: string;
  onClose: () => void;
  onSuccess: () => void;
  /** 已有资料：挑选笔记时把已加入的置灰 */
  resources?: VLResource[];
  /** 打开时落在哪个来源页签，默认文件 */
  initialTab?: AddResourceTab;
}

export type AddResourceTab = "file" | "pdf" | "url" | "video" | "note";
type TabType = AddResourceTab;
type ProcessingStep = "idle" | "fetching" | "extracting" | "saving" | "done";
type VideoPhase = "idle" | "adding" | "done";

// 根据文件扩展名获取资源类型
const getResourceType = (fileName: string): VLResourceType => {
  const ext = fileName.split(".").pop()?.toLowerCase() || "";

  const typeMap: Record<string, VLResourceType> = {
    pdf: "pdf",
    mp3: "audio",
    wav: "audio",
    m4a: "audio",
    ogg: "audio",
    flac: "audio",
    aac: "audio",
    wma: "audio",
    mp4: "video",
    webm: "video",
    mov: "video",
    avi: "video",
    mkv: "video",
    wmv: "video",
    flv: "video",
    jpg: "image",
    jpeg: "image",
    png: "image",
    gif: "image",
    webp: "image",
    bmp: "image",
    doc: "doc",
    docx: "docx",
    ppt: "ppt",
    pptx: "pptx",
    xls: "xls",
    xlsx: "xlsx",
    txt: "txt",
    md: "md",
    html: "html",
  };

  return typeMap[ext] || "other";
};

// 从 URL 提取域名作为资源名称
const extractNameFromUrl = (url: string): string => {
  try {
    const urlObj = new URL(url);
    const hostname = urlObj.hostname.replace(/^www\./, "");
    const pathParts = urlObj.pathname.split("/").filter(Boolean);
    if (pathParts.length > 0) {
      const lastPart = pathParts[pathParts.length - 1];
      // 解码 URL 编码的字符
      const decoded = decodeURIComponent(lastPart);
      const withoutExt = decoded.replace(/\.[^.]+$/, "");
      if (withoutExt && withoutExt.length > 0 && withoutExt.length < 100) {
        return `${withoutExt} - ${hostname}`;
      }
    }
    return hostname;
  } catch {
    return url.slice(0, 50);
  }
};

const isValidUrl = (url: string): boolean => {
  try {
    const urlObj = new URL(url);
    return urlObj.protocol === "http:" || urlObj.protocol === "https:";
  } catch {
    return false;
  }
};

// 从 HTML 中提取 title 标签内容
const extractTitleFromHtml = (html: string): string | null => {
  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    return titleMatch[1]
      .trim()
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ");
  }
  return null;
};

const AddResourceModal = memo((props: AddResourceModalProps) => {
  useNotebookI18n();
  const { t: videoT } = useVideoSelectorI18n();
  const {
    open,
    projectId,
    mainDbName,
    onClose,
    onSuccess,
    resources = [],
    initialTab = "file",
  } = props;
  const notifySuccess = useMemoizedFn(() => onSuccess());
  const closeModal = useMemoizedFn(() => onClose());
  const connectionId = useDatabaseConnectionId(mainDbName);
  const sessionRef = useRef<AbortController | null>(null);

  // Tab 状态
  const [activeTab, setActiveTab] = useState<TabType>("file");

  // 文件上传状态（多文件并发时按计数统计，避免首个文件完成就提前解锁）
  const [uploadingCount, setUploadingCount] = useState(0);
  const uploading = uploadingCount > 0;
  const [uploadedFiles, setUploadedFiles] = useState<string[]>([]);

  // 网址剪藏状态
  const [url, setUrl] = useState("");
  const [resourceTitle, setResourceTitle] = useState("");
  const [processingStep, setProcessingStep] = useState<ProcessingStep>("idle");
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  const [videoLocalError, setVideoLocalError] = useState<{ cause: unknown } | null>(null);

  // 视频相关状态
  const [videoUrl, setVideoUrl] = useState("");
  const [videoPhase, setVideoPhase] = useState<VideoPhase>("idle");
  const { providers: videoProviders } = useVideoProviders();
  const [videoSource, setVideoSource] = useState("");
  // 选中的插件被停用时回落到第一个启用的视频插件
  const activeVideoProvider =
    videoProviders.find(provider => provider.id === videoSource) ?? videoProviders[0];
  const activeVideoSource = activeVideoProvider?.id ?? "";
  const videoResolver = useOnlineVideoResolver(activeVideoSource);
  const { analyzing: isAnalyzing, error: rawVideoError, resolved: videoInfo } = videoResolver;
  const videoError = videoLocalError
    ? notebookError(videoLocalError.cause, "resource.videoFailed")
    : rawVideoError;
  const videoStep = videoPhase !== "idle" ? videoPhase : videoInfo ? "config" : "input";
  const videoInputRef = useRef<HTMLInputElement>(null);

  const addVideoResource = useMemoizedFn(async (selection: OnlineVideoSelection) => {
    const name = `${selection.title}.mp4`;
    const resource = await createVLResource({
      projectId,
      name,
      originalPath: selection.url,
      resourceType: "video",
      sourceType: selection.providerId,
      sourceMetaInfo: JSON.stringify(
        buildOnlineVideoMeta(selection.providerId, selection.ref, selection.title, selection.cover)
      ),
    });
    await addVLIndexTask({
      resourceId: resource.id,
      projectId,
      mainDbName,
      originalPath: selection.url,
      resourceName: name,
      type: "full",
    });
    return resource;
  });

  // 批量加入合集 / 分 P：createVLResource 默认把新项插到最前，按列表下标重排以保持集数顺序
  const videoBatchTarget = useMemo<OnlineVideoBatchTarget>(
    () => ({
      start: async () => {
        const created = new Map<number, number>();
        return async (selection, index) => {
          const resource = await addVideoResource(selection);
          created.set(index, resource.id);
          if (created.size > 1) {
            const orderedIds = [...created.entries()].sort(([a], [b]) => a - b).map(([, id]) => id);
            try {
              await reorderVLResources(projectId, orderedIds);
            } catch (err) {
              console.error("Failed to reorder batch video resources:", err);
            }
          }
          notifySuccess();
        };
      },
      finish: added => {
        if (added > 0) {
          notifySuccess();
          toast.success(notebookCount("resource.videosAdded", added));
        }
        closeModal();
      },
    }),
    [addVideoResource, projectId, notifySuccess, closeModal]
  );

  const batchProviderId = videoInfo?.providerId ?? activeVideoSource;
  const batchProviderName =
    videoInfo?.providerName ?? activeVideoProvider?.name ?? activeVideoSource;
  const videoBatch = useOnlineVideoBatch(batchProviderId, batchProviderName, videoBatchTarget);
  const videoList = videoInfo?.list;
  const videoListPicker = useOnlineVideoList(videoList);
  const videoProgress = !!videoList && videoBatch.rows.size > 0;
  const videoListMode =
    activeTab === "video" && !!videoList && (videoListPicker.picking || videoProgress);
  const videoBatchHeader = useVideoBatchHeader(
    videoList,
    batchProviderName,
    videoBatch.rows,
    videoBatch.running
  );

  // 笔记：关掉本弹窗后打开公共检索（EntityPicker）；PDF 库：打开 SelectPdfDialog
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pdfPickerOpen, setPdfPickerOpen] = useState(false);
  useEffect(() => {
    const session = new AbortController();
    sessionRef.current = session;
    setUploadingCount(0);
    setPdfPickerOpen(false);
    return () => session.abort();
  }, [mainDbName, connectionId]);

  // Webview 相关状态（用于加载 SPA 等动态网页）
  const webviewRef = useRef<WebviewRef>(null);
  const [webviewUrl, setWebviewUrl] = useState<string | null>(null);
  const webviewLoadResolve = useRef<((html: string) => void) | null>(null);
  const webviewLoadReject = useRef<((error: Error) => void) | null>(null);

  // 重置状态
  const resetState = useMemoizedFn(() => {
    setActiveTab(initialTab);
    setUploadingCount(0);
    setUploadedFiles([]);
    setUrl("");
    setResourceTitle("");
    setProcessingStep("idle");
    setError(null);
    // 重置视频状态
    setVideoUrl("");
    setVideoPhase("idle");
    videoResolver.reset();
    videoBatch.reset();
    videoListPicker.reset();
    setVideoLocalError(null);
    // 重置 Webview 状态
    setWebviewUrl(null);
    webviewLoadResolve.current = null;
    webviewLoadReject.current = null;
  });

  useEffect(() => {
    if (open) {
      resetState();
    }
  }, [open, resetState]);

  // 使用 Webview 加载网页（用于 SPA 等动态渲染页面）
  const loadWithWebview = useMemoizedFn((targetUrl: string): Promise<string> => {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        setWebviewUrl(null);
        webviewLoadResolve.current = null;
        webviewLoadReject.current = null;
        reject(new NotebookUiError("resource.pageTimeout", "网页加载超时"));
      }, 30000); // 30 秒超时

      webviewLoadResolve.current = (html: string) => {
        clearTimeout(timeout);
        setWebviewUrl(null);
        webviewLoadResolve.current = null;
        webviewLoadReject.current = null;
        resolve(html);
      };

      webviewLoadReject.current = (error: Error) => {
        clearTimeout(timeout);
        setWebviewUrl(null);
        webviewLoadResolve.current = null;
        webviewLoadReject.current = null;
        reject(error);
      };

      setWebviewUrl(targetUrl);
    });
  });

  // Webview 加载完成回调
  const handleWebviewLoad = useMemoizedFn(async () => {
    // 等待额外时间让动态内容（JavaScript）加载完成
    await new Promise(resolve => setTimeout(resolve, 3000));

    try {
      const html = await webviewRef.current?.getHTML();
      if (html && webviewLoadResolve.current) {
        webviewLoadResolve.current(html);
      } else if (webviewLoadReject.current) {
        webviewLoadReject.current(
          new NotebookUiError("resource.pageUnavailable", "无法获取网页内容")
        );
      }
    } catch (err) {
      if (webviewLoadReject.current) {
        webviewLoadReject.current(
          err instanceof Error
            ? err
            : new NotebookUiError("resource.pageFailed", "获取网页内容失败")
        );
      }
    }
  });

  // Webview 加载错误回调
  const handleWebviewError = useMemoizedFn((error: Error) => {
    if (webviewLoadReject.current) {
      webviewLoadReject.current(error);
    }
  });

  // 文件上传处理
  const handleUpload = useMemoizedFn(async (file: File) => {
    const scope = captureMaterialActionScope({
      databaseName: mainDbName,
      connectionId,
      signal: sessionRef.current?.signal ?? AbortSignal.abort(),
    });
    const commands = bindDatabaseCommands(
      { captureLibraryFiles, importPdf, savePdfThumbnail, createVLResource, addVLIndexTask },
      scope
    );
    setUploadingCount(count => count + 1);
    try {
      assertMaterialActionActive(scope);
      const { context } = await commands.captureLibraryFiles();
      assertMaterialActionActive(scope);
      // 1. 上传到云存储 / 拷贝到库本地资源目录
      const uploadedUrl = await uploadResource(file, scope.signal, context);
      assertMaterialActionActive(scope);
      if (!uploadedUrl) {
        // uploadResource 内部吞掉了异常只返回 null，这里给出可行动的指向
        throw new NotebookUiError(
          "resource.uploadEmpty",
          "图床返回为空，请检查设置里的图床与密钥配置"
        );
      }

      const resourceType = getResourceType(file.name);
      const isRemote = /^https?:\/\//i.test(uploadedUrl);
      let sourceMetaInfo: string | undefined;

      // PDF 上传同步按 SHA-256 去重入库 pdfs 表，Notebook 与 PDF 库共享原件与标注
      if (resourceType === "pdf" && isElectron) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          assertMaterialActionActive(scope);
          const contentHash = await pdfSourceFingerprint(bytes);
          const inspected = await inspectPdfForImport(bytes).catch(() => ({
            metadata: {},
            image: null,
            pageCount: null,
          }));
          assertMaterialActionActive(scope);
          const embedded = sanitizePdfMetadata(inspected.metadata, file.name);
          const imported = await commands.importPdf({
            fileName: file.name,
            filePath: isRemote ? "" : uploadedUrl,
            isLocal: !isRemote,
            remoteUrl: isRemote ? uploadedUrl : "",
            tags: [],
            category: "",
            title: embedded.title,
            author: embedded.author,
            contentHash,
          });
          assertMaterialActionActive(scope);
          if (imported.created && inspected.image && inspected.pageCount != null) {
            void commands
              .savePdfThumbnail(imported.pdf.id, inspected.image, inspected.pageCount)
              .catch(err =>
                console.warn(`[notebook-pdf] 保存缩略图失败: id=${imported.pdf.id}`, err)
              );
          }
          sourceMetaInfo = serializePdfResourceMeta({
            pdfId: imported.pdf.id,
            linkedFrom: "upload",
          });
          void invalidatePdfMeta(queryClient, mainDbName);
        } catch (pdfError) {
          assertMaterialActionActive(scope);
          console.warn("[notebook-pdf] 上传时同步入库 PDF 失败，将在阅读时重试绑定:", pdfError);
        }
      }

      // 2. 创建资源记录
      const resource = await commands.createVLResource({
        projectId,
        name: file.name,
        originalPath: uploadedUrl,
        resourceType,
        fileSize: file.size,
        sourceType: isRemote ? "remote" : "local",
        ...(sourceMetaInfo ? { sourceMetaInfo } : {}),
      });
      assertMaterialActionActive(scope);

      // 3. 添加索引任务
      await commands.addVLIndexTask({
        resourceId: resource.id,
        projectId,
        mainDbName,
        originalPath: uploadedUrl,
        resourceName: file.name,
        type: "full",
      });
      assertMaterialActionActive(scope);

      setUploadedFiles(prev => [...prev, file.name]);
      toast.success(t("resource.uploadSuccess", { name: file.name }));
      onSuccess();
    } catch (error) {
      if (!isMaterialActionActive(scope)) return false;
      console.error("Upload failed:", error);
      // 带上原因：只说「上传失败」的话，图床配错、网络不通、超时都长一个样
      toast.error(
        t("resource.uploadFailed", {
          name: file.name,
          error: notebookError(error, "resource.addFailed"),
        })
      );
    } finally {
      if (isMaterialActionActive(scope)) setUploadingCount(count => Math.max(0, count - 1));
    }

    return false; // 阻止默认上传行为
  });

  // 网址剪藏处理
  const handleClipUrl = useMemoizedFn(async () => {
    if (!url.trim()) {
      toast.warning(t("resource.enterUrl"));
      return;
    }

    if (!isValidUrl(url.trim())) {
      toast.error(t("resource.invalidUrl"));
      return;
    }

    setError(null);
    setProcessingStep("fetching");

    try {
      let html: string | null = null;
      let pageTitle: string | null = null;

      // 1. 先尝试使用 desktopFetch 快速获取网页内容
      try {
        const response = await desktopFetch(url.trim(), {
          method: "GET",
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          },
        });

        if (!response.ok) {
          await response.body?.cancel();
          throw new NotebookUiError("resource.httpFailed", `网页读取失败: ${response.status}`, {
            status: response.status,
          });
        }
        const fetchedHtml = await response.text();
        if (fetchedHtml && fetchedHtml.trim().length > 0) {
          html = fetchedHtml;
          pageTitle = extractTitleFromHtml(html);
        }
      } catch (fetchErr) {
        console.log("desktopFetch failed, will try webview:", fetchErr);
      }

      // 2. 如果 fetch 失败或内容过少（可能是 SPA），使用 Webview 加载
      // 内容少于 500 字符通常意味着是一个 SPA 壳页面
      if (!html || html.trim().length < 500) {
        console.log("Using webview to load dynamic content...");
        try {
          html = await loadWithWebview(url.trim());
          // 从 Webview 获取标题
          pageTitle = webviewRef.current?.getTitle() || null;
        } catch (webviewErr) {
          // 如果 Webview 也失败了，且之前 fetch 有内容，就用 fetch 的内容
          if (!html) {
            throw webviewErr;
          }
          console.log("Webview load failed, using fetch result:", webviewErr);
        }
      }

      if (!html || html.trim().length === 0) {
        throw new NotebookUiError("resource.pageEmpty", "网页内容为空");
      }

      // 确定资源标题：优先使用用户输入，否则从网页提取，最后使用 URL
      let finalTitle = resourceTitle.trim();
      if (!finalTitle) {
        finalTitle = pageTitle || extractTitleFromHtml(html) || extractNameFromUrl(url.trim());
      }

      setProcessingStep("extracting");

      // 3. 提取 Markdown 内容
      const provider = createSmartExtractProvider();
      const markdown = await collectClipStream(
        provider.clip({
          html,
          url: url.trim(),
          title: finalTitle,
          options: {
            smartExtractClean: true,
          },
        })
      );

      if (!markdown || markdown.trim().length === 0) {
        throw new NotebookUiError("resource.extractFailed", "无法提取网页内容");
      }

      setProcessingStep("saving");

      // 4. 创建资源（使用 Markdown 内容）
      const resourceName = finalTitle + ".md";

      // 将 Markdown 内容转为 Blob 并上传
      const blob = new Blob([markdown], { type: "text/markdown" });
      const file = new File([blob], resourceName, { type: "text/markdown" });

      const uploadedUrl = await uploadResource(file);
      if (!uploadedUrl) {
        throw new NotebookUiError("common.saveFailed", "保存失败");
      }

      // 5. 创建资源记录
      const resource = await createVLResource({
        projectId,
        name: resourceName,
        originalPath: uploadedUrl,
        resourceType: "md",
        fileSize: blob.size,
        sourceType: "remote",
        sourceMetaInfo: JSON.stringify({ url: url.trim(), title: finalTitle }),
      });

      // 6. 添加索引任务
      await addVLIndexTask({
        resourceId: resource.id,
        projectId,
        mainDbName,
        originalPath: uploadedUrl,
        resourceName: resourceName,
        type: "full",
      });

      setProcessingStep("done");
      toast.success(t("resource.clipSuccess"));
      onSuccess();

      // 延迟关闭弹窗
      setTimeout(() => {
        onClose();
      }, 1000);
    } catch (err) {
      console.error("Clip URL failed:", err);
      setError({ cause: err });
      setProcessingStep("idle");
    }
  });

  const handleAnalyzeVideo = useMemoizedFn(() => {
    if (!videoUrl.trim()) {
      setVideoLocalError({ cause: new NotebookUiError("resource.enterVideo", "请输入视频链接") });
      return;
    }
    setVideoLocalError(null);
    void videoResolver.analyze(videoUrl);
  });

  const handleAddVideo = useMemoizedFn(async () => {
    const selection = videoResolver.selection();
    if (!selection) return;
    setVideoPhase("adding");
    videoResolver.setError(null);
    setVideoLocalError(null);

    try {
      await addVideoResource(selection);

      setVideoPhase("done");
      toast.success(t("resource.videoSuccess"));
      notifySuccess();

      setTimeout(() => {
        closeModal();
      }, 1000);
    } catch (err) {
      console.error("Add video failed:", err);
      setVideoLocalError({ cause: err });
      setVideoPhase("idle");
    }
  });

  const handleVideoBack = useMemoizedFn(() => {
    videoResolver.reset();
    videoBatch.reset();
    videoListPicker.reset();
    setVideoLocalError(null);
  });

  // 笔记：EntityPicker 的类型 → 资料里记录的笔记类型
  const NOTE_KINDS: EntityKind[] = ["card", "article", "project_item", "diary-moment"];
  const NOTE_TYPE: Record<string, string> = {
    card: "card",
    article: "article",
    project_item: "project-item",
    "diary-moment": "diary-moment",
  };
  const linkedContentIds = new Set(
    resources
      .filter(r => r.sourceType === "note" && r.sourceMetaInfo)
      .map(r => {
        try {
          return (JSON.parse(r.sourceMetaInfo ?? "") as NoteSourceMeta).contentId;
        } catch {
          return null;
        }
      })
  );

  const handleAddNotes = useMemoizedFn(async (picked: EntityCandidate[]) => {
    let added = 0;
    for (const item of picked) {
      if (!item.contentId) continue;
      const result = await ensureVLNoteResource({
        projectId,
        mainDbName,
        contentId: item.contentId,
        title: item.title.trim() || item.excerpt.slice(0, 16) || "未命名笔记",
        noteType: NOTE_TYPE[item.kind] ?? item.kind,
        originalId: item.id,
      });
      if (result.created) added++;
    }
    onSuccess();
    toast.success(
      added > 0 ? notebookCount("resource.notesAdded", added) : t("resource.notesExist")
    );
  });

  const busy =
    uploading ||
    (processingStep !== "idle" && processingStep !== "done") ||
    isAnalyzing ||
    videoStep === "adding" ||
    videoBatch.running;

  const handleDialogClose = useMemoizedFn(() => {
    if (busy) return;
    if (activeTab === "video" && videoProgress) videoBatch.finish();
    else closeModal();
  });

  const fileTab = (
    <div className="flex flex-col gap-3">
      <label
        className={cn(
          "border-line-1 rounded-tau-md hover:border-accent hover:bg-accent-soft/40 flex cursor-pointer flex-col items-center gap-2 border border-dashed px-6 py-8 text-center transition-colors",
          uploading && "pointer-events-none"
        )}
        onDragOver={event => {
          event.preventDefault();
          if (!uploading) event.dataTransfer.dropEffect = "copy";
        }}
        onDrop={event => {
          event.preventDefault();
          if (uploading) return;
          for (const file of Array.from(event.dataTransfer.files)) void handleUpload(file);
        }}
      >
        <input
          type="file"
          multiple
          className="hidden"
          accept={ACCEPTED_UPLOAD_TYPES}
          disabled={uploading}
          onChange={event => {
            for (const file of Array.from(event.target.files ?? [])) void handleUpload(file);
            event.target.value = "";
          }}
        />
        {uploading ? (
          <Spinner className="size-5" />
        ) : (
          <UploadIcon className="text-ink-2 size-5" strokeWidth={1.75} />
        )}
        <span className="text-tau-body text-ink-1 font-medium">
          {uploading ? t("resource.uploading") : t("resource.uploadDrop")}
        </span>
        <span className="text-tau-sm text-ink-3">{t("resource.formats")}</span>
      </label>
      {uploadedFiles.length > 0 && (
        <div className="flex flex-col gap-0.5">
          {uploadedFiles.map((fileName, index) => (
            <div key={index} className="text-tau-meta text-ink-2 flex items-center gap-2 px-1 py-1">
              <Check className="text-ok size-4 shrink-0" strokeWidth={2} />
              <span className="truncate">{fileName}</span>
            </div>
          ))}
          <p className="text-tau-sm text-ink-3 m-0 mt-1 px-1">{t("resource.processing")}</p>
        </div>
      )}
    </div>
  );

  const urlTab =
    processingStep === "done" ? (
      <StatusBlock tone="ok" text={t("resource.clipped")} sub={t("resource.indexing")} />
    ) : processingStep !== "idle" ? (
      <StatusBlock
        text={
          processingStep === "fetching"
            ? t("resource.fetching")
            : processingStep === "extracting"
              ? t("resource.extracting")
              : t("resource.saving")
        }
      />
    ) : (
      <div className="flex flex-col gap-3.5">
        <FieldRow label={t("resource.url")}>
          <ResourceSelectInput
            data-autofocus
            type="url"
            value={url}
            onChange={e => setUrl(e.target.value)}
            placeholder="https://example.com/article"
            onKeyDown={e => e.key === "Enter" && handleClipUrl()}
          />
        </FieldRow>
        <FieldRow label={t("resource.title")} hint={t("resource.titleHint")}>
          <ResourceSelectInput
            value={resourceTitle}
            onChange={e => setResourceTitle(e.target.value)}
            placeholder={t("resource.webTitle")}
            onKeyDown={e => e.key === "Enter" && handleClipUrl()}
          />
        </FieldRow>
        {error && (
          <ErrorNote
            title={t("resource.clipFailed")}
            text={notebookError(error.cause, "resource.clipRetry")}
          />
        )}
      </div>
    );

  const videoTab =
    videoStep === "done" ? (
      <StatusBlock tone="ok" text={t("resource.added")} sub={t("resource.videoBackground")} />
    ) : videoStep === "adding" ? (
      <StatusBlock text={t("resource.addingVideo")} />
    ) : videoStep === "config" && videoInfo ? (
      <div className="flex flex-col gap-3.5">
        <div className="flex items-center gap-3">
          {videoInfo.cover && (
            <LocalImage
              url={videoInfo.cover}
              alt={videoInfo.title}
              className="rounded-tau-sm h-[54px] w-24 shrink-0 object-cover"
            />
          )}
          <div className="min-w-0 flex-1">
            <div
              className="text-tau-body text-ink-1 truncate font-semibold"
              title={videoInfo.title}
            >
              {videoInfo.title}
            </div>
            <div className="text-tau-sm text-ink-3">{videoInfo.providerName}</div>
          </div>
        </div>
        {videoInfo.variants.length > 1 && (
          <FieldRow label={t("resource.resolution")}>
            <Select
              aria-label={t("resource.resolution")}
              value={videoResolver.variant}
              onValueChange={v => videoResolver.setVariant(v)}
              options={videoInfo.variants.map((item, index) => ({
                value: index,
                label: item.hint ? `${item.label} · ${item.hint}` : item.label,
              }))}
            />
          </FieldRow>
        )}
        {videoList && (
          <VideoListHint
            text={videoT("partOf", {
              label: videoList.label,
              title: videoList.title,
              count: videoList.items.length,
            })}
            action={videoT("pickMany")}
            onPick={() => videoListPicker.setPicking(true)}
          />
        )}
        {videoError && <ErrorNote text={videoError} />}
      </div>
    ) : (
      <div className="flex flex-col gap-3.5">
        {videoProviders.length === 0 ? (
          <p className="text-tau-meta text-ink-2 m-0">{t("resource.pluginHint")}</p>
        ) : (
          videoProviders.length > 1 && (
            <FieldRow label={t("resource.source")}>
              <Select
                aria-label={t("resource.videoSource")}
                value={activeVideoSource}
                onValueChange={value => {
                  setVideoSource(value);
                  videoResolver.setError(null);
                  setVideoLocalError(null);
                }}
                options={videoProviders.map(provider => ({
                  value: provider.id,
                  label: provider.name,
                }))}
              />
            </FieldRow>
          )
        )}
        <FieldRow label={t("resource.videoLink")}>
          <ResourceSelectInput
            data-autofocus
            ref={videoInputRef}
            type="url"
            value={videoUrl}
            onChange={e => {
              setVideoUrl(e.target.value);
              videoResolver.setError(null);
              setVideoLocalError(null);
            }}
            placeholder={t("resource.pasteVideo")}
            disabled={isAnalyzing || !activeVideoSource}
            onKeyDown={e => e.key === "Enter" && !isAnalyzing && handleAnalyzeVideo()}
          />
        </FieldRow>
        {videoError && <ErrorNote text={videoError} />}
      </div>
    );

  const linkedPdfIds = useMemo(
    () =>
      resources
        .map(r => parsePdfResourceMeta(r.sourceMetaInfo)?.pdfId)
        .filter((id): id is number => typeof id === "number" && id > 0),
    [resources]
  );

  const handleAddFromPdfLibrary = useMemoizedFn(async (pdf: Pdf) => {
    const scope = captureMaterialActionScope({
      databaseName: mainDbName,
      connectionId,
      signal: sessionRef.current?.signal ?? AbortSignal.abort(),
    });
    const commands = bindDatabaseCommands({ createVLResource, addVLIndexTask }, scope);
    assertMaterialActionActive(scope);
    const originalPath = pdf.isLocal ? pdf.filePath : pdf.remoteUrl;
    if (!originalPath) {
      toast.error(t("resource.addFailed"));
      return;
    }
    const baseName = pdf.fileName?.trim() || `${(pdf.title || "PDF").trim()}.pdf`;
    const resourceName = baseName.toLowerCase().endsWith(".pdf") ? baseName : `${baseName}.pdf`;
    const resource = await commands.createVLResource({
      projectId,
      name: resourceName,
      originalPath,
      resourceType: "pdf",
      sourceType: pdf.isLocal ? "local" : "remote",
      sourceMetaInfo: serializePdfResourceMeta({
        pdfId: pdf.id,
        linkedFrom: "library",
      }),
    });
    assertMaterialActionActive(scope);
    await commands.addVLIndexTask({
      resourceId: resource.id,
      projectId,
      mainDbName,
      originalPath,
      resourceName,
      type: "full",
    });
    assertMaterialActionActive(scope);
    setPdfPickerOpen(false);
    onSuccess();
    toast.success(t("resource.pdfLibraryAdded", { name: resourceName }));
  });

  const pdfLibraryTab = (
    <div className="flex flex-col items-center gap-3 px-6 py-6 text-center">
      <BookOpen className="text-ink-2 size-5" strokeWidth={1.75} />
      <p className="text-tau-meta text-ink-2 m-0 max-w-[36ch] leading-relaxed">
        {t("resource.pickPdfHint")}
      </p>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          onClose();
          setPdfPickerOpen(true);
        }}
      >
        {t("resource.pickPdf")}
      </Button>
    </div>
  );

  const noteTab = (
    <div className="flex flex-col items-center gap-3 px-6 py-6 text-center">
      <NotebookPen className="text-ink-2 size-5" strokeWidth={1.75} />
      <p className="text-tau-meta text-ink-2 m-0 max-w-[34ch] leading-relaxed">
        {t("resource.pickNotesHint")}
      </p>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          onClose();
          setPickerOpen(true);
        }}
      >
        {t("resource.pickNotes")}
      </Button>
    </div>
  );

  const footer = (() => {
    if (videoListMode && videoList) {
      return (
        <VideoBatchDialogFooter
          rows={videoBatch.rows}
          running={videoBatch.running}
          selectedCount={videoListPicker.selected.size}
          onBack={() =>
            videoList.current === undefined ? handleVideoBack() : videoListPicker.setPicking(false)
          }
          onAdd={() => void videoBatch.run(videoList, videoListPicker.selectedIndexes)}
          onStop={videoBatch.stop}
          onFinish={videoBatch.finish}
          onRetryFailed={indexes => void videoBatch.run(videoList, indexes)}
        />
      );
    }
    if (activeTab === "url" && processingStep === "idle")
      return (
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="sm" disabled={!url.trim()} onClick={handleClipUrl}>
            {t("resource.clip")}
          </Button>
        </>
      );
    if (activeTab === "video" && videoStep === "input")
      return (
        <>
          <Button variant="secondary" size="sm" disabled={isAnalyzing} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={isAnalyzing}
            loadingText={t("resource.parsing")}
            disabled={!videoUrl.trim() || !activeVideoSource}
            onClick={handleAnalyzeVideo}
          >
            {t("resource.parseVideo")}
          </Button>
        </>
      );
    if (activeTab === "video" && videoStep === "config")
      return (
        <>
          <Button variant="secondary" size="sm" onClick={handleVideoBack}>
            {t("common.back")}
          </Button>
          <Button variant="primary" size="sm" onClick={handleAddVideo}>
            {t("resource.add")}
          </Button>
        </>
      );
    return (
      <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>
        {uploadedFiles.length > 0 || processingStep === "done" || videoStep === "done"
          ? t("common.done")
          : t("common.cancel")}
      </Button>
    );
  })();

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={next => !next && handleDialogClose()}
        title={videoListMode ? videoBatchHeader.title : t("resource.addTitle")}
        subtitle={videoListMode ? videoBatchHeader.subtitle : undefined}
        icon={
          videoListMode ? (
            <Clapperboard className="size-4" strokeWidth={1.75} />
          ) : (
            <Plus className="size-4" strokeWidth={1.75} />
          )
        }
        width={videoListMode ? 560 : 540}
        locked={busy}
        footer={footer}
      >
        <DialogBody>
          {/* 隐藏的 Webview：加载需要执行脚本才能拿到正文的网页 */}
          {webviewUrl && (
            <div className="absolute -left-[9999px] h-px w-px overflow-hidden">
              <Webview
                ref={webviewRef}
                src={webviewUrl}
                onLoad={handleWebviewLoad}
                onError={handleWebviewError}
              />
            </div>
          )}
          {videoListMode && videoList ? (
            <VideoBatchDialogContent
              list={videoList}
              rows={videoBatch.rows}
              selected={videoListPicker.selected}
              allSelected={videoListPicker.allSelected}
              onToggle={videoListPicker.toggle}
              onToggleAll={videoListPicker.toggleAll}
            />
          ) : (
            <div className="flex flex-col gap-4">
              <Segmented
                label={t("resource.resourceSource")}
                size="md"
                value={activeTab}
                onValueChange={v => setActiveTab(v as TabType)}
                disabled={busy}
              >
                <Segmented.Item value="file" icon={FileText} label={t("resource.file")} />
                {isElectron && (
                  <Segmented.Item value="pdf" icon={BookOpen} label={t("resource.pdfLibrary")} />
                )}
                <Segmented.Item value="url" icon={Globe} label={t("resource.web")} />
                <Segmented.Item value="video" icon={Clapperboard} label={t("resource.video")} />
                <Segmented.Item value="note" icon={NotebookPen} label={t("kind.note")} />
              </Segmented>
              {activeTab === "file" && fileTab}
              {activeTab === "pdf" && pdfLibraryTab}
              {activeTab === "url" && urlTab}
              {activeTab === "video" && videoTab}
              {activeTab === "note" && noteTab}
            </div>
          )}
        </DialogBody>
      </Dialog>
      <EntityPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title={t("resource.addNotes")}
        kinds={NOTE_KINDS}
        isLinked={c => c.contentId !== null && linkedContentIds.has(c.contentId)}
        confirmLabel={t("resource.add")}
        onConfirm={async picked => {
          try {
            await handleAddNotes(picked);
          } catch (err) {
            toast.error(notebookError(err, "resource.addFailed"));
            throw err;
          }
        }}
      />
      {pdfPickerOpen && (
        <SelectPdfDialog
          open={pdfPickerOpen}
          title={t("resource.pickPdfTitle")}
          excludeIds={linkedPdfIds}
          onCancel={() => setPdfPickerOpen(false)}
          onConfirm={async pdf => {
            try {
              await handleAddFromPdfLibrary(pdf);
            } catch (err) {
              toast.error(notebookError(err, "resource.addFailed"));
              throw err;
            }
          }}
        />
      )}
    </>
  );
});

AddResourceModal.displayName = "AddResourceModal";

/** 字段：12px 淡墨标签 + 可选提示，控件在下 */
function FieldRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  useNotebookI18n();
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex items-center gap-2">
        <span className="text-ink-2 text-[12px]">{label}</span>
        {hint && <span className="text-ink-3 text-[11.5px]">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

/** 处理中 / 完成：居中一枚图标 + 一句话 */
function StatusBlock({ text, sub, tone }: { text: string; sub?: string; tone?: "ok" }) {
  useNotebookI18n();
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      {tone === "ok" ? (
        <span className="bg-ok-soft text-ok grid size-9 place-items-center rounded-full">
          <Check className="size-4" strokeWidth={2} />
        </span>
      ) : (
        <Spinner className="size-5" />
      )}
      <span className="text-tau-body text-ink-1 font-medium">{text}</span>
      {sub && <span className="text-tau-sm text-ink-3">{sub}</span>}
    </div>
  );
}

function ErrorNote({ title, text }: { title?: string; text: string }) {
  useNotebookI18n();
  return (
    <div className="bg-danger-soft text-danger text-tau-meta rounded-tau-sm px-3.5 py-2.5">
      {title && <div className="font-medium">{title}</div>}
      <div className={cn(title && "text-danger/85 text-tau-sm mt-0.5")}>{text}</div>
    </div>
  );
}

export default AddResourceModal;
