export interface EbookCitationTarget {
  /** 跨页 / 全局对话引用时携带来源电子书 ID；缺省时回落当前打开的电子书 */
  bookId?: number;
  chapterIndex?: number;
  chapterTitle?: string;
  cfi?: string;
  previewText?: string;
  label?: string;
  databaseName?: string;
  annotationId?: number;
}

const encodeAttribute = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );

export function decodeEbookCfi(value: string): string {
  if (!/^epubcfi(?:\(%2f|%28)/i.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseEbookCitationAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g;
  for (const match of raw.matchAll(pattern)) {
    attributes[match[1]] = match[2] ?? match[3] ?? match[4];
  }
  return attributes;
}

export function decodeEbookReferenceAttribute(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function formatEbookReferenceMarkdown(target: EbookCitationTarget): string {
  const visibleLabel = (target.label || target.chapterTitle || "电子书")
    .replace(/\s+/g, " ")
    .replace(/\[/g, "（")
    .replace(/\]/g, "）")
    .replace(/[\\`*_<>!&~]/g, "\\$&");
  const attrs = buildEbookCitationAttributeString(target);
  const extra = [
    ...(target.annotationId ? [`annotationId=${target.annotationId}`] : []),
    ...(target.databaseName ? [`databaseName=${encodeAttribute(target.databaseName)}`] : []),
    ...(target.label ? [`label=${encodeAttribute(target.label)}`] : []),
  ];
  return `:ebookref[${visibleLabel}]{${[attrs, ...extra].filter(Boolean).join(" ")}}`;
}

const EBOOK_CITATION_LABEL_PATTERN = /^\[?\s*([^｜|丨[\]]+?)(?:\s*[｜|丨]\s*(.+?))?\s*\]?$/;

const normalizePreviewText = (text: string, maxLength = 80) =>
  text.replace(/\s+/g, " ").trim().slice(0, maxLength);

export const buildEbookCitationMarkerLabel = (target: EbookCitationTarget): string => {
  if (typeof target.chapterIndex === "number" && target.chapterIndex >= 0) {
    return `[Ch.${target.chapterIndex + 1}]`;
  }
  return "[书]";
};

const buildEbookCitationAttributeString = (target: EbookCitationTarget): string => {
  const attributes: string[] = [];
  if (
    typeof target.bookId === "number" &&
    Number.isSafeInteger(target.bookId) &&
    target.bookId > 0
  ) {
    attributes.push(`bookId=${target.bookId}`);
  }
  if (typeof target.chapterIndex === "number" && target.chapterIndex >= 0) {
    attributes.push(`chapterIndex=${target.chapterIndex}`);
  }
  if (target.cfi) {
    attributes.push(`cfi=${encodeAttribute(target.cfi)}`);
  }
  return attributes.join(" ");
};

export const parseEbookCitationLabel = (label?: string): EbookCitationTarget | null => {
  const normalizedLabel = String(label || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalizedLabel) return null;

  const match = normalizedLabel.match(EBOOK_CITATION_LABEL_PATTERN);
  if (!match) return null;

  const chapterTitle = match[1]?.trim();
  const previewText = match[2]?.trim();
  return {
    chapterTitle,
    previewText,
    label: normalizedLabel,
  };
};

export const buildEbookCitationMarkdown = (target: EbookCitationTarget): string => {
  const preview = normalizePreviewText(target.previewText || "");
  const safePreview = preview.replace(/\[/g, "（").replace(/\]/g, "）").replace(/\|/g, "¦");
  const baseChapter =
    target.chapterTitle?.trim() ||
    (typeof target.chapterIndex === "number" ? `第${target.chapterIndex + 1}章` : "电子书");
  const safeChapter = baseChapter.replace(/\[/g, "（").replace(/\]/g, "）").replace(/\|/g, "¦");
  const label = safePreview ? `${safeChapter}｜${safePreview}` : safeChapter;
  return formatEbookReferenceMarkdown({ ...target, label });
};
