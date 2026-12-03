/**
 * 网页剪藏 DOM 提取与图片会话代拉：
 * - 从当前已登录、已渲染的页面提取干净正文 HTML（支持用户手动重选任意区块）；
 * - 归一懒加载图片属性与相对链接；
 * - 在浏览器会话上下文中拉取正文图片（解决公众号/知乎等防盗链），单张失败自动降级原链；
 * - 提供本地快速 Markdown 转换，支持离线或随时一键「复制 Markdown」。
 */
import {
  CLIP_IMAGE_MAX_BYTES,
  type ClipUploadImageParams,
  type ClipUploadImageResult,
} from "@tau/shared/browser-companion";
import { findContentRoot } from "./extract";

export interface ExtractedClipSource {
  title: string;
  author: string;
  html: string;
  wordCount: number;
  imageUrls: string[];
}

const REMOVE_SELECTORS =
  "script, style, noscript, template, iframe, object, embed, form, input, textarea, select, button, canvas, tau-companion, [aria-hidden='true']";
const BODY_NOISE_SELECTORS =
  "nav, footer, aside, header, [role='navigation'], [role='banner'], [role='contentinfo']";

const LAZY_IMG_ATTRS = [
  "data-src",
  "data-original",
  "data-actualsrc",
  "data-lazy-src",
  "data-origin-src",
];

const toAbsoluteUrl = (raw: string | null | undefined, base: string): string | null => {
  const value = raw?.trim();
  if (
    !value ||
    value.startsWith("data:") ||
    value.startsWith("javascript:") ||
    value.startsWith("blob:")
  )
    return null;
  try {
    const resolved = new URL(value, base);
    return resolved.protocol === "http:" || resolved.protocol === "https:" ? resolved.href : null;
  } catch {
    return null;
  }
};

const pickPageAuthor = (doc: Document): string => {
  const meta =
    doc.querySelector("meta[name='author']")?.getAttribute("content") ||
    doc.querySelector("meta[property='article:author']")?.getAttribute("content") ||
    doc.querySelector("[rel='author']")?.textContent ||
    "";
  return meta.replace(/\s+/g, " ").trim().slice(0, 80);
};

const pickPageTitle = (doc: Document): string => {
  const og = doc.querySelector("meta[property='og:title']")?.getAttribute("content")?.trim();
  const h1 = doc.querySelector("article h1, main h1, h1")?.textContent?.replace(/\s+/g, " ").trim();
  return (og || h1 || doc.title || "").trim();
};

/** 克隆并清洗选定根节点，返回适合交给 Tau 剪藏的精简 HTML 与正文图片列表 */
export function extractClipSource(
  doc: Document = document,
  customRoot?: Element | null
): ExtractedClipSource {
  const baseUrl = doc.location?.href || "https://example.com/";
  const root = customRoot && doc.contains(customRoot) ? customRoot : findContentRoot(doc);
  const clone = doc.createElement("div");
  clone.append(root.cloneNode(true));

  clone.querySelectorAll(REMOVE_SELECTORS).forEach(el => el.remove());
  if (!customRoot && root === doc.body) {
    clone.querySelectorAll(BODY_NOISE_SELECTORS).forEach(el => el.remove());
  }

  // 清除内联样式与多余事件属性，减小传给模型的 HTML 噪音
  clone.querySelectorAll("*").forEach(el => {
    el.removeAttribute("style");
    for (const attr of [...el.attributes]) {
      if (attr.name.startsWith("on")) el.removeAttribute(attr.name);
    }
  });

  // 归一超链接
  clone.querySelectorAll("a[href]").forEach(anchor => {
    const abs = toAbsoluteUrl(anchor.getAttribute("href"), baseUrl);
    if (abs) anchor.setAttribute("href", abs);
    else anchor.removeAttribute("href");
  });

  // 归一图片（优先懒加载真实地址）并收集去重图片列表
  const imageSet = new Set<string>();
  clone.querySelectorAll("img").forEach(img => {
    let resolved: string | null = null;
    for (const attr of LAZY_IMG_ATTRS) {
      resolved = toAbsoluteUrl(img.getAttribute(attr), baseUrl);
      if (resolved) break;
    }
    if (!resolved) {
      resolved = toAbsoluteUrl(img.getAttribute("src"), baseUrl);
    }
    if (!resolved) {
      img.remove();
      return;
    }
    img.setAttribute("src", resolved);
    img.removeAttribute("srcset");
    for (const attr of LAZY_IMG_ATTRS) img.removeAttribute(attr);
    imageSet.add(resolved);
  });

  const text = (clone.textContent ?? "").replace(/\s+/g, " ").trim();
  return {
    title: pickPageTitle(doc),
    author: pickPageAuthor(doc),
    html: clone.innerHTML,
    wordCount: text.length,
    imageUrls: [...imageSet],
  };
}

/** 从 URL 推测文件名 */
const guessFileName = (url: string, mimeType: string, index: number): string => {
  const extByMime: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/svg+xml": "svg",
    "image/avif": "avif",
  };
  const ext = extByMime[mimeType.toLowerCase()] ?? "png";
  try {
    const seg = new URL(url).pathname.split("/").pop() ?? "";
    const clean = seg.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 60);
    if (clean && /\.[a-z0-9]{2,5}$/i.test(clean)) return clean;
  } catch {
    // 忽略无效路径
  }
  return `clip-${index + 1}.${ext}`;
};

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : "";
      const comma = value.indexOf(",");
      resolve(comma >= 0 ? value.slice(comma + 1) : value);
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });

async function fetchImageBlob(url: string, signal?: AbortSignal): Promise<Blob | null> {
  for (const credentials of ["include", "omit"] as const) {
    try {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(15_000);
      const response = await fetch(url, {
        credentials,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) continue;
      if (Number(response.headers.get("content-length")) > CLIP_IMAGE_MAX_BYTES) {
        await response.body?.cancel();
        return null;
      }
      const reader = response.body?.getReader();
      if (!reader) continue;
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > CLIP_IMAGE_MAX_BYTES) {
            await reader.cancel();
            return null;
          }
          chunks.push(new Uint8Array(value));
        }
      } finally {
        reader.releaseLock();
      }
      const blob = new Blob(chunks, {
        type: response.headers.get("content-type")?.split(";")[0] ?? "",
      });
      if (!blob.size) continue;
      if (
        blob.type &&
        !blob.type.startsWith("image/") &&
        blob.type !== "application/octet-stream"
      ) {
        continue;
      }
      return blob;
    } catch {
      // 跨域或网络错误时尝试无凭证或降级保留原链
    }
  }
  return null;
}

/**
 * 在当前浏览器会话中并发拉取正文图片并上传至 Tau 资源库。
 * 单张拉取或上传失败自动跳过、保留原链，不阻断整页剪藏。
 */
export async function uploadClipImages(
  urls: string[],
  uploadImage: (params: Omit<ClipUploadImageParams, "contextId">) => Promise<ClipUploadImageResult>,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  if (!urls.length) return map;

  const CONCURRENCY = 3;
  let cursor = 0;
  let done = 0;
  let failed = 0;

  const worker = async () => {
    while (cursor < urls.length && !signal?.aborted) {
      const index = cursor++;
      const url = urls[index];
      try {
        const blob = await fetchImageBlob(url, signal);
        if (blob) {
          const mimeType = blob.type && blob.type.startsWith("image/") ? blob.type : "image/png";
          const dataBase64 = await blobToBase64(blob);
          const fileName = guessFileName(url, mimeType, index);
          const uploaded = await uploadImage({ dataBase64, mimeType, fileName });
          if (uploaded?.url) map[url] = uploaded.url;
          else failed++;
        } else failed++;
      } catch {
        failed++;
        // 单图失败降级原链
      } finally {
        done += 1;
        onProgress?.(done, urls.length);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, urls.length) }, worker));
  if (failed && !signal?.aborted)
    console.warn("[browser-companion] 部分图片保留原链接", { failed, total: urls.length });
  return map;
}

/** 轻量本地 DOM → Markdown，用于「复制 Markdown」（离线可用） */
export function extractQuickMarkdown(
  doc: Document = document,
  customRoot?: Element | null
): string {
  const source = extractClipSource(doc, customRoot);
  const container = doc.createElement("div");
  container.innerHTML = source.html;

  const inlineOf = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\s+/g, " ");
    if (!(node instanceof Element)) return "";
    const tag = node.tagName.toLowerCase();
    if (tag === "br") return "\n";
    if (tag === "img") {
      const src = node.getAttribute("src") ?? "";
      const alt = (node.getAttribute("alt") ?? "").replace(/[\[\]]/g, "");
      return src ? `![${alt}](${src})` : "";
    }
    const inner = [...node.childNodes].map(inlineOf).join("");
    if (tag === "code") return inner.trim() ? `\`${inner.trim()}\`` : "";
    if (tag === "strong" || tag === "b") return inner.trim() ? `**${inner.trim()}**` : "";
    if (tag === "em" || tag === "i") return inner.trim() ? `*${inner.trim()}*` : "";
    if (tag === "a") {
      const href = node.getAttribute("href");
      const label = inner.trim();
      return href && label ? `[${label}](${href})` : label;
    }
    return inner;
  };

  const blocks: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = inlineOf(node).trim();
      if (text) blocks.push(text);
      return;
    }
    if (!(node instanceof Element)) return;
    const tag = node.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const text = inlineOf(node).trim();
      if (text) blocks.push(`${"#".repeat(level)} ${text}`);
      return;
    }
    if (tag === "pre") {
      const code = node.textContent ?? "";
      const lang =
        node.querySelector("code")?.className.match(/language-([a-z0-9_-]+)/i)?.[1] ?? "";
      if (code.trim()) blocks.push(`\`\`\`${lang}\n${code.replace(/\n+$/, "")}\n\`\`\``);
      return;
    }
    if (tag === "blockquote") {
      const text = inlineOf(node).trim();
      if (text) {
        blocks.push(
          text
            .split("\n")
            .map(line => `> ${line.trim()}`)
            .join("\n")
        );
      }
      return;
    }
    if (tag === "ul" || tag === "ol") {
      const items = [...node.children]
        .filter(child => child.tagName.toLowerCase() === "li")
        .map((li, index) => {
          const text = inlineOf(li).trim();
          return text ? `${tag === "ol" ? `${index + 1}.` : "-"} ${text}` : "";
        })
        .filter(Boolean);
      if (items.length) blocks.push(items.join("\n"));
      return;
    }
    if (tag === "p" || tag === "figcaption") {
      const text = inlineOf(node).trim();
      if (text) blocks.push(text);
      return;
    }
    if (tag === "img") {
      const md = inlineOf(node).trim();
      if (md) blocks.push(md);
      return;
    }
    if (tag === "hr") {
      blocks.push("---");
      return;
    }
    for (const child of node.childNodes) walk(child);
  };

  walk(container);
  const titleLine = source.title ? `# ${source.title}\n\n` : "";
  const url = doc.location?.href ?? "";
  const footer = url ? `\n\n[${source.title || url}](${url})` : "";
  return `${titleLine}${blocks.join("\n\n")}${footer}`.trim();
}
