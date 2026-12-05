/**
 * PDF 首页缩略图：渲染端复用共享 EmbedPDF 引擎（PDFium WASM worker）画第 1 页 → webp，交主进程落盘并顺带记录页数。
 * 生成时机：导入时（手里已有字节）、打开详情时（文件已就位）、列表页为缺图的本地文件补生成。
 * 远程文件在列表页不补（会触发下载），打开过一次后才有图。
 */

import { readBinaryFile, savePdfThumbnail } from "@/commands";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import { queryClient } from "@/queryClient";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";

/** 缩略图宽度（像素）：封面格约 140–180 CSS 像素，按 2 倍图出 */
const THUMB_WIDTH = 360;

// 引擎模块按需加载，不进入主窗口冷启动包
async function loadEngine() {
  const { getPdfEngine } = await import("./reader/engine");
  return getPdfEngine();
}

export interface PdfImportInspection {
  image: Uint8Array | null;
  pageCount: number | null;
  metadata: { title: string | null; author: string | null };
}

async function renderFirstPage(
  doc: Awaited<ReturnType<Awaited<ReturnType<typeof loadEngine>>["open"]>>
): Promise<{ image: Uint8Array; pageCount: number }> {
  const { pages, pageCount } = await doc.pages.list();
  const first = pages[0];
  if (!first) throw new Error("PDF 不包含页面");
  const rendered = await doc.page(first.ref).render.image({
    viewport: { kind: "width", width: THUMB_WIDTH },
    rotation: first.rotation,
    format: "webp",
    quality: 0.82,
  });
  const blob = await rendered.blob();
  return { image: new Uint8Array(await blob.arrayBuffer()), pageCount };
}

async function renderThumbnail(
  bytes: Uint8Array
): Promise<{ image: Uint8Array; pageCount: number }> {
  const engine = await loadEngine();
  // 传独立拷贝，避免调用方持有的字节缓冲被引擎转移
  const doc = await engine.open({ kind: "bytes", bytes: bytes.slice() });
  try {
    return await renderFirstPage(doc);
  } finally {
    await doc.close().catch(() => undefined);
  }
}

/** 导入时单次打开 PDF：预读内置 Info 字典（title / author）并生成首页缩略图，加密或坏文件降级为空不阻断导入 */
export async function inspectPdfForImport(bytes: Uint8Array): Promise<PdfImportInspection> {
  const empty: PdfImportInspection = {
    image: null,
    pageCount: null,
    metadata: { title: null, author: null },
  };
  try {
    const engine = await loadEngine();
    const doc = await engine.open({ kind: "bytes", bytes: bytes.slice() });
    try {
      const [meta, thumb] = await Promise.all([
        doc.metadata.get().catch(() => null),
        renderFirstPage(doc).catch(() => null),
      ]);
      return {
        image: thumb?.image ?? null,
        pageCount: thumb?.pageCount ?? null,
        metadata: {
          title: meta?.title ?? null,
          author: meta?.author ?? null,
        },
      };
    } finally {
      await doc.close().catch(() => undefined);
    }
  } catch (error) {
    console.warn("[pdfs] 导入预读内置元信息 / 缩略图失败", error);
    return empty;
  }
}

/** 读前几页的文字层（「从首页提取」DOI / arXiv 用）；扫描版没有文字层时返回空串 */
export async function readLeadingText(bytes: Uint8Array, pageLimit = 2): Promise<string> {
  const engine = await loadEngine();
  const doc = await engine.open({ kind: "bytes", bytes: bytes.slice() });
  try {
    const { pages } = await doc.pages.list();
    const texts: string[] = [];
    for (const page of pages.slice(0, pageLimit))
      texts.push((await doc.page(page.ref).text.get()).text);
    return texts.join("\n");
  } finally {
    await doc.close().catch(() => undefined);
  }
}

/** 渲染并保存；失败只记日志（缩略图缺失时列表回落文字封面） */
export async function saveThumbnailFromBytes(
  pdfId: number,
  bytes: Uint8Array,
  input?: LibraryFileContext
): Promise<void> {
  const commands = bindDatabaseCommands({ savePdfThumbnail }, input ?? currentCommandScope());
  try {
    const { image, pageCount } = await renderThumbnail(bytes);
    await commands.savePdfThumbnail(pdfId, image, pageCount);
  } catch (error) {
    console.warn(`[pdfs] 生成缩略图失败: id=${pdfId}`, error);
  }
}

/* ───────── 串行队列：同一时刻只渲染一个，队列清空后统一刷新列表 ───────── */

const queued = new Set<string>();
/** 本次运行里失败过的不再重试，免得坏文件每次进列表都重跑 */
const failed = new Set<string>();
let running: Promise<void> = Promise.resolve();

export function enqueueThumbnail(pdfId: number, filePath: string): void {
  const scope = currentCommandScope();
  const key = JSON.stringify([scope?.databaseName, scope?.connectionId, pdfId]);
  const commands = bindDatabaseCommands({ readBinaryFile, savePdfThumbnail }, scope);
  if (queued.has(key) || failed.has(key)) return;
  queued.add(key);
  running = running.then(async () => {
    try {
      const bytes = await commands.readBinaryFile(filePath);
      const { image, pageCount } = await renderThumbnail(bytes);
      await commands.savePdfThumbnail(pdfId, image, pageCount);
    } catch (error) {
      failed.add(key);
      console.warn(`[pdfs] 生成缩略图失败: id=${pdfId}`, error);
    } finally {
      queued.delete(key);
      if (queued.size === 0) void queryClient.invalidateQueries({ queryKey: ["pdfs", "library"] });
    }
  });
}
