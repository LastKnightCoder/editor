/** PDF 导出只修改离屏副本；文章生成绑定来源资料库，区域截图失败时不创建残缺文章。 */

import { Node, Text, type Descendant } from "slate";
import {
  pageTransform,
  type Annotation,
  type LocalEngine,
  type PageRef,
  type PdfRotation,
} from "@embedpdf/engine/portable";
import { SNAPSHOT_MAX_PIXELS, type RenderCapability } from "@embedpdf/react/render";
import type { PageInfo } from "@embedpdf/react/runtime";
import { EHighlightColor, type IArticle, type PdfAnnotation } from "@/types";
import { createArticle } from "@/commands/article";
import { readLibraryFileContext } from "@/commands/library-storage";
import { uploadResource } from "@/hooks/useUploadResource";
import {
  bindDatabaseCommands,
  getWindowDatabaseConnection,
  type CommandScope,
} from "@/services/command-context";
import { openEntity } from "@/services/open-content";
import useSettingStore from "@/stores/useSettingStore";
import { normalizeLocalResourcePath } from "@tau/shared/resource-path";
import { richTextPlainText } from "@tau/shared/rich-text-text";
import { getContentLength } from "@/utils/helper";
import { getMarkdown, getMarkdownWithPositions, importFromMarkdown } from "@/utils/markdown";
import {
  COLOR_SPECS,
  annotationColor,
  annotationPage,
  annotationRect,
  annotationText,
  filterAnnotations,
  isEngineAnnotation,
  isMarginNote,
  noteContent,
  noteText,
  sortAnnotations,
} from "./annotationModel";
import { matchesNativeSource, pdfSourceFingerprint } from "./nativeAnnotationSource";
import { toAnnotationBundle, toEnginePatch } from "./engineAdapter";
import { activeOutlineKey, type OutlineRow } from "./outline";

export interface ExportFilter {
  onlyWithNotes: boolean;
  colors: ReadonlySet<EHighlightColor>;
}

export interface PdfExportInclude {
  markup: boolean;
  area: boolean;
  margin: boolean;
}

export type NotesGroupBy = "section" | "page" | "flat";

export interface NotesExportOptions {
  groupBy: NotesGroupBy;
  showPage: boolean;
  showColor: boolean;
}

export interface ExportMarkdownLabels {
  /** 文档总标题后缀（如「阅读摘录」） */
  titleSuffix: string;
  /** 页码标题，如第 N 页 */
  pageHeading: (page: number) => string;
  /** 行内页码标签，如 p.4 */
  pageBadge: (page: number) => string;
  /** 区域标注占位文案 */
  areaLabel: string;
  /** 页边批注前缀文案 */
  marginLabel: string;
  /** 颜色名文案 */
  colorLabel: (color: EHighlightColor) => string;
}

export interface ExportPartitions {
  markups: PdfAnnotation[];
  areas: PdfAnnotation[];
  margins: PdfAnnotation[];
}

export const DEFAULT_EXPORT_FILTER: ExportFilter = {
  onlyWithNotes: false,
  colors: new Set<EHighlightColor>(),
};

export const DEFAULT_PDF_INCLUDE: PdfExportInclude = {
  markup: true,
  area: true,
  margin: true,
};

export const DEFAULT_NOTES_OPTIONS: NotesExportOptions = {
  groupBy: "section",
  showPage: true,
  showColor: false,
};

const STICKY_NOTE_SIZE = 20;
const STICKY_NOTE_MARGIN = 8;

/** 按导出筛选条件（仅含批注 + 多选颜色）过滤并按页码/位置排序 */
export function filterExportRecords(
  records: readonly PdfAnnotation[],
  filter: ExportFilter
): PdfAnnotation[] {
  const sorted = sortAnnotations([...records]);
  const filtered = filter.onlyWithNotes ? filterAnnotations(sorted, "notes") : sorted;
  if (filter.colors.size === 0) return filtered;
  const colorMatches = new Set(
    [...filter.colors].flatMap(color => filterAnnotations(filtered, color))
  );
  return filtered.filter(record => colorMatches.has(record));
}

/** 将标注记录拆分为文本划线、区域框选、页边批注三组 */
export function partitionExportRecords(records: readonly PdfAnnotation[]): ExportPartitions {
  const markups: PdfAnnotation[] = [];
  const areas: PdfAnnotation[] = [];
  const margins: PdfAnnotation[] = [];
  for (const record of records) {
    if (isMarginNote(record)) margins.push(record);
    else if (record.type === "area") areas.push(record);
    else if (isEngineAnnotation(record)) markups.push(record);
  }
  return { markups, areas, margins };
}

/** 应用「写入内容」勾选开关后，返回实际写入 PDF 的三组标注 */
export function selectPdfExportRecords(
  records: readonly PdfAnnotation[],
  include: PdfExportInclude
): ExportPartitions {
  const parts = partitionExportRecords(records);
  return {
    markups: include.markup ? parts.markups : [],
    areas: include.area ? parts.areas : [],
    margins: include.margin ? parts.margins : [],
  };
}

/** 推导默认导出文件名，剥离原有 .pdf 后缀并清理非法路径字符 */
export function suggestedExportFileName(fileName: string, suffix: string, ext: string): string {
  const trimmed = fileName.trim();
  const stem = trimmed
    .replace(/\.pdf$/i, "")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .trim();
  const base = stem || "document";
  const cleanExt = ext.replace(/^\.+/, "");
  return `${base}${suffix}.${cleanExt}`;
}

/** 在显示右缘排布便签，再映回未旋转页坐标；页底向上回排，密集或微小页面缩小图标。 */
export function layoutMarginStickyRects(
  margins: readonly PdfAnnotation[],
  pageSize: { width: number; height: number },
  rotation: PdfRotation = 0
): Array<{ record: PdfAnnotation; rect: { x: number; y: number; width: number; height: number } }> {
  if (margins.length === 0) return [];
  const transform = pageTransform({ size: pageSize }, { rotation });
  const margin = Math.min(STICKY_NOTE_MARGIN, transform.width / 4, transform.height / 4);
  const availableHeight = transform.height - 2 * margin;
  const gap = Math.min(4, availableHeight / (margins.length * 4));
  const size = Math.min(
    STICKY_NOTE_SIZE,
    transform.width - 2 * margin,
    (availableHeight - gap * (margins.length - 1)) / margins.length
  );
  const maxY = transform.height - size - margin;
  const anchored = margins
    .map(record => {
      const rect = annotationRect(record);
      return { record, y: rect ? transform.pageToPixels({ x: rect.x, y: rect.y }).y : margin };
    })
    .sort((a, b) => a.y - b.y);
  const positions: number[] = [];
  for (const { y } of anchored) {
    positions.push(
      Math.max(margin, Math.min(maxY, y), (positions.at(-1) ?? margin - size - gap) + size + gap)
    );
  }
  for (let i = positions.length - 1; i >= 0; i--) {
    positions[i] = Math.min(
      positions[i],
      i === positions.length - 1 ? maxY : positions[i + 1] - size - gap
    );
  }
  return anchored.map(({ record }, i) => ({
    record,
    rect: transform.pixelsToPage({
      x: transform.width - size - margin,
      y: positions[i],
      width: size,
      height: size,
    }),
  }));
}

function sectionForPage(outline: readonly OutlineRow[], page: number): OutlineRow | null {
  if (outline.length === 0) return null;
  const key = activeOutlineKey([...outline], page);
  if (!key) return null;
  const row = outline.find(item => item.key === key);
  return row && !row.titleMissing && row.title.trim() ? row : null;
}

function noteMarkdown(content: readonly Descendant[]): string {
  try {
    const copy = structuredClone([...content]);
    const { positionMap } = getMarkdownWithPositions(copy);
    // 只处理真正序列化的文本，代码块、资源属性和保真载体保持原样。
    for (const mapping of positionMap.getMappings()) {
      if (mapping.type !== "text" || mapping.sourceOffsets || mapping.opaque) continue;
      const [index, ...path] = mapping.slateTextPath;
      const block = copy[index];
      if (!block) throw new Error("笔记文本映射缺少所属块");
      const leaf = Node.get(block, path);
      if (!Text.isText(leaf)) throw new Error("笔记文本映射无效");
      if (!leaf.text) {
        for (const key of Object.keys(leaf)) {
          if (key !== "text" && key !== "type") Reflect.deleteProperty(leaf, key);
        }
      } else {
        leaf.text = leaf.code
          ? inlineCodeText(leaf.text)
          : escapeMarkdownText(leaf.text).replace(/\r\n|[\r\n]|^\s+|\s+$/g, whitespace =>
              Array.from(whitespace, char => `&#${char.charCodeAt(0)};`).join("")
            );
      }
    }
    return getMarkdown(copy).trim();
  } catch (error) {
    console.warn("[pdf-export] 笔记 Markdown 转换失败，使用纯文本", error);
    return escapeMarkdownText(richTextPlainText(content).trim());
  }
}

function inlineCodeText(text: string): string {
  let maxTicks = 0;
  for (const match of text.matchAll(/`+/g)) maxTicks = Math.max(maxTicks, match[0].length);
  const extraTicks = "`".repeat(maxTicks);
  const padding =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.startsWith(" ") && text.endsWith(" ") && /\S/.test(text))
      ? " "
      : "";
  return `${extraTicks}${padding}${text}${padding}${extraTicks}`;
}

function escapeMarkdownText(text: string): string {
  return text.replace(/[!-/:-@[-`{-~]/g, "\\$&");
}

function quoteBlock(text: string): string {
  return escapeMarkdownText(text)
    .split(/\r?\n/)
    .map(line => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

interface NotesExportInput {
  title: string;
  records: readonly PdfAnnotation[];
  outline: readonly OutlineRow[];
  options: NotesExportOptions;
  labels: ExportMarkdownLabels;
  areaImageUrls?: ReadonlyMap<number, string>;
}

type NotesExportBlock = string | readonly Descendant[];

/** 生成标签、摘录与图片的 Markdown 块，笔记始终保留为原生节点。 */
function annotationsExportBlocks({
  title,
  records,
  outline,
  options,
  labels,
  areaImageUrls,
}: NotesExportInput): NotesExportBlock[] {
  if (records.length === 0) return [];

  const heading = `# ${escapeMarkdownText(title.trim() ? `${title.trim()} — ${labels.titleSuffix}` : labels.titleSuffix)}`;
  const blocks: NotesExportBlock[] = [heading];

  const recordBlocks = (record: PdfAnnotation): NotesExportBlock[] => {
    const page = annotationPage(record);
    const color = annotationColor(record);
    const meta: string[] = [];
    if (options.showPage) meta.push(labels.pageBadge(page));
    if (options.showColor) meta.push(labels.colorLabel(color));
    const metaSuffix = meta.length > 0 ? ` *(${meta.join(" · ")})*` : "";
    const note = noteContent(record);
    const items: NotesExportBlock[] = [];

    if (isMarginNote(record)) {
      const header = `**${labels.marginLabel}**${metaSuffix}`;
      items.push(header);
    } else if (record.type === "area") {
      const imageUrl = areaImageUrls?.get(record.id);
      if (imageUrl) {
        const alt = `${labels.areaLabel} (${labels.pageBadge(page)})`;
        const destination = normalizeLocalResourcePath(imageUrl)
          .replace(/</g, "%3C")
          .replace(/>/g, "%3E")
          .replace(/\r/g, "%0D")
          .replace(/\n/g, "%0A");
        items.push(`![${escapeMarkdownText(alt)}](<${destination}>)`);
        if (meta.length > 0) items.push(`*${meta.join(" · ")}*`);
      } else {
        items.push(`> [${labels.areaLabel}]${metaSuffix}`);
      }
    } else {
      const quote = annotationText(record.annotation).trim();
      if (quote) items.push(`${quoteBlock(quote)}${metaSuffix}`);
      else if (metaSuffix) items.push(`>${metaSuffix}`);
    }
    if (note) items.push(note);
    return items;
  };

  if (options.groupBy === "flat") {
    for (const record of records) {
      blocks.push(...recordBlocks(record));
    }
    return blocks;
  }

  const groups = new Map<string, { title: string; records: PdfAnnotation[] }>();
  for (const record of records) {
    const page = annotationPage(record);
    const section = options.groupBy === "section" ? sectionForPage(outline, page) : null;
    const key = section ? `section:${section.key}` : `page:${page}`;
    const bucket = groups.get(key);
    if (bucket) bucket.records.push(record);
    else
      groups.set(key, {
        title: section?.title.trim() ?? labels.pageHeading(page),
        records: [record],
      });
  }

  for (const { title: groupTitle, records: items } of groups.values()) {
    blocks.push(`## ${escapeMarkdownText(groupTitle)}`);
    for (const record of items) {
      blocks.push(...recordBlocks(record));
    }
  }

  return blocks;
}

export function formatAnnotationsMarkdown(input: NotesExportInput): string {
  return annotationsExportBlocks(input)
    .map(block => (typeof block === "string" ? block : noteMarkdown(block)))
    .filter(Boolean)
    .join("\n\n");
}

function captureExportLabels(
  labels: ExportMarkdownLabels,
  records: readonly PdfAnnotation[]
): ExportMarkdownLabels {
  const capture = <Key>(keys: readonly Key[], label: (key: Key) => string) => {
    const values = new Map([...new Set(keys)].map(key => [key, label(key)]));
    return (key: Key): string => {
      const value = values.get(key);
      if (value === undefined) throw new Error("导出文案快照缺少对应标签");
      return value;
    };
  };
  const pages = records.map(annotationPage);
  return {
    ...labels,
    pageHeading: capture(pages, labels.pageHeading),
    pageBadge: capture(pages, labels.pageBadge),
    colorLabel: capture(records.map(annotationColor), labels.colorLabel),
  };
}

/**
 * 在离屏文档副本上写入选中的标注并导出完整 PDF 字节流：
 * - 文本高亮/下划线：保留几何与颜色，将 Tau 批注纯文本写入 PDF `/Contents` 弹窗注释；
 * - 区域框选：写入标准 `square` 彩色边框注释并携带批注；
 * - 页边批注：写入贴靠右缘的 `text` 便签图标注释。
 */
export async function buildAnnotatedPdfBytes({
  engine,
  fileBytes,
  records,
  include,
  author = "Tau",
  password,
}: {
  engine: LocalEngine;
  fileBytes: Uint8Array;
  records: readonly PdfAnnotation[];
  include: PdfExportInclude;
  author?: string;
  password?: string;
}): Promise<Uint8Array> {
  const { markups, areas, margins } = selectPdfExportRecords(records, include);
  if (markups.length === 0 && areas.length === 0 && margins.length === 0) {
    return fileBytes.slice();
  }

  const fingerprint = await pdfSourceFingerprint(fileBytes);
  const doc = await engine.open({ kind: "bytes", bytes: fileBytes.slice() }, { password });
  try {
    const pages = (await doc.pages.list()).pages;
    const pageByIndex = new Map(pages.map(page => [page.index, page]));
    const existing = new Map<string, Annotation>();
    const originals = (await doc.annotations.list()).annotations;
    const pageIndices = new Map(pages.map(page => [page.ref.objectNumber, page.index]));
    const keyOf = (page: PageRef, nm: string) => `${page.objectNumber}:${nm}`;
    const remember = (annotation: Annotation) => {
      if (annotation.nm) existing.set(keyOf(annotation.page, annotation.nm), annotation);
    };
    for (const item of originals) remember(item);
    const markupTypes = new Set(["highlight", "underline", "squiggly", "strikeout"]);
    const targetFor = (page: PageRef, record: PdfAnnotation, subtype: Annotation["subtype"]) => {
      const base =
        record.annotation.nativeSourceNm ||
        record.annotation.id ||
        `tau-${record.pdfId}-${record.id}`;
      const family = markupTypes.has(subtype) ? "markup" : subtype;
      let nm = base;
      let suffix = 0;
      let hit =
        originals.find(ann =>
          matchesNativeSource(
            ann,
            record,
            pageIndices.get(ann.page.objectNumber) ?? -1,
            fingerprint
          )
        ) ?? existing.get(keyOf(page, nm));
      while (
        hit &&
        hit.subtype !== subtype &&
        !(markupTypes.has(hit.subtype) && markupTypes.has(subtype))
      ) {
        nm = `${base}-tau-${record.id}-${family}${suffix ? `-${suffix}` : ""}`;
        suffix += 1;
        hit = existing.get(keyOf(page, nm));
      }
      return { nm, hit };
    };

    if (markups.length > 0) {
      const toImport: PdfAnnotation[] = [];
      for (const record of markups) {
        const page = pageByIndex.get(annotationPage(record) - 1);
        if (!page) throw new Error("PDF 标注引用了不存在的页面");
        const note = noteText(record).trim();
        let enriched: PdfAnnotation = note
          ? { ...record, annotation: { ...record.annotation, contents: note } }
          : record;
        const patch = toEnginePatch(enriched);
        if (!patch.subtype) throw new Error("PDF 文本标注缺少类型");
        const { nm, hit } = targetFor(page.ref, record, patch.subtype);
        if (hit) {
          remember(
            (await doc.page(page.ref).annotations.update(hit.ref, { ...patch, nm })).annotation
          );
        } else {
          enriched = { ...enriched, annotation: { ...enriched.annotation, id: nm } };
          toImport.push(enriched);
        }
      }

      if (toImport.length > 0) {
        const bundle = toAnnotationBundle(toImport, pages);
        if (bundle.items.length !== toImport.length) throw new Error("PDF 标注缺少有效几何信息");
        const imported = await doc.annotations.import(bundle, { attribution: "restore" });
        if (imported.dropped.length > 0) throw new Error("部分 PDF 标注未能写入");
        for (const item of imported.annotations) remember(item);
      }
    }

    // 2. 区域框选标注 → 标准 PDF Square 注释（清晰边框 + 附带批注弹窗）
    for (const record of areas) {
      const pageIndex = Math.max(0, annotationPage(record) - 1);
      const pageInfo = pageByIndex.get(pageIndex);
      const rect = annotationRect(record);
      if (!pageInfo || !rect) continue;
      const spec = COLOR_SPECS[annotationColor(record)];
      const note = noteText(record).trim();
      const { nm, hit } = targetFor(pageInfo.ref, record, "square");
      const draft = {
        subtype: "square" as const,
        box: rect,
        color: spec.pdfHex,
        interiorColor: null,
        strokeWidth: 2,
        opacity: 0.9,
        contents: note || null,
        author,
        print: true,
      };
      const annotation = hit
        ? await doc.page(pageInfo.ref).annotations.update(hit.ref, { ...draft, nm })
        : await doc.page(pageInfo.ref).annotations.create({ ...draft, nm });
      remember(annotation.annotation);
    }

    // 3. 页边批注 → 贴靠右缘的标准 PDF Text 便签注释
    if (margins.length > 0) {
      const marginsByPage = new Map<number, PdfAnnotation[]>();
      for (const record of margins) {
        const pageIndex = Math.max(0, annotationPage(record) - 1);
        const list = marginsByPage.get(pageIndex);
        if (list) list.push(record);
        else marginsByPage.set(pageIndex, [record]);
      }

      for (const [pageIndex, pageMargins] of marginsByPage.entries()) {
        const pageInfo = pageByIndex.get(pageIndex);
        if (!pageInfo) continue;
        const laidOut = layoutMarginStickyRects(pageMargins, pageInfo.size, pageInfo.rotation);
        for (const { record, rect } of laidOut) {
          const spec = COLOR_SPECS[annotationColor(record)];
          const note = noteText(record).trim();
          const { nm, hit } = targetFor(pageInfo.ref, record, "text");
          const draft = {
            subtype: "text" as const,
            icon: "note" as const,
            rect,
            color: spec.pdfHex,
            opacity: 0.95,
            contents: note || null,
            author,
            print: true,
          };
          const annotation = hit
            ? await doc.page(pageInfo.ref).annotations.update(hit.ref, { ...draft, nm })
            : await doc.page(pageInfo.ref).annotations.create({ ...draft, nm });
          remember(annotation.annotation);
        }
      }
    }

    return await doc.download({ mode: "rewrite" });
  } finally {
    await doc.close();
  }
}

export function isPdfExportScopeActive(scope: CommandScope): boolean {
  const current = getWindowDatabaseConnection();
  return (
    !scope.signal?.aborted &&
    !!current &&
    scope.databaseName === current.databaseName &&
    scope.connectionId === current.connectionId &&
    scope.databaseName === useSettingStore.getState().setting.database.active
  );
}

function assertPdfExportScopeActive(scope: CommandScope): void {
  scope.signal?.throwIfAborted();
  if (!isPdfExportScopeActive(scope))
    throw new DOMException("PDF export source changed", "AbortError");
}

export async function openPdfExportArticle(scope: CommandScope, articleId: number): Promise<void> {
  assertPdfExportScopeActive(scope);
  await openEntity({ kind: "article", id: articleId });
}

export class PdfAreaImageError extends Error {
  constructor(recordId: number, cause: unknown) {
    super(`PDF area image failed: ${recordId}`, { cause });
    this.name = "PdfAreaImageError";
  }
}

type ExportPage = Pick<PageInfo, "ref" | "index" | "rotation">;

/** 区域图片全部准备成功后才允许创建文章；资源目录与取消信号跟随来源作用域。 */
export async function renderAreaAnnotationImages({
  render,
  pages,
  areas,
  scope,
}: {
  render: Pick<RenderCapability, "renderPage">;
  pages: readonly ExportPage[];
  areas: readonly PdfAnnotation[];
  scope: CommandScope;
}): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  assertPdfExportScopeActive(scope);
  if (areas.length === 0) return result;
  const context = areas.some(record => !record.areaData?.captureUrl?.trim())
    ? await readLibraryFileContext(scope)
    : undefined;
  assertPdfExportScopeActive(scope);

  const pageByIndex = new Map<number, ExportPage>();
  for (const page of pages) {
    pageByIndex.set(page.index, page);
  }

  for (const record of areas) {
    assertPdfExportScopeActive(scope);
    const existingUrl = record.areaData?.captureUrl?.trim();
    if (existingUrl) {
      result.set(record.id, existingUrl);
      continue;
    }
    const pageIndex = Math.max(0, annotationPage(record) - 1);
    const pageInfo = pageByIndex.get(pageIndex);
    const rect = annotationRect(record);
    try {
      if (!pageInfo || !rect || rect.width <= 0 || rect.height <= 0) {
        throw new Error("区域标注缺少有效页面或几何信息");
      }
      const scale = Math.min(
        2,
        Math.sqrt(SNAPSHOT_MAX_PIXELS / Math.max(1, rect.width * rect.height))
      );
      const image = await render.renderPage(pageInfo.ref, {
        rect,
        scale,
        rotation: pageInfo.rotation,
        format: "png",
        signal: scope.signal,
      });
      assertPdfExportScopeActive(scope);
      const blob = await image.blob();
      assertPdfExportScopeActive(scope);
      const file = new File([blob], `pdf-area-p${pageIndex + 1}-${record.id}.png`, {
        type: "image/png",
      });
      const url = await uploadResource(file, scope.signal, context);
      assertPdfExportScopeActive(scope);
      if (!url) throw new Error("区域截图上传未返回资源地址");
      result.set(record.id, url);
    } catch (error) {
      assertPdfExportScopeActive(scope);
      throw new PdfAreaImageError(record.id, error);
    }
  }
  return result;
}

/**
 * 将当前筛选后的标注生成一篇新的 Tau 文章（区域标注内嵌真实截图）。
 */
export async function createArticleFromPdfAnnotations({
  title,
  records,
  outline,
  options,
  labels,
  render,
  pages,
  scope,
}: {
  title: string;
  records: readonly PdfAnnotation[];
  outline: readonly OutlineRow[];
  options: NotesExportOptions;
  labels: ExportMarkdownLabels;
  render: Pick<RenderCapability, "renderPage">;
  pages: readonly ExportPage[];
  scope: CommandScope;
}): Promise<IArticle> {
  assertPdfExportScopeActive(scope);
  const exportLabels = captureExportLabels(labels, records);
  const commands = bindDatabaseCommands({ createArticle }, scope);
  const { areas } = partitionExportRecords(records);
  const areaImageUrls = await renderAreaAnnotationImages({ render, pages, areas, scope });
  assertPdfExportScopeActive(scope);

  const blocks = annotationsExportBlocks({
    title,
    records,
    outline,
    options,
    labels: exportLabels,
    areaImageUrls,
  });

  const content: Descendant[] = blocks.flatMap(block =>
    typeof block === "string" ? importFromMarkdown(block) : structuredClone([...block])
  );
  const articleTitle = title.trim()
    ? `${title.trim()} — ${exportLabels.titleSuffix}`
    : exportLabels.titleSuffix;

  return commands.createArticle({
    title: articleTitle,
    content,
    bannerBg: "",
    bannerPosition: "center",
    isTop: false,
    author: "",
    links: [],
    tags: [],
    isDelete: false,
    count: getContentLength(content),
  });
}
