/**
 * 电子书（EPUB 等非 PDF 格式）数据层：
 * - 列表与索引状态按数据库分 key；元数据/标签修改只失效 library 与 detail，不动 updateTime；
 * - 订阅主进程 ebook:changed 与 ebook-index:status-changed 保持跨页同步。
 */

import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { on } from "@/electron";
import { queryClient } from "@/queryClient";
import { useSettingsStore } from "@/app/settingsStore";
import { aiNotifyText } from "@/services/notifications/ai.i18n";
import { isViewingPage, notifyAiTask } from "@/services/notifications/aiNotify";
import { openPage } from "@/services/page-navigation";
import { toast } from "@tau/ui";
import { isMobiDrmError, isMobiDrmProtected, type EbookParseOptions } from "@tau/epub-engine";
import {
  addEbookAnnotation,
  addEbookBookmark,
  batchUpdateEbooks,
  convertFileSrc,
  createEbook,
  ensureEbookIndex,
  findEbooksByHash,
  getEbookAnnotations,
  getEbookBookmarks,
  getEbookById,
  getEbookIndexStatus,
  getEbookIndexStatuses,
  getEbookLibrary,
  importEbook,
  patchEbookMeta,
  rebuildEbookIndex,
  removeEbook,
  removeEbookAnnotation,
  removeEbookBookmark,
  removeFile,
  selectFile,
  showInFolder,
  updateEbookAnnotation,
  updateEbookFile,
  updateEbookParseOptions,
  type EbookBatchUpdateInput,
} from "@/commands";
import { hasRemoteUploadTarget, uploadRemoteResource } from "@/services/resource-upload";
import useSettingStore from "@/stores/useSettingStore";
import { copyFileToLocal, remoteResourceToLocal } from "@/utils/resouce";
import { resolveLocalMediaPath } from "@/utils/localMediaPath";
import { normalizeTags } from "@/utils/tags";
import { captureLibraryFiles } from "@/services/library-files";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import {
  bindDatabaseCommands,
  currentCommandScope,
  databaseQueryKey,
  getDatabaseConnection,
} from "@/services/command-context";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { pdfSourceFingerprint } from "@/features/pdfs/reader/nativeAnnotationSource";
import { useDatabaseReady, type PdfImportItem } from "@/features/pdfs/queries";
import type { PdfEntry } from "@/features/pdfs/model";
import type {
  CreateEbookAnnotation,
  CreateEbookBookmark,
  Ebook,
  EbookAnnotation,
  EbookLibraryItem,
  EbookMetaPatch,
  EbookParseOptionsUpdate,
} from "@/types";
import { ebookDisplayTitle, ebookText } from "./i18n";
import { detectEbookFormat, isEbookFile, toUnifiedEbookEntry } from "./model";

const EBOOK_ANNOTATION_COMMANDS = {
  getEbookAnnotations,
  addEbookAnnotation,
  updateEbookAnnotation,
  removeEbookAnnotation,
};
const EBOOK_BOOKMARK_COMMANDS = { getEbookBookmarks, addEbookBookmark, removeEbookBookmark };
const EBOOK_INDEX_COMMANDS = { getEbookIndexStatus, ensureEbookIndex, rebuildEbookIndex };
const EBOOK_LIBRARY_COMMANDS = { fetchEbookLibrary, getEbookIndexStatuses };
const EBOOK_DETAIL_COMMANDS = { getEbookById };

const EBOOK_ACTION_COMMANDS = {
  createEbook,
  importEbook,
  patchEbookMeta,
  batchUpdateEbooks,
  removeEbook,
  updateEbookFile,
  updateEbookParseOptions,
  captureLibraryFiles,
  ensureEbookIndex,
};

export const ebookLibraryKey = (database: string) => ["ebooks", "library", database] as const;
const ebookIndexKey = (database: string, ids: number[]) =>
  ["ebooks", "index", database, ids] as const;
export const ebookIndexOneKey = (database: string, id: number) =>
  ["ebooks", "index-one", database, id] as const;
export const ebookDetailKey = (database: string, id: number, connectionId?: string) =>
  databaseQueryKey(["ebooks", "detail", database, id] as const, connectionId);
export const ebookAnnotationsKey = (database: string, bookId: number) =>
  ["ebooks", "annotations", database, bookId] as const;
export const ebookBookmarksKey = (database: string, bookId: number) =>
  ["ebooks", "bookmarks", database, bookId] as const;

const isEbookMetaQuery = (queryKey: readonly unknown[]) =>
  queryKey[0] === "ebooks" && (queryKey[1] === "library" || queryKey[1] === "detail");

const isEbookLibraryOrIndexQuery = (queryKey: readonly unknown[]) =>
  isEbookMetaQuery(queryKey) ||
  (queryKey[0] === "ebooks" && (queryKey[1] === "index" || queryKey[1] === "index-one"));

const inDatabase = (queryKey: readonly unknown[], database: string) =>
  typeof queryKey[2] === "string" &&
  queryKey[2].replace(/\.db$/, "") === database.replace(/\.db$/, "");

export const invalidateEbookMeta = (client: ReturnType<typeof useQueryClient>, database: string) =>
  client.invalidateQueries({
    predicate: query => isEbookMetaQuery(query.queryKey) && inDatabase(query.queryKey, database),
  });

export const invalidateEbookLibraryAndIndex = (
  client: ReturnType<typeof useQueryClient>,
  database: string
) =>
  client.invalidateQueries({
    predicate: query =>
      isEbookLibraryOrIndexQuery(query.queryKey) && inDatabase(query.queryKey, database),
  });

on("ebook:changed", (_event, { databaseName }: { databaseName: string }) => {
  void queryClient.invalidateQueries({
    predicate: query =>
      query.queryKey[0] === "ebooks" &&
      query.queryKey[1] !== "file" &&
      inDatabase(query.queryKey, databaseName),
  });
});

on("ebook-index:status-changed", (_event, payload: { bookId: number; mainDbName: string }) => {
  if (!payload?.mainDbName) return;
  void invalidateEbookLibraryAndIndex(queryClient, payload.mainDbName);
});

interface EbookLibraryRow {
  item: EbookLibraryItem;
  coverUrl: string | null;
}

export async function fetchEbookLibrary(): Promise<EbookLibraryRow[]> {
  const commands = bindDatabaseCommands({ getEbookLibrary, convertFileSrc }, currentCommandScope());
  const items = await commands.getEbookLibrary();
  return Promise.all(
    items.map(async item => ({
      item,
      coverUrl: item.coverPath
        ? `${await commands.convertFileSrc(item.coverPath)}?v=${item.coverVersion ?? item.updateTime}`
        : null,
    }))
  );
}

export function useEbookLibrary() {
  const { database, ready } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(EBOOK_LIBRARY_COMMANDS, database);
  const library = useQuery({
    queryKey: databaseQueryKey(ebookLibraryKey(database), connectionId),
    queryFn: commands.fetchEbookLibrary,
    enabled: ready,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  const ids = useMemo(() => (library.data ?? []).map(row => row.item.id), [library.data]);
  const index = useQuery({
    queryKey: databaseQueryKey(ebookIndexKey(database, ids), connectionId),
    queryFn: () => commands.getEbookIndexStatuses({ bookIds: ids, mainDbName: database }),
    enabled: ready && ids.length > 0,
    staleTime: 30_000,
    refetchInterval: query => {
      const values = Object.values(query.state.data ?? {});
      return values.some(s => s.state === "building") ? 3000 : false;
    },
  });
  const entries = useMemo<PdfEntry[] | null>(() => {
    if (!library.data) return null;
    const statuses = index.data ?? {};
    return library.data.map(({ item, coverUrl }) =>
      toUnifiedEbookEntry(item, statuses[item.id], coverUrl)
    );
  }, [library.data, index.data]);
  return { entries, loading: library.isPending, error: library.error };
}

export function useEbookDetail(id: number) {
  const { database, ready } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(EBOOK_DETAIL_COMMANDS, database);
  const query = useQuery({
    queryKey: ebookDetailKey(database, id, connectionId),
    queryFn: () => commands.getEbookById(id),
    enabled: ready && id > 0,
    staleTime: Infinity,
  });
  return { book: query.data ?? null, loading: query.isPending, error: query.error };
}

export function useEbookAnnotations(bookId: number) {
  const client = useQueryClient();
  const { database, ready } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(EBOOK_ANNOTATION_COMMANDS, database);
  const key = useMemo(
    () => databaseQueryKey(ebookAnnotationsKey(database, bookId), connectionId),
    [database, bookId, connectionId]
  );
  const isCurrent = useCallback(
    () => getDatabaseConnection(database)?.connectionId === connectionId,
    [database, connectionId]
  );
  const query = useQuery({
    queryKey: key,
    queryFn: () => commands.getEbookAnnotations(bookId),
    enabled: ready && bookId > 0,
    staleTime: 30_000,
  });

  const invalidate = useCallback(async () => {
    if (!isCurrent()) return;
    await client.invalidateQueries({ queryKey: key });
    await invalidateEbookMeta(client, database);
  }, [client, key, database, isCurrent]);

  const add = useCallback(
    async (input: CreateEbookAnnotation) => {
      const created = await commands.addEbookAnnotation(input);
      if (!isCurrent()) return created;
      client.setQueryData<EbookAnnotation[]>(key, prev => [...(prev ?? []), created]);
      void invalidateEbookMeta(client, database);
      return created;
    },
    [client, key, database, commands, isCurrent]
  );

  const update = useCallback(
    async (annotation: EbookAnnotation) => {
      const saved = await commands.updateEbookAnnotation(annotation);
      if (!isCurrent()) return saved;
      client.setQueryData<EbookAnnotation[]>(key, prev =>
        (prev ?? []).map(item => (item.id === saved.id ? saved : item))
      );
      return saved;
    },
    [client, key, commands, isCurrent]
  );

  const remove = useCallback(
    async (id: number) => {
      await commands.removeEbookAnnotation(id);
      if (!isCurrent()) return;
      client.setQueryData<EbookAnnotation[]>(key, prev =>
        (prev ?? []).filter(item => item.id !== id)
      );
      void invalidateEbookMeta(client, database);
    },
    [client, key, database, commands, isCurrent]
  );

  return {
    annotations: query.data ?? [],
    loading: query.isPending,
    add,
    update,
    remove,
    invalidate,
  };
}

export function useEbookBookmarks(bookId: number) {
  const client = useQueryClient();
  const { database, ready } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(EBOOK_BOOKMARK_COMMANDS, database);
  const key = useMemo(
    () => databaseQueryKey(ebookBookmarksKey(database, bookId), connectionId),
    [database, bookId, connectionId]
  );
  const isCurrent = useCallback(
    () => getDatabaseConnection(database)?.connectionId === connectionId,
    [database, connectionId]
  );
  const query = useQuery({
    queryKey: key,
    queryFn: () => commands.getEbookBookmarks(bookId),
    enabled: ready && bookId > 0,
    staleTime: 30_000,
  });

  const add = useCallback(
    async (input: CreateEbookBookmark) => {
      const created = await commands.addEbookBookmark(input);
      if (!isCurrent()) return created;
      client.setQueryData(key, (prev: typeof query.data) => [created, ...(prev ?? [])]);
      return created;
    },
    [client, key, commands, isCurrent]
  );

  const remove = useCallback(
    async (id: number) => {
      await commands.removeEbookBookmark(id);
      if (!isCurrent()) return;
      client.setQueryData(key, (prev: typeof query.data) =>
        (prev ?? []).filter(item => item.id !== id)
      );
    },
    [client, key, commands, isCurrent]
  );

  return {
    bookmarks: query.data ?? [],
    loading: query.isPending,
    add,
    remove,
  };
}

export function useEbookIndex(book: Ebook, resolvedPath: string | null) {
  const client = useQueryClient();
  const { database, ready } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(EBOOK_INDEX_COMMANDS, database);
  const isCurrent = useCallback(
    () => getDatabaseConnection(database)?.connectionId === connectionId,
    [database, connectionId]
  );
  const [preparing, setPreparing] = useState(false);

  const statusQuery = useQuery({
    queryKey: databaseQueryKey(ebookIndexOneKey(database, book.id), connectionId),
    queryFn: () => commands.getEbookIndexStatus({ bookId: book.id, mainDbName: database }),
    enabled: ready && book.id > 0,
    staleTime: 15_000,
    refetchInterval: query => {
      const state = query.state.data?.state;
      return state === "building" ? 2500 : false;
    },
  });

  const ensure = useCallback(async () => {
    setPreparing(true);
    try {
      const status = await commands.ensureEbookIndex({
        bookId: book.id,
        mainDbName: database,
        resolvedPath: resolvedPath ?? undefined,
      });
      if (isCurrent())
        client.setQueryData(
          databaseQueryKey(ebookIndexOneKey(database, book.id), connectionId),
          status
        );
      return status;
    } finally {
      setPreparing(false);
    }
  }, [book.id, database, resolvedPath, client, commands, connectionId, isCurrent]);

  const rebuild = useCallback(async () => {
    setPreparing(true);
    try {
      const status = await commands.rebuildEbookIndex({
        bookId: book.id,
        mainDbName: database,
        resolvedPath: resolvedPath ?? undefined,
      });
      if (isCurrent())
        client.setQueryData(
          databaseQueryKey(ebookIndexOneKey(database, book.id), connectionId),
          status
        );
      return status;
    } finally {
      setPreparing(false);
    }
  }, [book.id, database, resolvedPath, client, commands, connectionId, isCurrent]);

  return {
    status: statusQuery.data ?? null,
    preparing,
    ensure,
    rebuild,
  };
}

export async function existingEbookHashes(hashes: string[]): Promise<Set<string>> {
  const commands = bindDatabaseCommands({ findEbooksByHash }, currentCommandScope());
  return new Set((await commands.findEbooksByHash(hashes)).map(row => row.hash));
}

export async function resolveEbookPath(book: Ebook, context?: LibraryFileContext): Promise<string> {
  if (book.isLocal) return resolveLocalMediaPath(book.filePath, context);
  if (!book.remoteUrl) throw new Error("无法定位电子书文件");
  return remoteResourceToLocal(book.remoteUrl, undefined, context);
}

export function useEbookActions() {
  const client = useQueryClient();
  const mainDbName = useSettingStore(s => s.setting.database.active);
  const { commands } = useDatabaseCommands(EBOOK_ACTION_COMMANDS, mainDbName);
  const invalidateMeta = () => invalidateEbookMeta(client, mainDbName);
  const invalidate = () => invalidateEbookLibraryAndIndex(client, mainDbName);

  const mimeForFormat = (format: ReturnType<typeof detectEbookFormat>) => {
    if (format === "mobi" || format === "azw3") return "application/x-mobipocket-ebook";
    if (format === "txt") return "text/plain";
    return "application/epub+zip";
  };

  const importOne = async (
    file: File,
    bytes: Uint8Array,
    hash: string,
    tags: string[],
    upload: boolean,
    context: LibraryFileContext,
    parseOptions?: EbookParseOptions | null
  ) => {
    const format = detectEbookFormat(file.name);
    if ((format === "mobi" || format === "azw3") && isMobiDrmProtected(bytes)) {
      throw new Error("MOBI_DRM_ENCRYPTED: 该文件受 Kindle DRM 加密保护，暂不支持解密阅读");
    }
    const bound = bindDatabaseCommands({ importEbook, removeFile }, context);
    let remoteUrl = "";
    if (upload && hasRemoteUploadTarget(useSettingStore.getState().setting.imageBed)) {
      try {
        remoteUrl = await uploadRemoteResource(
          { name: file.name, mimeType: mimeForFormat(format), content: bytes },
          new AbortController().signal
        );
      } catch (error) {
        console.error("[ebooks] 上传失败", error);
      }
    }
    const filePath = remoteUrl ? "" : await copyFileToLocal(file, file.name, context);
    try {
      const result = await bound.importEbook({
        format,
        fileName: file.name,
        filePath,
        isLocal: !remoteUrl,
        remoteUrl,
        tags,
        contentHash: hash,
        parseOptions: parseOptions ?? null,
      });
      if (!result.created && filePath && filePath !== result.book.filePath) {
        try {
          await bound.removeFile(await resolveLocalMediaPath(filePath, context));
        } catch (error) {
          console.warn("[ebooks] 清理重复导入临时文件失败", error);
        }
      }
      return result;
    } catch (error) {
      if (filePath) {
        try {
          await bound.removeFile(await resolveLocalMediaPath(filePath, context));
        } catch {
          // ignore
        }
      }
      throw error;
    }
  };

  return {
    async importFiles(items: PdfImportItem[], upload: boolean) {
      const books = items.filter(({ file }) => isEbookFile(file));
      if (books.length === 0) return { createdIds: [], added: 0, merged: 0 };
      const toastId = toast.loading(
        books.length > 1
          ? ebookText("feedback.added", { count: books.length })
          : ebookText("feedback.addingNamed", { name: books[0].file.name })
      );
      const createdIds: number[] = [];
      let added = 0;
      let merged = 0;
      try {
        const { context } = await commands.captureLibraryFiles();
        const bound = bindDatabaseCommands({ findEbooksByHash, batchUpdateEbooks }, context);
        const existing = new Map<string, number>();
        for (const item of books) {
          try {
            const bytes = new Uint8Array(await item.file.arrayBuffer());
            const hash = item.hash ?? (await pdfSourceFingerprint(bytes));
            const tags = normalizeTags(item.tags ?? [], { hierarchical: true });
            const duplicate = existing.get(hash) ?? (await bound.findEbooksByHash([hash]))[0]?.id;
            if (duplicate != null) {
              const res = await bound.batchUpdateEbooks({ ids: [duplicate], addTags: tags });
              if (!res.skippedIds.includes(duplicate)) {
                existing.set(hash, duplicate);
                merged += 1;
                continue;
              }
            }
            const res = await importOne(
              item.file,
              bytes,
              hash,
              tags,
              upload,
              context,
              item.parseOptions
            );
            existing.set(hash, res.book.id);
            if (res.created) {
              createdIds.push(res.book.id);
              added += 1;
            } else {
              merged += 1;
            }
          } catch (error) {
            console.error("[ebooks] 添加失败", error);
            if (isMobiDrmError(error)) {
              toast.error(ebookText("feedback.drmUnsupported", { name: item.file.name }));
            } else {
              toast.error(ebookText("feedback.addNamedFailed", { name: item.file.name }));
            }
          }
        }
      } finally {
        if (added > 0 || merged > 0) {
          toast.resolve(
            toastId,
            merged > 0
              ? ebookText("feedback.addedMerged", { added, merged })
              : ebookText("feedback.added", { count: added })
          );
        } else {
          toast.dismiss(toastId);
        }
        await invalidate();
      }
      return { createdIds, added, merged };
    },

    async addRemote(url: string, fileName: string, tags: string[] = []) {
      await commands.createEbook({
        format: detectEbookFormat(fileName),
        fileName,
        filePath: "",
        isLocal: false,
        remoteUrl: url,
        tags,
      });
      await invalidate();
    },

    async patchMeta(id: number, patch: EbookMetaPatch) {
      await commands.patchEbookMeta(id, patch);
      await invalidateMeta();
    },

    async batchUpdate(input: EbookBatchUpdateInput) {
      const result = await commands.batchUpdateEbooks(input);
      await invalidateMeta();
      return result;
    },

    async uploadToCloud(entry: PdfEntry) {
      const raw = entry.ebookRaw;
      if (!raw) return;
      const toastId = toast.loading(ebookDisplayTitle(raw));
      try {
        const { context, commands: files } = await commands.captureLibraryFiles();
        const bound = bindDatabaseCommands({ updateEbookFile }, context);
        const bytes = await files.readBinaryFile(await resolveEbookPath(raw, context));
        const url = await uploadRemoteResource(
          {
            name: raw.fileName,
            mimeType: mimeForFormat(raw.format),
            content: new Uint8Array(bytes),
          },
          new AbortController().signal
        );
        if (!url) throw new Error("上传未返回地址");
        await bound.updateEbookFile({
          id: raw.id,
          isLocal: false,
          remoteUrl: url,
          filePath: "",
        });
        toast.resolve(toastId, "已上传到云端");
      } catch (error) {
        console.error("[ebooks] 上传失败", error);
        toast.dismiss(toastId);
        toast.error("上传失败");
      }
      await invalidate();
    },

    async reveal(entry: PdfEntry) {
      const { context } = await commands.captureLibraryFiles();
      await showInFolder(await resolveLocalMediaPath(entry.raw.filePath, context));
    },

    async relocate(entry: PdfEntry) {
      const picked = await selectFile({
        properties: ["openFile"],
        filters: [{ name: "Ebooks", extensions: ["epub", "mobi", "azw3", "txt"] }],
      });
      const filePath = picked?.[0];
      if (!filePath) return;
      await commands.updateEbookFile({ id: entry.id, filePath });
      await invalidate();
    },

    async updateParseOptions(params: EbookParseOptionsUpdate) {
      const updated = await commands.updateEbookParseOptions(params);
      await Promise.all([
        invalidate(),
        client.invalidateQueries({
          predicate: query =>
            query.queryKey[0] === "ebooks" &&
            (query.queryKey[1] === "annotations" || query.queryKey[1] === "bookmarks") &&
            inDatabase(query.queryKey, mainDbName) &&
            query.queryKey[3] === params.id,
        }),
      ]);
      return updated;
    },

    async buildIndex(entry: PdfEntry) {
      const raw = entry.ebookRaw;
      if (!raw) return;
      const isOnBook = () =>
        isViewingPage("pdfs") ||
        isViewingPage("ebook-detail", params => Number(params.bookId) === entry.id);
      const openBook = () => {
        useSettingsStore.getState().closeSettings();
        openPage("ebook-detail", { bookId: entry.id });
      };
      try {
        const { context } = await commands.captureLibraryFiles();
        const resolvedPath = await resolveEbookPath(raw, context);
        const task = commands.ensureEbookIndex({
          bookId: entry.id,
          resolvedPath,
          mainDbName,
        });
        await invalidate();
        const status = await task;
        if (status.state !== "ready") throw new Error(status.error || "电子书索引构建失败");
        notifyAiTask({
          id: `ebook-index:${entry.id}`,
          title: aiNotifyText("index.pdfDoneTitle"),
          body: entry.title,
          source: aiNotifyText("source.index"),
          icon: "sparkles",
          tone: "ok",
          databaseName: mainDbName,
          isOnSurface: isOnBook,
          actions: [
            { label: aiNotifyText("action.view"), primary: true, reveal: true, onClick: openBook },
          ],
        });
      } catch (error) {
        console.error("[ebooks] 建立索引失败", error);
        toast.error(`建立索引失败：${entry.title}`);
      }
      await invalidate();
    },

    async remove(entry: PdfEntry) {
      await commands.removeEbook(entry.id);
      await invalidate();
    },
  };
}
