import { Node, type Editor, type Element } from "slate";
import { ReactEditor } from "slate-react";
import { editorT } from "../../../i18n-runtime";
import type { DragPreviewData, ElementDragSpec } from "../../api/drag";
import type { ExtensionAssembly } from "../../kit/ExtensionAssembly";

const MAX_INLINE_TEXT = 140;
const MAX_CODE_LINE = 80;

export function truncateInlineText(raw: string, maxLen = MAX_INLINE_TEXT): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen).trimEnd()}…`;
}

export function truncateCodePreview(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter(line => line.trim().length > 0)
    .slice(0, 2)
    .map(line => (line.length > MAX_CODE_LINE ? `${line.slice(0, MAX_CODE_LINE)}…` : line));
  return lines.join("\n");
}

function readDomFallback(
  editor: Editor,
  element: Element
): { text?: string; thumbnail?: string } | undefined {
  let dom: HTMLElement;
  try {
    dom = ReactEditor.toDOMNode(editor, element);
  } catch {
    return undefined;
  }

  let thumbnail: string | undefined;
  const img = dom.querySelector("img");
  if (img) {
    const src = img.currentSrc || img.getAttribute("src") || "";
    if (src && !src.startsWith("data:image/gif;base64,R0lGODlhAQAB")) {
      thumbnail = src;
    }
  }

  let collected = "";
  const doc = dom.ownerDocument;
  if (doc && typeof doc.createTreeWalker === "function") {
    const walker = doc.createTreeWalker(dom, 4 /* NodeFilter.SHOW_TEXT */);
    while (collected.length < MAX_INLINE_TEXT + 20) {
      const node = walker.nextNode();
      if (!node) break;
      const parent = node.parentElement;
      if (parent?.closest('[data-drag-handle], [aria-hidden="true"], script, style')) continue;
      const chunk = node.textContent?.trim();
      if (chunk) {
        collected = collected ? `${collected} ${chunk}` : chunk;
      }
    }
  }

  const text = collected ? truncateInlineText(collected) : undefined;
  return text || thumbnail ? { text, thumbnail } : undefined;
}

function lookupBlockPanelLabel(
  editor: Editor,
  element: Element,
  assembly: ExtensionAssembly | undefined
): string | undefined {
  const owner = assembly?.getElementOwner(element.type);
  if (!owner?.blockPanel) return undefined;
  try {
    const items =
      typeof owner.blockPanel === "function" ? owner.blockPanel(editor) : owner.blockPanel;
    const title = items[0]?.title;
    return typeof title === "string" && title.trim() ? title.trim() : undefined;
  } catch {
    return undefined;
  }
}

const DIRECT_THUMBNAIL_PATTERN = /^(https?:|data:|blob:|file:|\/)/i;

/**
 * 三层零配置预览摘要解析：
 * 1. 元素 drag.preview() 声明；
 * 2. Slate 节点文本 / 渲染 DOM 可见文本与图片缩略图；
 * 3. 所属扩展块面板标题 → 内核通用块标签。
 */
export function resolveDragPreview(params: {
  editor: Editor;
  element: Element;
  dragSpec: ElementDragSpec;
  assembly?: ExtensionAssembly;
}): DragPreviewData {
  const { editor, element, dragSpec, assembly } = params;

  let declared: DragPreviewData | undefined;
  if (dragSpec.preview) {
    try {
      declared = dragSpec.preview(element, editor);
    } catch (error) {
      console.error(`[editor] drag.preview 出错 (${element.type}):`, error);
    }
  }

  const variant = declared?.variant ?? "text";
  let label = declared?.label?.trim() || undefined;
  let text = declared?.text
    ? variant === "code"
      ? truncateCodePreview(declared.text)
      : truncateInlineText(declared.text)
    : undefined;
  let thumbnail = declared?.thumbnail?.trim() || undefined;
  const meta = declared?.meta?.trim() || undefined;
  const icon = declared?.icon;

  // 声明了非浏览器直连路径（如本地资源键）或图标为图片时，优先复用页面里已解码的 <img> currentSrc
  if (thumbnail && !DIRECT_THUMBNAIL_PATTERN.test(thumbnail)) {
    const domThumb = readDomFallback(editor, element)?.thumbnail;
    thumbnail = domThumb || undefined;
  } else if (!thumbnail && icon === "image") {
    const domThumb = readDomFallback(editor, element)?.thumbnail;
    if (domThumb) thumbnail = domThumb;
  }

  // 未声明正文和缩略图时先取 Slate 节点文本；仅当扩展完全未声明 preview 时再从渲染 DOM 兜底，避免抓到块内工具条文字
  if (!text && !thumbnail) {
    const slateText = truncateInlineText(Node.string(element));
    if (slateText) {
      text = slateText;
    } else if (!declared) {
      const domFallback = readDomFallback(editor, element);
      if (domFallback?.thumbnail) thumbnail = domFallback.thumbnail;
      if (domFallback?.text) text = domFallback.text;
    }
  }

  if (!label && !text && !thumbnail) {
    label =
      lookupBlockPanelLabel(editor, element, assembly) ??
      editorT(editor, "core.drag.blockFallback");
  } else if (!label && !text && thumbnail) {
    label = lookupBlockPanelLabel(editor, element, assembly);
  }

  return {
    ...(label ? { label } : {}),
    ...(text ? { text } : {}),
    ...(variant !== "text" ? { variant } : {}),
    ...(thumbnail ? { thumbnail } : {}),
    ...(meta ? { meta } : {}),
    ...(icon ? { icon } : {}),
  };
}
