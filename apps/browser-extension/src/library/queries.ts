/**
 * 伴读库的数据协议（react-query）：连上 Tau 时页面、站点、全部标注都由 Tau 分页给出；
 * 没连上时页面列表退回本机标注缓存。本机笔记与缓存随 chrome.storage 变化失效重取。
 */
import { useEffect, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  COMPANION_METHODS,
  type AnnotationToCardParams,
  type AnnotationToCardResult,
  type LibraryFeedItem,
  type LibraryFeedParams,
  type LibraryList,
  type LibraryNotesResult,
  type LibraryPagesParams,
  type LibraryRenameParams,
  type LibrarySite,
  type NoteContextResult,
  type NotebookBatchImportParams,
  type NotebookBatchImportResult,
  type NotebookListResult,
  type WebAnnotation,
  type WebPageSummary,
} from "@tau/shared/browser-companion";
import { toast } from "@tau/ui";
import { openCard } from "./helpers";
import { libraryTranslator, libraryErrorText } from "./i18n";
import { callBackground } from "../shared/extension-page";
import { isUnsupportedMethodError } from "../shared/compat";
import { URL_MIGRATION_KEY, type UrlMigrationState } from "../shared/note-storage";
import {
  LEGACY_HIDDEN_PREFIX,
  listSitePrefs,
  READING_PREFS_KEY,
  readReadingPrefs,
  SITE_PREF_PREFIX,
  writeReadingPrefs,
  writeSitePref,
  type ReadingPrefs,
  type SitePref,
} from "../shared/reading-prefs";
import {
  queryCachedFeed,
  queryCachedPages,
  readCachedPages,
  readLocalNotes,
  type StorageSnapshot,
} from "./local";

const LIBRARY_PAGE_SIZE = 50;

const libraryKeys = {
  all: ["library"] as const,
  local: ["library", "local"] as const,
};

const readSnapshot = () => chrome.storage.local.get(null) as Promise<StorageSnapshot>;

const nextOffset = <T>(last: LibraryList<T>, pages: LibraryList<T>[]) => {
  const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
  return loaded < last.total && last.items.length ? loaded : undefined;
};

export type PagesFilter = Omit<LibraryPagesParams, "offset" | "limit">;

async function fetchPages(params: LibraryPagesParams, online: boolean) {
  if (online)
    return callBackground<LibraryList<WebPageSummary>>(COMPANION_METHODS.libraryPages, params);
  const snapshot = await readSnapshot();
  return queryCachedPages(readCachedPages(snapshot), params, snapshot);
}

/** 离线结果来自本机缓存，挂在 local 下随存储变化失效 */
const dataScope = (online: boolean) => (online ? libraryKeys.all : libraryKeys.local);

export function useLibraryPages(filter: PagesFilter, online: boolean) {
  return useInfiniteQuery({
    queryKey: [...dataScope(online), "pages", filter],
    queryFn: ({ pageParam }) =>
      fetchPages({ ...filter, offset: pageParam, limit: LIBRARY_PAGE_SIZE }, online),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });
}

/** 指定页面的汇总（面板跳过来、从别的视图点进来时，列表里未必已加载到） */
export function useLibraryPage(url: string | null, online: boolean): WebPageSummary | null {
  const page = useQuery({
    queryKey: [...dataScope(online), "page", url],
    queryFn: async () =>
      (await fetchPages({ sort: "recent", url: url ?? undefined, offset: 0, limit: 1 }, online))
        .items[0] ?? null,
    enabled: !!url,
  });
  return url ? (page.data ?? null) : null;
}

export function useLibrarySites(online: boolean) {
  return useQuery({
    queryKey: [...libraryKeys.all, "sites"],
    queryFn: () => callBackground<LibrarySite[]>(COMPANION_METHODS.librarySites, {}),
    enabled: online,
  });
}

export type FeedFilter = Omit<LibraryFeedParams, "offset" | "limit">;

export function useLibraryFeed(filter: FeedFilter, online: boolean) {
  return useInfiniteQuery({
    queryKey: [...dataScope(online), "feed", filter],
    queryFn: async ({ pageParam }) => {
      const params = { ...filter, offset: pageParam, limit: LIBRARY_PAGE_SIZE };
      if (online)
        return callBackground<LibraryList<LibraryFeedItem>>(COMPANION_METHODS.libraryFeed, params);
      return queryCachedFeed(await readSnapshot(), params);
    },
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });
}

/** 一页的全部标注：经后台的标注缓存读（离线时是本机缓存，有未同步的改动先补发） */
export function usePageAnnotations(url: string | null) {
  return useQuery({
    queryKey: [...libraryKeys.local, "annotations", url],
    queryFn: () => callBackground<WebAnnotation[]>("annotations.load", { url }),
    enabled: !!url,
  });
}

export function useLocalNotes() {
  return useQuery({
    queryKey: [...libraryKeys.local, "notes"],
    queryFn: async () => readLocalNotes(await readSnapshot()),
  });
}

/** 跨端已存笔记卡片汇总（来自 Tau 主库 saved_from 谱系；旧宿主不支持时返回 null 退回本机缓存） */
export function useLibraryNotes(online: boolean) {
  return useQuery({
    queryKey: [...libraryKeys.all, "notes"],
    queryFn: async () => {
      try {
        const res = await callBackground<LibraryNotesResult | null>(
          COMPANION_METHODS.libraryNotes,
          {}
        );
        return res && Array.isArray(res.items) ? res : null;
      } catch {
        return null;
      }
    },
    enabled: online,
  });
}

/** 单页已存笔记卡片回显（在线时作为页面详情右侧栏真相源） */
export function usePageNoteContext(url: string | null, online: boolean) {
  return useQuery({
    queryKey: [...libraryKeys.all, "note-context", url],
    queryFn: async () => {
      try {
        const res = await callBackground<NoteContextResult | null>(COMPANION_METHODS.noteContext, {
          url,
        });
        return res && Array.isArray(res.cards) ? res : null;
      } catch {
        return null;
      }
    },
    enabled: online && !!url,
  });
}

/** URL 追踪参数归一化一次性迁移横幅状态（有合并页且未关闭时提示一次） */
export function useUrlMigrationNotice() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: [...libraryKeys.local, "url-migration"],
    queryFn: async () => {
      const value = await chrome.storage.local.get(URL_MIGRATION_KEY);
      return (value[URL_MIGRATION_KEY] as UrlMigrationState | undefined) ?? null;
    },
  });
  const dismiss = async () => {
    const current = query.data;
    if (!current || current.dismissed) return;
    await chrome.storage.local.set({ [URL_MIGRATION_KEY]: { ...current, dismissed: true } });
    await client.invalidateQueries({ queryKey: [...libraryKeys.local, "url-migration"] });
  };
  return {
    mergedPages: query.data && !query.data.dismissed ? query.data.mergedPages : 0,
    dismiss,
  };
}

export function useRenamePage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (params: LibraryRenameParams) =>
      callBackground<WebPageSummary>(COMPANION_METHODS.libraryRename, params),
    onSuccess: () => client.invalidateQueries({ queryKey: libraryKeys.all }),
  });
}

export function useAnnotationToCard(online: boolean) {
  const client = useQueryClient();
  const pending = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const convert = async (params: AnnotationToCardParams) => {
    if (!online) return toast.error(libraryTranslator.t("toCard.offline"));
    if (pending.current.has(params.annotationId)) return;
    pending.current.add(params.annotationId);
    setBusy(new Set(pending.current));
    try {
      const { cardId, connectionId } = await callBackground<AnnotationToCardResult>(
        COMPANION_METHODS.annotationsToCard,
        params
      );
      toast.success(libraryTranslator.t("toCard.done"), {
        action: {
          label: libraryTranslator.t("openTau"),
          onClick: () => openCard(cardId, connectionId),
        },
      });
      void client.invalidateQueries({ queryKey: libraryKeys.all });
    } catch (error) {
      toast.error(
        isUnsupportedMethodError(error)
          ? libraryTranslator.t("toCard.unsupported")
          : libraryErrorText(error, "toCard.failed")
      );
    } finally {
      pending.current.delete(params.annotationId);
      setBusy(new Set(pending.current));
    }
  };
  return { convert, busy };
}

export function useReadingPrefs() {
  return useQuery({
    queryKey: [...libraryKeys.local, "reading-prefs"],
    queryFn: () => readReadingPrefs(),
  });
}

export function useUpdateReadingPrefs() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<ReadingPrefs>) => writeReadingPrefs(patch),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: [...libraryKeys.local, "reading-prefs"] }),
  });
}

export function useSitePrefs() {
  return useQuery({
    queryKey: [...libraryKeys.local, "site-prefs"],
    queryFn: async () => listSitePrefs(await readSnapshot()),
  });
}

export function useUpdateSitePref() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ host, patch }: { host: string; patch: Partial<SitePref> }) =>
      writeSitePref(host, patch),
    onSuccess: () => client.invalidateQueries({ queryKey: [...libraryKeys.local, "site-prefs"] }),
  });
}

export function useNotebooks(online: boolean) {
  return useQuery({
    queryKey: [...libraryKeys.all, "notebooks"],
    queryFn: () => callBackground<NotebookListResult>(COMPANION_METHODS.notebookList, {}),
    enabled: online,
  });
}

export function useBatchImportNotebook() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (params: NotebookBatchImportParams) =>
      callBackground<NotebookBatchImportResult>(COMPANION_METHODS.notebookBatchImport, params),
    onSuccess: result => {
      toast.success(
        libraryTranslator.t("batch.done", { count: result.importedCount, title: result.title })
      );
      void client.invalidateQueries({ queryKey: libraryKeys.all });
    },
    onError: error => {
      toast.error(
        isUnsupportedMethodError(error)
          ? libraryTranslator.t("batch.unsupported")
          : libraryErrorText(error, "batch.failed")
      );
    },
  });
}

const LOCAL_PREFIXES = [
  "ann:",
  "note:",
  "note-meta:",
  "notes-saved:",
  URL_MIGRATION_KEY,
  SITE_PREF_PREFIX,
  LEGACY_HIDDEN_PREFIX,
  READING_PREFS_KEY,
];

/** 面板里划线（标注缓存随之更新）、笔记页写草稿时重取；Tau 那边的汇总也随标注变化，一并失效 */
export function useStorageInvalidation(client: QueryClient) {
  useEffect(() => {
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      const keys = Object.keys(changes);
      if (keys.some(key => LOCAL_PREFIXES.some(prefix => key.startsWith(prefix))))
        void client.invalidateQueries({ queryKey: libraryKeys.all });
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, [client]);
}
