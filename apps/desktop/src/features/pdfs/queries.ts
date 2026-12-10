import { pdfText, pdfValue } from "./i18n";
/**
 * PDF 数据层：列表（Pdf 行 + 标注数 + 缩略图，主进程一次聚合）与 AI 索引状态分两个 query，
 * 按工作区数据库分 key；有文件在建索引时轮询状态。元数据/标签写入只失效 library 与 detail，
 * 绝不碰 file（字节缓存由 updateTime 控重读，避免后台阅读器无谓重读文件）。
 */

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { on } from "@/electron";
import { queryClient } from "@/queryClient";
import { useSettingsStore } from "@/app/settingsStore";
import { aiNotifyText } from "@/services/notifications/ai.i18n";
import { isViewingPage, notifyAiTask } from "@/services/notifications/aiNotify";
import { openPage } from "@/services/page-navigation";
import { toast } from "@tau/ui";
import {
  convertFileSrc,
  createPdf,
  ensurePdfIndex,
  getPdfById,
  getPdfIndexStatuses,
  getPdfLibrary,
  importPdf,
  removeFile,
  removePdf,
  batchUpdatePdfs,
  deleteUnifiedEbookTag,
  findPdfsByHash,
  patchPdfMeta,
  renameUnifiedEbookTag,
  savePdfThumbnail,
  selectFile,
  showInFolder,
  updatePdf,
} from "@/commands";
import { hasRemoteUploadTarget, uploadRemoteResource } from "@/services/resource-upload";
import useGlobalStateStore from "@/stores/useGlobalStateStore";
import useSettingStore from "@/stores/useSettingStore";
import { remoteResourceToLocal } from "@/utils/resouce";
import type { Pdf, PdfLibraryItem, PdfMetaPatch } from "@/types";
import type { EbookParseOptions } from "@tau/epub-engine";
import type { PdfBatchUpdateInput } from "@/commands/pdf";
import { normalizeTags } from "@/utils/tags";
import {
  buildPdfTagTree,
  sanitizePdfMetadata,
  toEntry,
  type PdfEntry,
  type PdfTagNode,
} from "./model";
import { usePdfPrefs } from "./prefs";
import { pdfSourceFingerprint } from "./reader/nativeAnnotationSource";
import { inspectPdfForImport, saveThumbnailFromBytes } from "./thumbnails";
import { captureLibraryFiles } from "@/services/library-files";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { copyFileToLocal } from "@/utils/resouce";
import { resolveLocalMediaPath } from "@/utils/localMediaPath";
import { ebookLibraryKey, fetchEbookLibrary, invalidateEbookMeta } from "@/features/ebooks/queries";

const hasBridge = typeof window !== "undefined" && Boolean(window.electron);
const PDF_ACTION_COMMANDS = {
  createPdf,
  importPdf,
  patchPdfMeta,
  batchUpdatePdfs,
  removePdf,
  updatePdf,
  captureLibraryFiles,
};
const PDF_TAG_COMMANDS = { renameUnifiedEbookTag, deleteUnifiedEbookTag };

export const libraryKey = (database: string) => ["pdfs", "library", database] as const;
const indexKey = (database: string, ids: number[]) => ["pdfs", "index", database, ids] as const;
export const detailKey = (database: string, id: number) =>
  ["pdfs", "detail", database, id] as const;

const isPdfMetaQuery = (queryKey: readonly unknown[]) =>
  queryKey[0] === "pdfs" && (queryKey[1] === "library" || queryKey[1] === "detail");

const isPdfLibraryOrIndexQuery = (queryKey: readonly unknown[]) =>
  isPdfMetaQuery(queryKey) || (queryKey[0] === "pdfs" && queryKey[1] === "index");

const inDatabase = (queryKey: readonly unknown[], database: string) =>
  typeof queryKey[2] === "string" &&
  queryKey[2].replace(/\.db$/, "") === database.replace(/\.db$/, "");

export const invalidatePdfMeta = (client: ReturnType<typeof useQueryClient>, database: string) =>
  client.invalidateQueries({
    predicate: query => isPdfMetaQuery(query.queryKey) && inDatabase(query.queryKey, database),
  });

const invalidatePdfLibraryAndIndex = (
  client: ReturnType<typeof useQueryClient>,
  database: string
) =>
  client.invalidateQueries({
    predicate: query =>
      isPdfLibraryOrIndexQuery(query.queryKey) && inDatabase(query.queryKey, database),
  });

/** 当前工作区数据库名与是否已连接；PDF 域的查询都按库分 key、连上才发 */
export function useDatabaseReady() {
  const database = useSettingStore(s => s.setting.database.active);
  const ready = useGlobalStateStore(s => s.databaseStatus[database] === "ready");
  return { database, ready: hasBridge && Boolean(database) && ready };
}

// 其他窗口或页面（阅读页、批量整理）写了 PDF 行：按库失效列表与详情，不动字节缓存 file
on("pdf:changed", (_event, { databaseName }: { databaseName: string }) => {
  void invalidatePdfMeta(queryClient, databaseName);
});

/* ───────── 查询 ───────── */

interface LibraryRow {
  item: PdfLibraryItem;
  thumbnailUrl: string | null;
}

async function fetchLibrary(): Promise<LibraryRow[]> {
  const items = await getPdfLibrary();
  return Promise.all(
    items.map(async item => ({
      item,
      // 版本号 = 缩略图修改时间：重新生成后地址变化，<img> 不吃旧缓存
      thumbnailUrl: item.thumbnailPath
        ? `${await convertFileSrc(item.thumbnailPath)}?v=${item.thumbnailVersion}`
        : null,
    }))
  );
}

export function usePdfLibrary() {
  const { database, ready } = useDatabaseReady();
  const library = useQuery({
    queryKey: libraryKey(database),
    queryFn: fetchLibrary,
    enabled: ready,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  const ids = useMemo(() => (library.data ?? []).map(row => row.item.id), [library.data]);
  const index = useQuery({
    queryKey: indexKey(database, ids),
    queryFn: () => getPdfIndexStatuses({ pdfIds: ids, mainDbName: database }),
    enabled: ready && ids.length > 0,
    staleTime: 30_000,
    // 有文件在建索引（其它页面发起的也算）就轮询，直到全部落定
    refetchInterval: query =>
      query.state.data?.some(s => s.state === "building" || s.state === "pending") ? 3000 : false,
  });
  const entries = useMemo<PdfEntry[] | null>(() => {
    if (!library.data) return null;
    const statuses = new Map((index.data ?? []).map(s => [s.pdfId, s]));
    return library.data.map(({ item, thumbnailUrl }) =>
      toEntry(item, statuses.get(item.id), thumbnailUrl)
    );
  }, [library.data, index.data]);
  return { entries, loading: library.isPending, error: library.error };
}

/**
 * 侧栏标签树：文件上的标签 + 本库还没文件用上的草稿标签。
 * 默认只观察列表缓存、不主动拉取（侧栏常驻）；阅读页按需打开标签浮层时传 enabled=true 兜底拉取。
 */
export function usePdfTagTree(enabled = false): { tree: PdfTagNode[]; hasFiles: boolean } {
  const { database, ready } = useDatabaseReady();
  const library = useQuery({
    queryKey: libraryKey(database),
    queryFn: fetchLibrary,
    enabled: ready && enabled,
    staleTime: 30_000,
  });
  const ebookLibrary = useQuery({
    queryKey: ebookLibraryKey(database),
    queryFn: fetchEbookLibrary,
    enabled: ready && enabled,
    staleTime: 30_000,
  });
  const drafts = usePdfPrefs(s => s.draftTags[database]);
  return useMemo(
    () => ({
      tree: buildPdfTagTree(
        [
          ...(library.data ?? []).map(row => ({ tags: row.item.tags ?? [] })),
          ...(ebookLibrary.data ?? []).map(row => ({ tags: row.item.tags ?? [] })),
        ],
        drafts ?? []
      ),
      hasFiles: (library.data?.length ?? 0) + (ebookLibrary.data?.length ?? 0) > 0,
    }),
    [library.data, ebookLibrary.data, drafts]
  );
}

const within = (tag: string, root: string) => tag === root || tag.startsWith(root + "/");

/** 标签树改名 / 删除 / 新建：跨 pdfs + ebooks 双表原子更新并同步草稿标签 */
export function usePdfTagMutations() {
  const client = useQueryClient();
  const { database } = useDatabaseReady();
  const { commands } = useDatabaseCommands(PDF_TAG_COMMANDS, database);
  const setDraftTags = usePdfPrefs(s => s.setDraftTags);
  const invalidate = async () => {
    await Promise.all([invalidatePdfMeta(client, database), invalidateEbookMeta(client, database)]);
  };
  return {
    async rename(from: string, to: string) {
      await commands.renameUnifiedEbookTag(from, to);
      setDraftTags(database, tags => [
        ...new Set(tags.map(tag => (within(tag, from) ? to + tag.slice(from.length) : tag))),
      ]);
      await invalidate();
    },
    async remove(tag: string) {
      await commands.deleteUnifiedEbookTag(tag);
      setDraftTags(database, tags => tags.filter(item => !within(item, tag)));
      await invalidate();
    },
    create(path: string) {
      const [tag] = normalizeTags([path], { hierarchical: true });
      if (tag) setDraftTags(database, tags => (tags.includes(tag) ? tags : [...tags, tag]));
      return tag ?? "";
    },
  };
}

export function usePdfDetail(id: number) {
  const { database, ready } = useDatabaseReady();
  const query = useQuery({
    queryKey: detailKey(database, id),
    queryFn: () => getPdfById(id),
    enabled: ready && id > 0,
    // 阅读器以 updateTime 作为重载键，不在阅读时自动刷新
    staleTime: Infinity,
  });
  return { pdf: query.data ?? null, loading: query.isPending, error: query.error };
}

/* ───────── 写入 ───────── */

export interface PdfImportItem {
  file: File;
  /** 导入后要打的标签（继承当前标签、文件夹映射的层级标签） */
  tags?: string[];
  /** 预览时已算好的内容哈希，避免重复读整份文件 */
  hash?: string;
  /** 电子书固化的格式解析参数（如 TXT 编码与分章规则） */
  parseOptions?: EbookParseOptions | null;
}

/** 内容哈希（SHA-256 十六进制），导入去重用 */
export const hashPdfFile = async (file: File) =>
  pdfSourceFingerprint(new Uint8Array(await file.arrayBuffer()));

/** 预览用：返回已在库里的哈希集合 */
export async function existingPdfHashes(hashes: string[]): Promise<Set<string>> {
  const commands = bindDatabaseCommands({ findPdfsByHash }, currentCommandScope());
  return new Set((await commands.findPdfsByHash(hashes)).map(row => row.hash));
}

export const isPdfFile = (file: File) =>
  file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

/** 文件实际所在的本地路径：远程文件会下载到缓存 */
export async function resolvePdfPath(pdf: Pdf, context?: LibraryFileContext): Promise<string> {
  if (pdf.isLocal) return resolveLocalMediaPath(pdf.filePath, context);
  if (!pdf.remoteUrl) throw new Error("无法定位 PDF 文件");
  return remoteResourceToLocal(pdf.remoteUrl, undefined, context);
}

export function usePdfActions() {
  const client = useQueryClient();
  const mainDbName = useSettingStore(s => s.setting.database.active);
  const { commands } = useDatabaseCommands(PDF_ACTION_COMMANDS, mainDbName);
  const invalidateMeta = () => invalidatePdfMeta(client, mainDbName);
  const invalidate = () => invalidatePdfLibraryAndIndex(client, mainDbName);

  const importOne = async (
    file: File,
    bytes: Uint8Array,
    hash: string,
    tags: string[],
    upload: boolean,
    context: LibraryFileContext
  ) => {
    const bound = bindDatabaseCommands({ importPdf, savePdfThumbnail, removeFile }, context);
    const inspected = await inspectPdfForImport(bytes);
    const embedded = sanitizePdfMetadata(inspected.metadata, file.name);
    let remoteUrl = "";
    if (upload && hasRemoteUploadTarget(useSettingStore.getState().setting.imageBed)) {
      try {
        remoteUrl = await uploadRemoteResource(
          { name: file.name, mimeType: "application/pdf", content: bytes },
          new AbortController().signal
        );
      } catch (error) {
        console.error("[pdfs] 上传失败", error);
      }
      if (!remoteUrl)
        toast.warning(pdfText("feedback.localAfterUploadFailure", { name: pdfValue(file.name) }));
    }
    const filePath = remoteUrl ? "" : await copyFileToLocal(file, file.name, context);
    const result = await bound.importPdf({
      fileName: file.name,
      filePath,
      isLocal: !remoteUrl,
      remoteUrl,
      tags,
      category: "",
      title: embedded.title,
      author: embedded.author,
      contentHash: hash,
    });
    const { pdf, created } = result;
    if (!created && filePath && filePath !== pdf.filePath) {
      try {
        await bound.removeFile(await resolveLocalMediaPath(filePath, context));
      } catch (error) {
        console.warn("[pdfs] 清理重复导入的临时文件失败", error);
      }
    }
    if (created && inspected.image && inspected.pageCount != null) {
      try {
        await bound.savePdfThumbnail(pdf.id, inspected.image, inspected.pageCount);
      } catch (error) {
        console.warn(`[pdfs] 保存缩略图失败: id=${pdf.id}`, error);
      }
    }
    return result;
  };

  return {
    /**
     * 导入本地文件（非 PDF 跳过）；upload = 同时上传到云端。
     * 每份带上要打的标签；内容（SHA-256）已在库里的不重复建，标签追加到已有条目。
     */
    async importFiles(items: PdfImportItem[], upload: boolean) {
      const pdfs = items.filter(({ file }) => isPdfFile(file));
      if (pdfs.length === 0) {
        toast.warning(pdfText("validation.pdfOnly"));
        return;
      }
      const id = toast.loading(
        pdfs.length > 1
          ? pdfText("feedback.addingMany", { count: pdfValue(pdfs.length) })
          : pdfText("feedback.addingNamed", { name: pdfValue(pdfs[0].file.name) })
      );
      const createdIds: number[] = [];
      let added = 0;
      let merged = 0;
      try {
        const { context } = await commands.captureLibraryFiles();
        const bound = bindDatabaseCommands({ findPdfsByHash, batchUpdatePdfs }, context);
        const existing = new Map<string, number>();
        for (const item of pdfs) {
          try {
            // 一次只保留当前文件的字节，避免教材文件夹占满渲染进程内存。
            const bytes = new Uint8Array(await item.file.arrayBuffer());
            const hash = item.hash ?? (await pdfSourceFingerprint(bytes));
            const tags = normalizeTags(item.tags ?? [], { hierarchical: true });
            const duplicate = existing.get(hash) ?? (await bound.findPdfsByHash([hash]))[0]?.id;
            if (duplicate != null) {
              const result = await bound.batchUpdatePdfs({ ids: [duplicate], addTags: tags });
              if (!result.skippedIds.includes(duplicate)) {
                existing.set(hash, duplicate);
                merged += 1;
                continue;
              }
            }
            const result = await importOne(item.file, bytes, hash, tags, upload, context);
            existing.set(hash, result.pdf.id);
            if (result.created) {
              createdIds.push(result.pdf.id);
              added += 1;
            } else merged += 1;
          } catch (error) {
            console.error("[pdfs] 添加失败", error);
            toast.error(pdfText("feedback.addNamedFailed", { name: pdfValue(item.file.name) }));
          }
        }
      } catch (error) {
        console.error("[pdfs] 导入失败", error);
        toast.error(pdfText("feedback.addFailed"));
      } finally {
        if (added > 0 || merged > 0)
          toast.resolve(
            id,
            merged > 0
              ? pdfText("feedback.addedMerged", {
                  added: pdfValue(added),
                  merged: pdfValue(merged),
                })
              : pdfText("feedback.added", { count: pdfValue(added) })
          );
        else toast.dismiss(id);
        await invalidate();
      }
      return { createdIds, added, merged };
    },

    async addRemote(url: string, fileName: string, tags: string[] = []) {
      await commands.createPdf({
        fileName,
        filePath: "",
        isLocal: false,
        remoteUrl: url,
        tags,
        category: "",
      });
      await invalidate();
    },

    /** 资料信息：标题 / 标签 / 状态 / 书目字段，不动文件与 updateTime */
    async patchMeta(id: number, patch: PdfMetaPatch) {
      await commands.patchPdfMeta(id, patch);
      await invalidateMeta();
    },

    async batchUpdate(input: PdfBatchUpdateInput) {
      const result = await commands.batchUpdatePdfs(input);
      await invalidateMeta();
      return result;
    },

    async uploadToCloud(entry: PdfEntry) {
      const id = toast.loading(pdfText("feedback.uploading", { title: pdfValue(entry.title) }));
      try {
        const { context, commands: files } = await commands.captureLibraryFiles();
        const bound = bindDatabaseCommands({ updatePdf }, context);
        const bytes = await files.readBinaryFile(await resolvePdfPath(entry.raw, context));
        const url = await uploadRemoteResource(
          { name: entry.raw.fileName, mimeType: "application/pdf", content: new Uint8Array(bytes) },
          new AbortController().signal
        );
        if (!url) throw new Error("上传未返回地址");
        await bound.updatePdf({ ...entry.raw, isLocal: false, remoteUrl: url, filePath: "" });
        toast.resolve(id, pdfText("feedback.uploaded"));
      } catch (error) {
        console.error("[pdfs] 上传失败", error);
        toast.dismiss(id);
        toast.error(pdfText("feedback.uploadFailed"));
      }
      await invalidate();
    },

    async reveal(entry: PdfEntry) {
      const { context } = await commands.captureLibraryFiles();
      await showInFolder(await resolveLocalMediaPath(entry.raw.filePath, context));
    },

    /** 文件丢失时重新选择位置 */
    async relocate(entry: PdfEntry) {
      const picked = await selectFile({
        properties: ["openFile"],
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      const filePath = picked?.[0];
      if (!filePath) return;
      await commands.updatePdf({ ...entry.raw, filePath });
      await invalidate();
    },

    async buildIndex(entry: PdfEntry) {
      const isOnPdf = () =>
        isViewingPage("pdfs") ||
        isViewingPage("pdf-detail", params => Number(params.pdfId) === entry.id);
      const openPdf = () => {
        useSettingsStore.getState().closeSettings();
        openPage("pdf-detail", { pdfId: entry.id });
      };
      try {
        const { context } = await commands.captureLibraryFiles();
        const resolvedPath = await resolvePdfPath(entry.raw, context);
        // 建索引耗时长：发起后立即刷新状态，之后由状态查询轮询到落定
        const task = ensurePdfIndex({
          pdfId: entry.id,
          resolvedPath,
          fileName: entry.raw.fileName,
          mainDbName,
        });
        await invalidate();
        await task;
        notifyAiTask({
          id: `pdf-index:${entry.id}`,
          title: aiNotifyText("index.pdfDoneTitle"),
          body: aiNotifyText("index.pdfDoneBody", { title: pdfValue(entry.title) }),
          source: aiNotifyText("source.index"),
          icon: "sparkles",
          tone: "ok",
          databaseName: mainDbName,
          isOnSurface: isOnPdf,
          actions: [
            { label: aiNotifyText("action.view"), primary: true, reveal: true, onClick: openPdf },
          ],
        });
      } catch (error) {
        console.error("[pdfs] 建立索引失败", error);
        const message = pdfText("feedback.indexFailed", { title: pdfValue(entry.title) });
        const notified = notifyAiTask({
          id: `pdf-index:${entry.id}`,
          title: aiNotifyText("index.pdfFailedTitle"),
          body: message,
          source: aiNotifyText("source.index"),
          icon: "sparkles",
          tone: "danger",
          sticky: true,
          databaseName: mainDbName,
          isOnSurface: isOnPdf,
          actions: [
            { label: aiNotifyText("action.view"), primary: true, reveal: true, onClick: openPdf },
          ],
        });
        if (!notified) toast.error(message);
      }
      await invalidate();
    },

    async remove(entry: PdfEntry) {
      const startedAt = Date.now();
      const context = {
        databaseName: mainDbName,
        pdfId: entry.id,
        isLocal: entry.isLocal,
        fileMissing: entry.fileMissing,
      };
      let stage = "release-chat";
      console.info("[pdf-delete] start", context);
      try {
        // 先释放这个 PDF 下对话的宿主会话：主进程删 PDF 时连对话文件一起删
        const { default: useChatSessionStore } = await import("@/stores/useChatSessionStore");
        await useChatSessionStore
          .getState()
          .releaseBucket({ scope: "pdf-chat", domainRef: String(entry.id) });
        console.info("[pdf-delete] chat.released", {
          ...context,
          elapsedMs: Date.now() - startedAt,
        });
        stage = "delete-record";
        const changes = await commands.removePdf(entry.id);
        console.info("[pdf-delete] record.deleted", {
          ...context,
          changes,
          elapsedMs: Date.now() - startedAt,
        });
        stage = "refresh-library";
        await invalidate();
        console.info("[pdf-delete] completed", {
          ...context,
          elapsedMs: Date.now() - startedAt,
        });
      } catch (error) {
        console.error(
          "[pdf-delete] failed",
          { ...context, stage, elapsedMs: Date.now() - startedAt },
          error
        );
        throw error;
      }
    },
  };
}

/**
 * 给其他域用的建 PDF 记录（项目里导入本地 / 远程 PDF）：建完失效 PDF 域缓存；
 * 本地文件顺带生成缩略图（失败不影响建记录，列表页会补）。
 */
export function useCreatePdfRecord() {
  const client = useQueryClient();
  return async (input: Omit<Pdf, "id" | "createTime" | "updateTime">): Promise<Pdf> => {
    const { context, commands } = await captureLibraryFiles();
    const pdf = await bindDatabaseCommands({ createPdf }, context).createPdf(input);
    if (input.isLocal && input.filePath) {
      try {
        await saveThumbnailFromBytes(
          pdf.id,
          await commands.readBinaryFile(input.filePath),
          context
        );
      } catch (error) {
        console.warn("[pdfs] 生成缩略图失败", error);
      }
    }
    await invalidatePdfLibraryAndIndex(client, context.databaseName);
    return pdf;
  };
}
