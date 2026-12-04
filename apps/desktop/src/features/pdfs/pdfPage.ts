/**
 * PDF 单页位图：白板文档卡的卡面与速览用。复用共享 EmbedPDF 引擎按需加载，文档句柄按资料库和文件身份复用，
 * 渲染结果是 Blob，按「文件 + 页 + 宽度」缓存；最近用过的保留 MAX_PAGES 张，超出的释放。
 * 卡面只在画面里时才请求（调用方负责），离开画面的页随缓存淘汰释放。
 */

import { useEffect, useState } from "react";
import type { DocumentHandle, PageLayout } from "@embedpdf/engine";
import { readBinaryFile } from "@/commands";
import type { Pdf } from "@/types";
import { resolvePdfPath, useDatabaseReady } from "./queries";

interface OpenedPdf {
  doc: DocumentHandle;
  pages: PageLayout[];
  pageCount: number;
}

/** 正在渲染的文档保留到最后一个使用者结束，再按最近访问顺序回收。 */
const MAX_DOCUMENTS = 4;
const MAX_PAGES = 48;

interface OpenDocument {
  loading: Promise<OpenedPdf>;
  users: number;
}

interface RenderedPage {
  blob: Blob;
  page: number;
  pageCount: number;
}

const documents = new Map<string, OpenDocument>();
const pages = new Map<string, Promise<RenderedPage>>();
const documentKey = (database: string, pdf: Pdf) =>
  JSON.stringify([database, pdf.id, pdf.updateTime, pdf.isLocal ? pdf.filePath : pdf.remoteUrl]);

async function openDocument(pdf: Pdf): Promise<OpenedPdf> {
  const [{ getPdfEngine }, bytes] = await Promise.all([
    import("./reader/engine"),
    resolvePdfPath(pdf).then(readBinaryFile),
  ]);
  const doc = await getPdfEngine().open({ kind: "bytes", bytes: bytes.slice() });
  try {
    const list = await doc.pages.list();
    return { doc, pages: list.pages, pageCount: list.pageCount };
  } catch (error) {
    await doc.close().catch(() => undefined);
    throw error;
  }
}

async function withDocument<T>(
  database: string,
  pdf: Pdf,
  read: (opened: OpenedPdf) => T | Promise<T>
): Promise<T> {
  const key = documentKey(database, pdf);
  let entry = documents.get(key);
  if (entry) documents.delete(key);
  else {
    const loading = openDocument(pdf);
    entry = { loading, users: 0 };
    void loading.catch(() => {
      if (documents.get(key)?.loading === loading) documents.delete(key);
    });
  }
  documents.set(key, entry);
  entry.users++;
  try {
    return await read(await entry.loading);
  } finally {
    entry.users--;
    for (const [oldKey, old] of documents) {
      if (documents.size <= MAX_DOCUMENTS) break;
      if (old.users) continue;
      documents.delete(oldKey);
      void old.loading.then(({ doc }) => doc.close()).catch(() => undefined);
    }
  }
}

export function getPdfPageCount(database: string, pdf: Pdf) {
  return withDocument(database, pdf, opened => opened.pageCount);
}

async function renderPage(
  opened: OpenedPdf,
  pageNumber: number,
  width: number
): Promise<RenderedPage> {
  if (opened.pageCount <= 0 || opened.pages.length === 0) {
    throw new Error("PDF 不包含页面");
  }
  const actualPage = Math.min(Math.max(1, pageNumber), opened.pageCount);
  const pageInfo = opened.pages[actualPage - 1];
  const rendered = await opened.doc.page(pageInfo.ref).render.image({
    viewport: { kind: "width", width },
    rotation: pageInfo.rotation,
    format: "webp",
    quality: 0.9,
  });
  const blob = await rendered.blob();
  return { blob, page: actualPage, pageCount: opened.pageCount };
}

const bucket = (width: number) => Math.max(160, Math.ceil(width / 160) * 160);

export function loadPdfPage(database: string, pdf: Pdf, pageNumber: number, width: number) {
  const key = `${documentKey(database, pdf)}:${pageNumber}:${bucket(width)}`;
  const cached = pages.get(key);
  if (cached) {
    pages.delete(key);
    pages.set(key, cached);
    return cached;
  }
  const rendering = withDocument(database, pdf, opened =>
    renderPage(opened, pageNumber, bucket(width))
  );
  pages.set(key, rendering);
  if (pages.size > MAX_PAGES) {
    const oldest = pages.keys().next();
    if (!oldest.done) pages.delete(oldest.value);
  }
  void rendering.catch(() => {
    if (pages.get(key) === rendering) pages.delete(key);
  });
  return rendering;
}

type PageImage = {
  key: string;
  url: string | null;
  error: boolean;
  page?: number;
  pageCount?: number;
};

export function usePdfPage(pdf: Pdf, page: number, width: number, enabled: boolean) {
  const { database } = useDatabaseReady();
  const key = `${documentKey(database, pdf)}:${page}:${bucket(width)}`;
  const [image, setImage] = useState<PageImage | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let url: string | undefined;
    loadPdfPage(database, pdf, page, width).then(
      result => {
        if (!alive) return;
        url = URL.createObjectURL(result.blob);
        setImage({ key, url, error: false, page: result.page, pageCount: result.pageCount });
      },
      error => {
        if (!alive) return;
        // 打开、渲染或编码失败时卡面只变成错误占位，界面上没有原因
        console.error("[pdf] 页面渲染失败", { database, pdfId: pdf.id, page }, error);
        setImage({ key, url: null, error: true });
      }
    );
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key 包含库、文件、页码与宽度档
  }, [key, enabled]);
  return enabled && image?.key === key ? image : null;
}
