import { notebookTranslator } from "../../i18n";
/** 资料类型 → 图标 / 打开方式（目录与阅读区共用） */

import {
  AudioLines,
  Clapperboard,
  FileText,
  Globe,
  Highlighter,
  Image,
  NotebookPen,
  type LucideIcon,
} from "lucide-react";
import { isElectron } from "@/electron";
import type { VLResource, VLResourceType } from "@/types/vibe-learning";
import { remoteResourceToLocal } from "@/utils";
import { openFileWithDefaultApp } from "@/commands/file";
import { openExternal } from "@/commands/extra";
import { toast } from "@tau/ui";

export function resourceIcon(resource: VLResource): LucideIcon {
  if (resource.sourceType === "note") return NotebookPen;
  if (resource.sourceType === "material") return Highlighter;
  switch (resource.resourceType) {
    case "audio":
      return AudioLines;
    case "video":
      return Clapperboard;
    case "image":
      return Image;
    case "html":
      return Globe;
    default:
      return FileText;
  }
}

/** 文档类：页内显示转换后的文本，原件用系统默认程序打开 */
export const DOCUMENT_TYPES: VLResourceType[] = [
  "pdf",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "xls",
  "xlsx",
  "txt",
  "md",
  "other",
];

/** 可直接在阅读区原生渲染的媒体类资料 */
export const INLINE_MEDIA_TYPES: readonly VLResourceType[] = ["video", "audio", "html", "image"];

export const isInlineMediaType = (type: VLResourceType) => INLINE_MEDIA_TYPES.includes(type);

export const isAudioVideoType = (type: VLResourceType) => type === "video" || type === "audio";

/** 笔记与外部材料资源没有原件文件 */
export const isDocument = (resource: VLResource) =>
  resource.sourceType !== "note" &&
  resource.sourceType !== "material" &&
  DOCUMENT_TYPES.includes(resource.resourceType);

/** 能在阅读区打开：音视频 / 网页 / 图片 / 笔记 / 外部材料 / 桌面端原件 PDF，以及已转换出文本的文档 */
export const canOpenInStage = (resource: VLResource) =>
  resource.sourceType === "note" ||
  resource.sourceType === "material" ||
  isInlineMediaType(resource.resourceType) ||
  (isElectron && resource.resourceType === "pdf" && Boolean(resource.originalPath)) ||
  (isDocument(resource) && !!resource.markdownPath);

export async function openResourceExternally(resource: VLResource) {
  try {
    // 网页剪藏资源原件指向原网页链接，而非转换后的本地 Markdown 副本
    if (resource.sourceType === "remote" && resource.sourceMetaInfo) {
      try {
        const meta = JSON.parse(resource.sourceMetaInfo) as { url?: unknown };
        if (typeof meta.url === "string" && /^https?:\/\//i.test(meta.url)) {
          await openExternal(meta.url);
          return;
        }
      } catch {
        // 元信息损坏时回退到本地文件打开
      }
    }
    const localPath = await remoteResourceToLocal(resource.originalPath);
    await openFileWithDefaultApp(localPath);
  } catch (error) {
    console.error("Open file failed:", error);
    toast.error(notebookTranslator.t("resource.openFailed"));
  }
}
