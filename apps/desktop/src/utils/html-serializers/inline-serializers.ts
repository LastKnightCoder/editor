import { escapeHtml } from "@tau/shared/escape-html";
import { HtmlSerializer } from "../htmlSerializerRegistry";
import { renderInlineMath } from "./mathjax-renderer";

/**
 * Inline element serializers
 */
export const inlineSerializers: HtmlSerializer[] = [
  // Link
  {
    type: "link",
    isBlock: false,
    toHtml: (element, childrenHtml) => {
      const url = element.url || "#";
      return `<a href="${url}" class="link">${childrenHtml}</a>`;
    },
  },

  // Inline Math (using MathJax SVG for WeChat compatibility)
  {
    type: "inline-math",
    isBlock: false,
    toHtml: async element => {
      const tex = element.tex || "";
      const svgHtml = await renderInlineMath(tex);
      return `<span class="inline-math">${svgHtml}</span>`;
    },
  },

  // Inline Image
  {
    type: "inline-image",
    isBlock: false,
    toHtml: element => {
      const url = element.url || "";
      const alt = element.alt || "";
      return `<img src="${url}" alt="${alt}" class="inline-image" />`;
    },
  },

  // Underline
  {
    type: "underline",
    isBlock: false,
    toHtml: (element, childrenHtml) => {
      const color = element.color || "default";
      const lineType = element.lineType || "solid";
      return `<span class="underline underline-${color} underline-${lineType}">${childrenHtml}</span>`;
    },
  },

  // Styled Text
  {
    type: "styled-text",
    isBlock: false,
    toHtml: (element, childrenHtml) => {
      const color = element.color || "yellow";
      return `<span class="styled-text styled-text-${color}">${childrenHtml}</span>`;
    },
  },

  // Keyboard Key
  {
    type: "kbd",
    isBlock: false,
    toHtml: (_element, childrenHtml) => {
      return `<kbd class="kbd">${childrenHtml}</kbd>`;
    },
  },

  // Emoji
  {
    type: "emoji",
    isBlock: false,
    toHtml: element => {
      return element.nativeEmoji || element.emoji || "";
    },
  },

  // Annotation (Footnote)
  {
    type: "annotation",
    isBlock: false,
    toHtml: element => {
      const content = element.content || "";
      // Escape the content for HTML attribute
      const escapedContent = content
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      return `<sup class="annotation" title="${escapedContent}">[注]</sup>`;
    },
  },

  // 缺少 HTML 插件时保留行内源码。
  {
    type: "html-inline",
    isBlock: false,
    toHtml: element => {
      const html = element.html || "";
      const escaped = html.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return `<code class="html-source">${escaped}</code>`;
    },
  },

  // Comment
  {
    type: "comment",
    isBlock: false,
    toHtml: (element, childrenHtml) => {
      const note = element.note || "";
      const escapedNote = note
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      return `<span class="comment" title="${escapedNote}">${childrenHtml}</span>`;
    },
  },

  {
    type: "chat-ref",
    isBlock: false,
    toHtml: element => {
      const label = `${element.label || element.title || "无标题对话"}${element.turn ? ` · 第 ${element.turn} 轮` : ""}`;
      const escaped = label.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return `<span class="chat-ref">${escaped}</span>`;
    },
  },

  {
    type: "content-link",
    isBlock: false,
    toHtml: (element, childrenHtml) => {
      return `<span class="content-link">${childrenHtml || escapeHtml(element.contentTitle || "正文引用")}</span>`;
    },
  },

  {
    type: "vl-citation",
    isBlock: false,
    toHtml: element => {
      const label =
        (typeof element.label === "string" && element.label.trim()) ||
        (typeof element.resourceName === "string" && element.resourceName.trim()) ||
        (typeof element.resourceId === "number" ? `#${element.resourceId}` : "资料引用");
      return `<span class="vl-citation">[${escapeHtml(label)}]</span>`;
    },
  },
];
