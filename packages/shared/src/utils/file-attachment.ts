import { extractManagedResourceFileName } from "../../sync-large-files";

export type AttachmentFileCategory =
  | "pdf"
  | "sheet"
  | "doc"
  | "slide"
  | "archive"
  | "design"
  | "code"
  | "image"
  | "audio"
  | "video"
  | "file";

/** 映射到主题包 --tau-tag-1..5 的粉彩语义槽位，null 表示中性墨色 */
export type AttachmentTagSlot = 1 | 2 | 3 | 4 | 5 | null;

export interface AttachmentFileClassification {
  /** 大写无点后缀（如 "PDF"、"XLSX"），无合法后缀时为空字符串 */
  extension: string;
  category: AttachmentFileCategory;
  tagSlot: AttachmentTagSlot;
}

export type AttachmentSourceKind = "library" | "remote" | "local" | "unknown";

export interface AttachmentSourceSummary {
  kind: AttachmentSourceKind;
  /** 仅包含安全可读的来源提示（域名或简化目录），不暴露库内哈希文件名或查询签名 */
  detail: string | null;
}

const EXTENSION_CATEGORY: Record<
  string,
  { category: AttachmentFileCategory; tagSlot: AttachmentTagSlot }
> = {
  // PDF → tag-5（砖红）
  pdf: { category: "pdf", tagSlot: 5 },

  // 电子表格 → tag-1（苔绿）
  xls: { category: "sheet", tagSlot: 1 },
  xlsx: { category: "sheet", tagSlot: 1 },
  csv: { category: "sheet", tagSlot: 1 },
  tsv: { category: "sheet", tagSlot: 1 },
  numbers: { category: "sheet", tagSlot: 1 },
  ods: { category: "sheet", tagSlot: 1 },

  // 文档 / 演示 → tag-2（雾蓝）
  doc: { category: "doc", tagSlot: 2 },
  docx: { category: "doc", tagSlot: 2 },
  rtf: { category: "doc", tagSlot: 2 },
  pages: { category: "doc", tagSlot: 2 },
  odt: { category: "doc", tagSlot: 2 },
  txt: { category: "doc", tagSlot: 2 },
  md: { category: "doc", tagSlot: 2 },
  markdown: { category: "doc", tagSlot: 2 },
  epub: { category: "doc", tagSlot: 2 },
  ppt: { category: "slide", tagSlot: 2 },
  pptx: { category: "slide", tagSlot: 2 },
  key: { category: "slide", tagSlot: 2 },
  odp: { category: "slide", tagSlot: 2 },

  // 设计 / 代码 / 媒体 → tag-3（薰衣草紫）
  fig: { category: "design", tagSlot: 3 },
  sketch: { category: "design", tagSlot: 3 },
  psd: { category: "design", tagSlot: 3 },
  ai: { category: "design", tagSlot: 3 },
  xd: { category: "design", tagSlot: 3 },
  svg: { category: "image", tagSlot: 3 },
  png: { category: "image", tagSlot: 3 },
  jpg: { category: "image", tagSlot: 3 },
  jpeg: { category: "image", tagSlot: 3 },
  webp: { category: "image", tagSlot: 3 },
  gif: { category: "image", tagSlot: 3 },
  heic: { category: "image", tagSlot: 3 },
  mp3: { category: "audio", tagSlot: 3 },
  wav: { category: "audio", tagSlot: 3 },
  m4a: { category: "audio", tagSlot: 3 },
  flac: { category: "audio", tagSlot: 3 },
  ogg: { category: "audio", tagSlot: 3 },
  aac: { category: "audio", tagSlot: 3 },
  mp4: { category: "video", tagSlot: 3 },
  mov: { category: "video", tagSlot: 3 },
  webm: { category: "video", tagSlot: 3 },
  mkv: { category: "video", tagSlot: 3 },
  avi: { category: "video", tagSlot: 3 },
  js: { category: "code", tagSlot: 3 },
  jsx: { category: "code", tagSlot: 3 },
  ts: { category: "code", tagSlot: 3 },
  tsx: { category: "code", tagSlot: 3 },
  py: { category: "code", tagSlot: 3 },
  rs: { category: "code", tagSlot: 3 },
  go: { category: "code", tagSlot: 3 },
  java: { category: "code", tagSlot: 3 },
  c: { category: "code", tagSlot: 3 },
  cpp: { category: "code", tagSlot: 3 },
  h: { category: "code", tagSlot: 3 },
  json: { category: "code", tagSlot: 3 },
  yaml: { category: "code", tagSlot: 3 },
  yml: { category: "code", tagSlot: 3 },
  toml: { category: "code", tagSlot: 3 },
  xml: { category: "code", tagSlot: 3 },
  html: { category: "code", tagSlot: 3 },
  css: { category: "code", tagSlot: 3 },
  sql: { category: "code", tagSlot: 3 },
  sh: { category: "code", tagSlot: 3 },

  // 压缩包 / 安装包 → tag-4（麦金）
  zip: { category: "archive", tagSlot: 4 },
  rar: { category: "archive", tagSlot: 4 },
  "7z": { category: "archive", tagSlot: 4 },
  tar: { category: "archive", tagSlot: 4 },
  gz: { category: "archive", tagSlot: 4 },
  tgz: { category: "archive", tagSlot: 4 },
  bz2: { category: "archive", tagSlot: 4 },
  xz: { category: "archive", tagSlot: 4 },
  dmg: { category: "archive", tagSlot: 4 },
  pkg: { category: "archive", tagSlot: 4 },
  iso: { category: "archive", tagSlot: 4 },
  apk: { category: "archive", tagSlot: 4 },
  ipa: { category: "archive", tagSlot: 4 },
  exe: { category: "archive", tagSlot: 4 },
  msi: { category: "archive", tagSlot: 4 },
};

/** 从文件名提取合法后缀（忽略隐藏文件如 .gitignore 与过长噪声段） */
export function extractAttachmentExtension(fileName: string | null | undefined): string {
  if (!fileName) return "";
  const trimmed = fileName.trim();
  const base = trimmed.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  const raw = base.slice(dot + 1).trim();
  if (!/^[a-z0-9]{1,8}$/i.test(raw)) return "";
  return raw.toUpperCase();
}

export function classifyAttachmentFile(
  fileName: string | null | undefined
): AttachmentFileClassification {
  const extension = extractAttachmentExtension(fileName);
  const hit = extension ? EXTENSION_CATEGORY[extension.toLowerCase()] : undefined;
  if (hit) {
    return { extension, category: hit.category, tagSlot: hit.tagSlot };
  }
  return { extension, category: "file", tagSlot: null };
}

/** 文件大小必须是非负安全整数，非法或未知返回 undefined。 */
export function normalizeAttachmentFileSize(size: unknown): number | undefined {
  return typeof size === "number" && Number.isSafeInteger(size) && size >= 0 ? size : undefined;
}

/** 将字节数格式化为紧凑可读体积；未知或非法返回 null，由界面自然省略。 */
export function formatAttachmentFileSize(bytes: number | null | undefined): string | null {
  const size = normalizeAttachmentFileSize(bytes);
  if (size === undefined) return null;
  if (size < 1024) return `${size} B`;
  const kb = size / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : Number(mb.toFixed(1))} MB`;
  const gb = mb / 1024;
  return `${Number(gb.toFixed(2))} GB`;
}

export function isRemoteAttachmentUrl(rawPath: string | null | undefined): boolean {
  if (!rawPath) return false;
  const trimmed = rawPath.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  if (/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):24678\//i.test(trimmed)) return false;
  return true;
}

function normalizeAttachmentLocalPath(rawPath: string): string {
  let normalized = rawPath.replace(/\\/g, "/");
  if (/^file:\/\//i.test(normalized)) {
    try {
      const url = new URL(normalized);
      const pathname = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, "$1");
      normalized = url.hostname ? `//${url.hostname}${pathname}` : pathname;
    } catch {
      return "";
    }
  } else if (/^ltoh:\/\/\//i.test(normalized)) {
    try {
      normalized = decodeURIComponent(normalized.slice("ltoh:///".length).split(/[?#]/)[0]);
    } catch {
      return "";
    }
  }
  return normalized.replace(/\\/g, "/");
}

function summarizeLocalDirectory(rawPath: string): string | null {
  let normalized = normalizeAttachmentLocalPath(rawPath);
  if (!normalized) return null;
  if (/^\/\/(?:localhost)(?=\/)/i.test(normalized)) {
    normalized = normalized.replace(/^\/\/localhost/i, "");
  }
  // 将常见用户主目录前缀折叠为 ~，避免露出本机用户名
  normalized = normalized
    .replace(/^\/Users\/[^/]+(?=\/|$)/, "~")
    .replace(/^\/home\/[^/]+(?=\/|$)/, "~")
    .replace(/^[a-zA-Z]:\/Users\/[^/]+(?=\/|$)/i, "~");

  const slash = normalized.lastIndexOf("/");
  if (slash <= 0) return null;
  const dir = normalized.slice(0, slash);
  if (!dir || dir === "~") return dir || null;
  const segments = dir.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  if (segments[0] === "~") {
    if (segments.length <= 3) return segments.join("/");
    return `~/…/${segments.slice(-2).join("/")}`;
  }
  if (segments.length <= 2)
    return dir.startsWith("/") ? `/${segments.join("/")}` : segments.join("/");
  return `…/${segments.slice(-2).join("/")}`;
}

export function describeAttachmentSource(
  rawPath: string | null | undefined,
  isLocal?: boolean
): AttachmentSourceSummary {
  const trimmed = rawPath?.trim() ?? "";
  if (!trimmed) {
    return { kind: isLocal === true ? "local" : "unknown", detail: null };
  }
  if (
    extractManagedResourceFileName(trimmed) ||
    /^~\/\.editor\//i.test(trimmed.replace(/\\/g, "/"))
  ) {
    return { kind: "library", detail: null };
  }
  if (isRemoteAttachmentUrl(trimmed)) {
    try {
      const host = new URL(trimmed).hostname;
      return { kind: "remote", detail: host || null };
    } catch {
      return { kind: "remote", detail: null };
    }
  }
  if (
    isLocal === true ||
    /^[\\/]/.test(trimmed) ||
    trimmed.startsWith("~") ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    /^(?:file:\/\/|ltoh:\/\/\/)/i.test(trimmed)
  ) {
    return { kind: "local", detail: summarizeLocalDirectory(trimmed) };
  }
  return { kind: "unknown", detail: null };
}
