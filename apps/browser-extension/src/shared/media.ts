/**
 * 在线 PDF 与视频网页识别、文件名推断、时间戳格式化与链接构造（扩展共用纯函数）。
 */
import { normalizeWebPageUrl } from "@tau/shared/browser-companion";
import { pageKeyOf } from "./messages";

export type VideoPlatform = "bilibili" | "youtube" | "direct";

const DIRECT_VIDEO_EXT = /\.(?:mp4|webm|mov|m4v|ogv|ogg|m3u8)$/i;

/** 判断链接是否指向在线 PDF（含常见学术论文 PDF 路由） */
export function isPdfUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if (/\.pdf$/i.test(path)) return true;
  if (host === "arxiv.org" && /^\/pdf\/[^/]+/i.test(path)) return true;
  if (host === "openreview.net" && path === "/pdf") return true;
  if (host === "aclanthology.org" && /\.pdf$/i.test(path)) return true;
  if (host === "biorxiv.org" || host === "medrxiv.org" || host.endsWith(".biorxiv.org")) {
    if (/\.full\.pdf$/i.test(path)) return true;
  }
  return false;
}

/** 推断干净的 PDF 文件名（带 .pdf 后缀） */
export function inferPdfFileName(url: string, fallbackTitle?: string): string {
  const cleanTitle = (fallbackTitle ?? "")
    .replace(/\.pdf$/i, "")
    .replace(/\s*[-–|·]\s*(?:arXiv|OpenReview|PDF).*$/i, "")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleanTitle && !/^https?:\/\//i.test(cleanTitle)) {
    return `${cleanTitle.slice(0, 120)}.pdf`;
  }
  try {
    const parsed = new URL(url);
    const idParam = parsed.searchParams.get("id");
    const last = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() ?? "");
    const candidate = last && last.toLowerCase() !== "pdf" ? last : idParam || parsed.hostname;
    const safe = candidate.replace(/[\\/:*?"<>|]/g, "_").trim();
    if (!safe) return "document.pdf";
    return /\.pdf$/i.test(safe) ? safe : `${safe}.pdf`;
  } catch {
    return "document.pdf";
  }
}

export function isDirectVideoUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return DIRECT_VIDEO_EXT.test(parsed.pathname);
  } catch {
    return false;
  }
}

/** 识别支持送到 Tau 视频笔记的视频网页平台 */
export function detectVideoPlatform(raw: string): VideoPlatform | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  if (
    (host === "bilibili.com" || host.endsWith(".bilibili.com")) &&
    /^\/video\/[^/]+/i.test(path)
  ) {
    return "bilibili";
  }
  if (
    ((host === "youtube.com" || host.endsWith(".youtube.com")) &&
      ((path === "/watch" && Boolean(parsed.searchParams.get("v"))) ||
        /^\/(?:shorts|live)\/[^/]+/i.test(path))) ||
    (host === "youtu.be" && path.length > 1)
  ) {
    return "youtube";
  }
  if (DIRECT_VIDEO_EXT.test(path)) return "direct";
  return null;
}

/** 秒数 → mm:ss 或 h:mm:ss */
export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 构造带精准播放秒数的跳转链接（B 站 ?t=秒，YouTube ?t=秒s，其余网页 #t=秒） */
export function buildTimestampUrl(pageUrl: string, seconds: number): string {
  const sec = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const canonical = normalizeWebPageUrl(pageUrl) ?? pageKeyOf(pageUrl);
  let parsed: URL;
  try {
    parsed = new URL(canonical);
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  const platform = detectVideoPlatform(canonical);
  if (platform === "bilibili") {
    parsed.searchParams.set("t", String(sec));
    parsed.hash = "";
    return parsed.toString();
  }
  if (platform === "youtube") {
    parsed.searchParams.set("t", `${sec}s`);
    parsed.hash = "";
    return parsed.toString();
  }
  parsed.hash = `t=${sec}`;
  return parsed.toString();
}

const parseTimeToken = (raw: string | null): number | null => {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  if (/^\d+s$/i.test(trimmed)) return Number(trimmed.slice(0, -1));
  const match = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i);
  if (match && (match[1] || match[2] || match[3])) {
    return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  }
  return null;
};

/** 判断链接是否指向当前同一视频页的时间戳，返回目标秒数供就地 seek */
export function parseTimestampFromUrl(href: string, currentPageUrl: string): number | null {
  let target: URL;
  let current: URL;
  try {
    target = new URL(href);
    current = new URL(currentPageUrl);
  } catch {
    return null;
  }
  if (target.origin !== current.origin || target.pathname !== current.pathname) return null;

  const platform = detectVideoPlatform(currentPageUrl);
  const pageIdentity = (url: URL) => {
    const page = new URL(url);
    page.hash = "";
    if (platform === "youtube" || platform === "bilibili") page.searchParams.delete("t");
    if (platform === "bilibili" && !page.searchParams.has("p")) page.searchParams.set("p", "1");
    return normalizeWebPageUrl(page.toString()) ?? pageKeyOf(page.toString());
  };
  if (pageIdentity(target) !== pageIdentity(current)) return null;
  if (platform === "youtube") {
    if (target.searchParams.get("v") !== current.searchParams.get("v")) return null;
    return parseTimeToken(target.searchParams.get("t"));
  }
  if (platform === "bilibili") {
    if ((target.searchParams.get("p") ?? "1") !== (current.searchParams.get("p") ?? "1")) {
      return null;
    }
    return parseTimeToken(target.searchParams.get("t"));
  }
  const hashMatch = target.hash.match(/^#t=(\d+)$/i);
  if (hashMatch) return Number(hashMatch[1]);
  return null;
}
