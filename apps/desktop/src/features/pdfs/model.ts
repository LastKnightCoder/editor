/** PDF 列表域模型：列表条目、状态 / 标签 / 来源筛选、排序、标签树、BibTeX 与展示格式（纯函数） */

import type {
  EbookFormat,
  EbookLibraryItem,
  PdfIndexStatus,
  PdfLibraryItem,
  PdfMetaPatch,
  PdfReadingStatus,
} from "@/types";

export type BookEntryKind = "pdf" | "ebook";
export type BookFormat = "pdf" | EbookFormat;
export type BookFormatFilter = "all" | BookFormat;

export type PdfSource = "all" | "local" | "remote" | "missing";
/** 状态筛选：unsorted 为「没有标签且未归档」 */
export type PdfStatusFilter = "all" | "unsorted" | PdfReadingStatus;
export type PdfSort = "opened" | "added" | "name" | "annotations";
export type PdfLayout = "cover" | "list";
/** AI 检索状态：没有索引库即 none */
export type PdfIndexState = "ready" | "building" | "failed" | "none";

export interface PdfEntry {
  id: number;
  /** 显示标题：用户填写的标题，未填为去掉 .pdf 后缀的文件名 */
  title: string;
  tags: string[];
  status: PdfReadingStatus;
  author: string | null;
  year: number | null;
  venue: string | null;
  doi: string | null;
  summary: string | null;
  isLocal: boolean;
  pageCount: number | null;
  annotationCount: number;
  addedAt: number;
  openedAt: number | null;
  lastPage: number | null;
  /** 可直接给 <img> 的地址（带版本号）；未生成为 null */
  thumbnailUrl: string | null;
  fileMissing: boolean;
  index: PdfIndexState;
  /** 原始行：写操作回传给命令 */
  raw: PdfLibraryItem;
  /** 统一电子书库扩展字段（PDF 条目可省略，默认 kind="pdf" / format="pdf"） */
  kind?: BookEntryKind;
  format?: BookFormat;
  /** 跨表唯一选择键（pdf:<id> | ebook:<id>），防止 pdfs 与 ebooks 主键冲突 */
  selectionKey?: string;
  /** 电子书阅读进度 0..1 */
  progress?: number;
  lastChapterTitle?: string | null;
  chapterCount?: number | null;
  publisher?: string | null;
  isbn?: string | null;
  language?: string | null;
  ebookRaw?: EbookLibraryItem;
}

export const entryKind = (entry: PdfEntry): BookEntryKind => entry.kind ?? "pdf";
export const isEbookEntry = (entry: PdfEntry): boolean => entryKind(entry) === "ebook";
export const entryFormat = (entry: PdfEntry): BookFormat => entry.format ?? "pdf";
export const entrySelectionKey = (entry: PdfEntry): string =>
  entry.selectionKey ?? `${entryKind(entry)}:${entry.id}`;

export const PDF_SOURCES: { value: PdfSource }[] = [
  { value: "all" },
  { value: "local" },
  { value: "remote" },
  { value: "missing" },
];

export const PDF_STATUS_FILTERS: { value: PdfStatusFilter }[] = [
  { value: "all" },
  { value: "unsorted" },
  { value: "reading" },
  { value: "unread" },
  { value: "done" },
  { value: "archived" },
];

export const PDF_SORTS: { value: PdfSort }[] = [
  { value: "opened" },
  { value: "added" },
  { value: "name" },
  { value: "annotations" },
];

export function pdfTitle(fileName: string, fallback = "未命名 PDF"): string {
  const title = fileName.replace(/\.pdf$/i, "").trim();
  return title || fileName || fallback;
}

function toIndexState(status: PdfIndexStatus | undefined): PdfIndexState {
  if (!status) return "none";
  if (status.state === "ready") return "ready";
  if (status.state === "failed") return "failed";
  // pending 是建库后尚未开跑的初始态，和 building 一样视为进行中
  return "building";
}

export function toEntry(
  item: PdfLibraryItem,
  status?: PdfIndexStatus,
  thumbnailUrl: string | null = null
): PdfEntry {
  return {
    id: item.id,
    title: item.title?.trim() || pdfTitle(item.fileName),
    tags: item.tags ?? [],
    status: item.readingStatus ?? "unread",
    author: item.author ?? null,
    year: item.pubYear ?? null,
    venue: item.venue ?? null,
    doi: item.doi ?? null,
    summary: item.summary ?? null,
    isLocal: item.isLocal,
    pageCount: item.pageCount || status?.pageCount || null,
    annotationCount: item.annotationCount,
    addedAt: item.createTime,
    openedAt: item.lastOpenTime ?? null,
    lastPage: item.lastPage ?? null,
    thumbnailUrl,
    fileMissing: item.fileMissing,
    index: toIndexState(status),
    raw: item,
    kind: "pdf",
    format: "pdf",
    selectionKey: `pdf:${item.id}`,
  };
}

export function matchFormat(entry: PdfEntry, format: BookFormatFilter): boolean {
  if (format === "all") return true;
  return entryFormat(entry) === format;
}

export function matchSource(entry: PdfEntry, source: PdfSource): boolean {
  switch (source) {
    case "all":
      return true;
    case "local":
      return entry.isLocal;
    case "remote":
      return !entry.isLocal;
    case "missing":
      return entry.fileMissing;
  }
}

/** 标签子树：选中父标签时命中所有子标签；空 tag 不筛 */
export function matchTag(entry: PdfEntry, tag: string | null | undefined): boolean {
  if (!tag) return true;
  return entry.tags.some(t => t === tag || t.startsWith(tag + "/"));
}

/** 状态筛选；「全部」默认不含已归档，includeArchived 打开后才带上 */
export function matchStatus(
  entry: PdfEntry,
  filter: PdfStatusFilter,
  includeArchived = false
): boolean {
  if (filter === "all") return includeArchived || entry.status !== "archived";
  if (filter === "unsorted") return entry.tags.length === 0 && entry.status !== "archived";
  return entry.status === filter;
}

/** 搜索：标题、文件名、作者、出处、备注、DOI 与标签，不分大小写 */
export function matchQuery(entry: PdfEntry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [
    entry.title,
    entry.raw.fileName,
    entry.author,
    entry.venue,
    entry.publisher,
    entry.isbn,
    entry.summary,
    entry.doi,
    ...entry.tags,
  ].some(field => field?.toLowerCase().includes(q));
}

/** 排序；「最近打开」里从未打开过的排在最后、之间按添加时间 */
export function sortEntries(entries: PdfEntry[], sort: PdfSort): PdfEntry[] {
  const list = [...entries];
  switch (sort) {
    case "name":
      return list.sort((a, b) => a.title.localeCompare(b.title, "zh-CN", { numeric: true }));
    case "annotations":
      return list.sort((a, b) => b.annotationCount - a.annotationCount || b.addedAt - a.addedAt);
    case "added":
      return list.sort((a, b) => b.addedAt - a.addedAt);
    case "opened":
      return list.sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0) || b.addedAt - a.addedAt);
  }
}

/** 「最近打开」续读行：打开过且文件在的，按打开时间取前 n 个 */
export function recentEntries(entries: PdfEntry[], n = 3): PdfEntry[] {
  return entries
    .filter(e => e.openedAt && !e.fileMissing)
    .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))
    .slice(0, n);
}

/** 文字封面的色调：按 id 派生，同一文件稳定 */
export function coverTone(id: number): 1 | 2 | 3 | 4 | 5 {
  return ((Math.abs(id) % 5) + 1) as 1 | 2 | 3 | 4 | 5;
}

/** 从链接推断文件名：取路径末段，保留已支持的电子书后缀，否则补上 .pdf */
export function fileNameFromUrl(url: string): string {
  let last = "";
  try {
    last = decodeURIComponent(new URL(url.trim()).pathname.split("/").filter(Boolean).pop() ?? "");
  } catch {
    return "";
  }
  if (!last) return "";
  return /\.(pdf|epub)$/i.test(last) ? last : `${last}.pdf`;
}

export interface PdfTagNode {
  /** 完整路径（如「课程/机器学习」） */
  path: string;
  name: string;
  /** 含子标签的文件数，同一文件在一棵子树里只计一次 */
  count: number;
  children: PdfTagNode[];
}

/** 由条目标签聚合层级树；extraPaths 是还没有文件的空标签（刚新建的） */
export function buildPdfTagTree(
  entries: Pick<PdfEntry, "tags">[],
  extraPaths: string[] = []
): PdfTagNode[] {
  const root: PdfTagNode = { path: "", name: "", count: 0, children: [] };
  const walk = (path: string, onNode: (node: PdfTagNode) => void) => {
    let node = root;
    for (const name of path.split("/").filter(Boolean)) {
      let child = node.children.find(c => c.name === name);
      if (!child) {
        child = { path: node.path ? `${node.path}/${name}` : name, name, count: 0, children: [] };
        node.children.push(child);
      }
      node = child;
      onNode(node);
    }
  };
  for (const path of extraPaths) walk(path, () => {});
  for (const entry of entries) {
    const counted = new Set<PdfTagNode>();
    for (const tag of entry.tags)
      walk(tag, node => {
        if (counted.has(node)) return;
        counted.add(node);
        node.count += 1;
      });
  }
  const sortTree = (nodes: PdfTagNode[]): PdfTagNode[] =>
    nodes
      .map(node => ({ ...node, children: sortTree(node.children) }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  return sortTree(root.children);
}

/** 层级标签的末段名 */
export const tagLeaf = (path: string) => path.split("/").pop() ?? path;

/* ---------- BibTeX ---------- */

export interface PdfBibFields {
  title: string;
  author?: string | null;
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
}

const BIB_ESCAPE = /[{}\\]/g;
const bibValue = (value: string) => value.replace(BIB_ESCAPE, "").replace(/\s+/g, " ").trim();

/** 引用键：首作者姓 + 年份 + 标题首个实词，均缺省时用 pdf + id */
export function bibKey(fields: PdfBibFields, fallback: string): string {
  const firstAuthor = fields.author?.split(/\s+and\s+|[,;，、]/)[0]?.trim() ?? "";
  const surname = firstAuthor.split(/\s+/).pop() ?? "";
  const word = fields.title.split(/\s+/).find(w => /^[\p{L}\p{N}]{3,}$/u.test(w)) ?? "";
  const key = `${surname}${fields.year ?? ""}${word}`.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  return key || fallback;
}

/** 有出处时按 article 导出（journal），否则 misc；作者按逗号 / 分号 / 顿号拆分后用 and 连接 */
export function formatBibtex(fields: PdfBibFields, key: string): string {
  const authors = fields.author
    ?.split(/\s+and\s+|[,;，、]/)
    .map(a => bibValue(a))
    .filter(Boolean)
    .join(" and ");
  const lines: [string, string | null | undefined][] = [
    ["title", bibValue(fields.title)],
    ["author", authors],
    ["year", fields.year != null ? String(fields.year) : null],
    ["journal", fields.venue ? bibValue(fields.venue) : null],
    ["doi", fields.doi ? bibValue(fields.doi) : null],
  ];
  const body = lines
    .filter((line): line is [string, string] => Boolean(line[1]))
    .map(([name, value]) => `  ${name} = {${value}}`)
    .join(",\n");
  return `@${fields.venue ? "article" : "misc"}{${key},\n${body}\n}`;
}

/** 解析粘贴的单条 BibTeX，取标题 / 作者 / 年份 / 出处 / DOI；不是 BibTeX 返回 null */
export function parseBibtex(text: string): PdfMetaPatch | null {
  const head = /@\w+\s*\{\s*[^,]*,/.exec(text);
  if (!head) return null;
  const fields = new Map<string, string>();
  const start = head.index + head[0].length;
  let depth = 1;
  let quoted = false;
  let end = start;
  for (; end < text.length; end++) {
    const char = text[end];
    if (char === "\\") {
      end++;
      continue;
    }
    if (char === '"' && depth === 1) quoted = !quoted;
    if (quoted) continue;
    if (char === "{") depth++;
    else if (char === "}" && --depth === 0) break;
  }
  if (depth !== 0) return null;
  const body = text.slice(start, end);
  const field = /(\w+)\s*=\s*/g;
  let match: RegExpExecArray | null;
  while ((match = field.exec(body))) {
    let i = field.lastIndex;
    let value = "";
    if (body[i] === "{") {
      let depth = 0;
      const start = i;
      for (; i < body.length; i++) {
        if (body[i] === "\\") {
          i++;
          continue;
        }
        if (body[i] === "{") depth++;
        else if (body[i] === "}" && --depth === 0) break;
      }
      value = body.slice(start + 1, i);
      i++;
    } else if (body[i] === '"') {
      let end = i + 1;
      for (; end < body.length; end++) {
        if (body[end] === "\\") end++;
        else if (body[end] === '"') break;
      }
      value = body.slice(i + 1, end);
      i = end + 1;
    } else {
      const end = body.slice(i).search(/[,}\n]/);
      value = body.slice(i, end < 0 ? body.length : i + end);
      i += value.length;
    }
    fields.set(match[1].toLowerCase(), value.replace(/[{}]/g, "").replace(/\s+/g, " ").trim());
    field.lastIndex = i;
  }
  const year = Number.parseInt(fields.get("year") ?? "", 10);
  const patch: PdfMetaPatch = {};
  if (fields.get("title")) patch.title = fields.get("title");
  // BibTeX 的「姓, 名」写法换成「名 姓」，与界面里逗号分隔的作者列表不冲突
  const authors = fields
    .get("author")
    ?.split(/\s+and\s+/)
    .map(name =>
      name
        .split(/\s*,\s*/)
        .reverse()
        .join(" ")
        .trim()
    )
    .filter(Boolean);
  if (authors?.length) patch.author = authors.join(", ");
  if (Number.isFinite(year)) patch.pubYear = year;
  const venue = fields.get("journal") || fields.get("booktitle") || fields.get("publisher");
  if (venue) patch.venue = venue;
  if (fields.get("doi")) patch.doi = fields.get("doi");
  return Object.keys(patch).length ? patch : null;
}

/* ---------- 文件夹导入 ---------- */

/** under = 接在当前标签下（丢掉顶层文件夹名）；root = 以文件夹名为起点；flat = 只打当前标签 */
export type FolderImportMode = "under" | "root" | "flat";

/** 按所在目录段推导导入后打的标签；目录段含顶层文件夹名，返回空串表示不打标签 */
export function folderImportTag(
  dirs: string[],
  mode: FolderImportMode,
  inherit: string | null
): string {
  if (mode === "flat") return inherit ?? "";
  if (mode === "under" && inherit) return [inherit, ...dirs.slice(1)].join("/");
  return dirs.join("/") || (inherit ?? "");
}

/** 从首页文字里找 DOI 或 arXiv 编号：arXiv 角标优先（预印本首页常同时印着引用文献的 DOI） */
export function findIdentifierInText(text: string): string | null {
  const flat = text.replace(/\s+/g, " ");
  const arxiv = /arXiv:\s?((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}))(v\d+)?/i.exec(flat);
  if (arxiv) return `arXiv:${arxiv[1]}`;
  const doi = /\b(10\.\d{4,9}\/[^\s"<>]+)/.exec(flat);
  return doi ? doi[1].replace(/[.,;)\]]+$/, "") : null;
}

/* ---------- 内置 Metadata 预读清洗 ---------- */

export interface EmbeddedPdfMetadata {
  title?: string | null;
  author?: string | null;
}

// eslint-disable-next-line no-control-regex -- 清洗 PDF Info 字典中的控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f\u200b-\u200d\ufeff]+/g;
const DOC_EXTENSION =
  /\.(?:pdf|docx?|pptx?|xlsx?|key|pages|numbers|odt|odp|ods|tex|dvi|ps|eps|rtf|txt|md|html?|csv|jpe?g|png|tiff?|bmp|heic|wps|et|dps)$/i;
const TEMPLATE_TITLE_PATTERNS: readonly RegExp[] = [
  /^(?:microsoft\s+(?:word|powerpoint|excel)|word|powerpoint|excel|wps(?:\s+office)?)\s*[-–—:]/i,
  /^(?:powerpoint\s+presentation|microsoft\s+(?:word|powerpoint|excel)|keynote|pages|google\s+(?:docs|slides)|latex|tex\s+output\b.*|dvips\b.*|acrobat\b.*|adobe\b.*|pdf\s+document|print|preview)$/i,
  /^(?:untitled(?:\s+(?:document|presentation|spreadsheet|file))?|document|doc|presentation|slide|page|book|sheet|draft)(?:\s*[-_#]?\s*\d+)?$/i,
  /^(?:无标题|未命名|新建文档|新建文本文档|演示文稿|幻灯片|文档|扫描件)(?:\s*[-_#]?\s*\d+)?$/,
  /^(?:img|dsc|scan|scanned|pdf|doc|pxl|screenshot)[-_ ]?\d+$/i,
  /^[\d\s._:/-]+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{16,}$/i,
];
const GENERIC_AUTHORS = new Set([
  "admin",
  "administrator",
  "user",
  "owner",
  "author",
  "unknown",
  "anonymous",
  "default",
  "guest",
  "test",
  "root",
  "pc",
  "mac",
  "macbook",
  "windows user",
  "microsoft office user",
  "microsoft",
  "adobe",
  "wps",
  "latex",
  "tex",
  "pandoc",
  "apple",
  "hp",
  "dell",
  "lenovo",
  "asus",
  "acer",
  "xiaomi",
  "huawei",
  "thinkpad",
  "surface",
  "管理员",
  "用户",
  "默认用户",
  "未知",
  "无名氏",
]);

function normalizeMetaText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
  return cleaned || null;
}

const looksLikePathOrUrl = (text: string) =>
  /^[a-z]:\\/i.test(text) ||
  text.startsWith("/") ||
  text.startsWith("~/") ||
  /^https?:\/\//i.test(text) ||
  /^file:\/\//i.test(text);

/** 清洗 PDF 内置 Info 字典的标题与作者：过滤 Office 模板名、纯文件名 / 路径、系统默认用户名等噪声 */
export function sanitizePdfMetadata(
  raw: EmbeddedPdfMetadata,
  fileName: string
): { title: string | null; author: string | null } {
  let title = normalizeMetaText(raw.title);
  if (title) {
    const candidate = title;
    const lower = candidate.toLowerCase();
    const baseName = fileName.trim().toLowerCase();
    const strippedName = pdfTitle(fileName, "").toLowerCase();
    if (
      candidate.length < 2 ||
      candidate.length > 300 ||
      lower === baseName ||
      (strippedName && lower === strippedName) ||
      looksLikePathOrUrl(candidate) ||
      DOC_EXTENSION.test(candidate) ||
      TEMPLATE_TITLE_PATTERNS.some(pattern => pattern.test(candidate))
    ) {
      title = null;
    }
  }

  let author = normalizeMetaText(raw.author);
  if (author) {
    const lower = author.toLowerCase();
    if (
      author.length < 2 ||
      author.length > 200 ||
      GENERIC_AUTHORS.has(lower) ||
      /^(?:hp|dell|lenovo|asus|acer)\s+user$/i.test(author) ||
      looksLikePathOrUrl(author) ||
      /^[\d\s._:/-]+$/.test(author)
    ) {
      author = null;
    }
  }

  return { title, author };
}
