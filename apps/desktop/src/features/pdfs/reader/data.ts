/**
 * 阅读器数据：标注、书签、AI 索引状态。查询按库分 key；写入后直接改缓存（不整域重拉），
 * 标注数变化时顺带失效列表。同一条标注（按引擎 id）的写入串行执行，
 * 笔记更新与阅读器的标注事务共用这条持久化队列。
 */

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addPdfAnnotation,
  addPdfBookmark,
  ensurePdfIndex,
  getPdfAnnotations,
  getPdfBookmarks,
  getPdfIndexStatuses,
  rebuildPdfIndex,
  removePdfAnnotation,
  removePdfBookmark,
  updatePdfAnnotation,
} from "@/commands";
import {
  PDF_ZOOM_MODE,
  type AreaAnnotationData,
  type EHighlightColor,
  type Note,
  type Pdf,
  type PdfAnnotation,
  type PdfBookmark,
  type PdfIndexStatus,
  type StoredPdfAnnotation,
  type StoredPdfBookmark,
} from "@/types";
import { useDatabaseReady } from "../queries";
import { targetPage } from "./outline";
import {
  bindDatabaseCommands,
  databaseQueryKey,
  getDatabaseConnection,
  subscribeDatabaseConnections,
} from "@/services/command-context";

const annotationsKey = (database: string, pdfId: number) =>
  ["pdfs", "annotations", database, pdfId] as const;
const bookmarksKey = (database: string, pdfId: number) =>
  ["pdfs", "bookmarks", database, pdfId] as const;
const indexKey = (database: string, pdfId: number) =>
  ["pdfs", "index-one", database, pdfId] as const;

/** 主进程按 JSON 存取，日期回来是字符串；引擎要 Date */
function reviveDates(annotation: StoredPdfAnnotation): StoredPdfAnnotation {
  const toDate = (value: unknown) => {
    if (value instanceof Date) return value;
    if (typeof value === "string" || typeof value === "number") {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? undefined : date;
    }
    return undefined;
  };
  return {
    ...annotation,
    created: toDate(annotation.created) ?? annotation.created,
    modified: toDate(annotation.modified) ?? annotation.modified,
  };
}

const revive = (record: PdfAnnotation): PdfAnnotation => ({
  ...record,
  annotation: reviveDates(record.annotation),
});

/* ───────── 标注 ───────── */

/** 不进引擎的标注（区域、页边）也存一个占位对象：定位与排序用 */
function placeholderObject(
  prefix: string,
  pageIndex: number,
  rect: { x: number; y: number; width: number; height: number },
  explicitId?: string,
  nativeSourceKey?: string,
  nativeSourceNm?: string | null
): StoredPdfAnnotation {
  return {
    id: explicitId || `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    type: 0,
    ...(nativeSourceKey ? { nativeSourceKey, nativeSourceNm } : {}),
    pageIndex,
    rect: { origin: { x: rect.x, y: rect.y }, size: { width: rect.width, height: rect.height } },
    contents: "",
    created: new Date(),
    modified: new Date(),
  };
}

function useAnnotationQuery(pdfId: number | null) {
  const { database, ready } = useDatabaseReady();
  const connectionId = useSyncExternalStore(
    subscribeDatabaseConnections,
    () => getDatabaseConnection(database)?.connectionId
  );
  const key = useMemo(
    () => databaseQueryKey(annotationsKey(database, pdfId ?? 0), connectionId),
    [database, pdfId, connectionId]
  );
  const commands = useMemo(
    () =>
      bindDatabaseCommands(
        { getPdfAnnotations, addPdfAnnotation, updatePdfAnnotation, removePdfAnnotation },
        { databaseName: database, connectionId }
      ),
    [database, connectionId]
  );
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) =>
      (
        await bindDatabaseCommands(
          { getPdfAnnotations },
          { databaseName: database, connectionId, signal }
        ).getPdfAnnotations(pdfId ?? 0)
      ).map(revive),
    enabled: ready && pdfId !== null,
    staleTime: Infinity,
  });
  return { database, connectionId, key, commands, query };
}

/** 只读：白板 PDF 卡面的页边标记用，与阅读器共用同一连接代次的缓存 */
export function usePdfAnnotationList(pdfId: number | null) {
  return useAnnotationQuery(pdfId).query.data;
}

export function useReaderAnnotations(pdfId: number) {
  const client = useQueryClient();
  const { database, connectionId, key, commands, query } = useAnnotationQuery(pdfId);

  const queues = useRef(new Map<string, Promise<unknown>>());

  const read = useCallback(() => client.getQueryData<PdfAnnotation[]>(key) ?? [], [client, key]);
  const write = useCallback(
    (update: (records: PdfAnnotation[]) => PdfAnnotation[]) => {
      if (getDatabaseConnection(database)?.connectionId !== connectionId) return;
      client.setQueryData<PdfAnnotation[]>(key, prev => update(prev ?? []));
    },
    [client, key, database, connectionId]
  );
  const touchLibrary = useCallback(
    () => client.invalidateQueries({ queryKey: ["pdfs", "library"] }),
    [client]
  );
  const serial = useCallback(<T>(uid: string, task: () => Promise<T>): Promise<T> => {
    const previous = queues.current.get(uid) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    queues.current.set(uid, next);
    return next;
  }, []);

  const replace = useCallback(
    (record: PdfAnnotation) => write(list => list.map(r => (r.id === record.id ? record : r))),
    [write]
  );

  const actions = useMemo(
    () => ({
      getRecords: read,
      /** 引擎里的标注落库：没有就建，有且内容变了就更新 */
      upsertObject: (object: StoredPdfAnnotation, color?: EHighlightColor, initialNotes?: Note[]) =>
        serial(object.id, async () => {
          const existing = read().find(r => r.annotation.id === object.id);
          if (!existing) {
            const created = revive(
              await commands.addPdfAnnotation({
                pdfId,
                annotation: object,
                color,
                notes: initialNotes ?? [],
              })
            );
            write(list => [...list, created]);
            void touchLibrary();
            return created;
          }
          const nextColor = color ?? existing.color;
          if (
            JSON.stringify(object) === JSON.stringify(existing.annotation) &&
            nextColor === existing.color
          ) {
            return existing;
          }
          const updated = revive(
            await commands.updatePdfAnnotation({
              ...existing,
              annotation: object,
              color: nextColor,
            })
          );
          replace(updated);
          return updated;
        }),

      remove: (record: PdfAnnotation) =>
        serial(record.annotation.id, async () => {
          await commands.removePdfAnnotation(record.id);
          write(list => list.filter(r => r.id !== record.id));
          void touchLibrary();
        }),

      updateNotes: async (recordId: number, notes: Note[] | ((latest: Note[]) => Note[])) => {
        const target = read().find(r => r.id === recordId);
        if (!target) return null;
        return serial(target.annotation.id, async () => {
          const latest = read().find(r => r.id === recordId);
          if (!latest) return null;
          const nextNotes = typeof notes === "function" ? notes(latest.notes) : notes;
          const updated = revive(
            await commands.updatePdfAnnotation({ ...latest, notes: nextNotes })
          );
          replace(updated);
          return updated;
        });
      },

      createArea: async (
        areaData: AreaAnnotationData,
        color?: EHighlightColor,
        options?: {
          objectId?: string;
          nativeSourceKey?: string;
          nativeSourceNm?: string | null;
          notes?: Note[];
        }
      ) => {
        const annotation = placeholderObject(
          "area",
          areaData.pageIndex,
          areaData.rect,
          options?.objectId,
          options?.nativeSourceKey,
          options?.nativeSourceNm
        );
        return serial(annotation.id, async () => {
          const existing = read().find(record => record.annotation.id === annotation.id);
          if (existing) return existing;
          const created = revive(
            await commands.addPdfAnnotation({
              pdfId,
              annotation,
              color,
              notes: options?.notes ?? [],
              type: "area",
              areaData,
            })
          );
          write(list => [...list, created]);
          void touchLibrary();
          return created;
        });
      },

      /** 页边批注保存页面坐标点，旋转页面的纵向锚点也能往返。 */
      createMargin: async (
        pageIndex: number,
        point: { x: number; y: number },
        notes: Note[],
        options?: { objectId?: string; nativeSourceKey?: string; nativeSourceNm?: string | null }
      ) => {
        const annotation = placeholderObject(
          "margin",
          pageIndex,
          { ...point, width: 0, height: 0 },
          options?.objectId,
          options?.nativeSourceKey,
          options?.nativeSourceNm
        );
        return serial(annotation.id, async () => {
          const existing = read().find(record => record.annotation.id === annotation.id);
          if (existing) return existing;
          const created = revive(
            await commands.addPdfAnnotation({ pdfId, annotation, notes, type: "margin" })
          );
          write(list => [...list, created]);
          void touchLibrary();
          return created;
        });
      },

      setAreaColor: async (record: PdfAnnotation, color: EHighlightColor) => {
        const updated = revive(await commands.updatePdfAnnotation({ ...record, color }));
        replace(updated);
        return updated;
      },

      /** 撤销删除：按原样（含笔记、颜色与原 id）重新落一条记录 */
      restore: (record: PdfAnnotation) =>
        serial(record.annotation.id, async () => {
          const existing = read().find(item => item.annotation.id === record.annotation.id);
          if (existing) return existing;
          const created = revive(
            await commands.addPdfAnnotation({
              id: record.id,
              pdfId,
              annotation: record.annotation,
              color: record.color,
              notes: record.notes,
              type: record.type,
              areaData: record.areaData,
            })
          );
          write(list => [...list, created]);
          void touchLibrary();
          return created;
        }),
    }),
    [pdfId, commands, read, write, replace, serial, touchLibrary]
  );

  return { records: query.data ?? null, databaseName: database, connectionId, ...actions };
}

export type ReaderAnnotations = ReturnType<typeof useReaderAnnotations>;

/* ───────── 书签 ───────── */

export const bookmarkPage = (bookmark: PdfBookmark): number | null => targetPage(bookmark.bookmark);

export function useReaderBookmarks(pdfId: number) {
  const client = useQueryClient();
  const { database, ready } = useDatabaseReady();
  const key = bookmarksKey(database, pdfId);
  const query = useQuery({
    queryKey: key,
    queryFn: () => getPdfBookmarks(pdfId),
    enabled: ready,
    staleTime: Infinity,
  });
  const keyRef = useRef(key);
  keyRef.current = key;

  const actions = useMemo(
    () => ({
      add: async (pageNumber: number, title: string) => {
        const object: StoredPdfBookmark = {
          title,
          target: {
            type: "destination",
            destination: {
              pageIndex: pageNumber - 1,
              zoom: { mode: PDF_ZOOM_MODE.Unknown },
              view: [],
            },
          },
          children: [],
        };
        const created = await addPdfBookmark({ pdfId, bookmark: object });
        client.setQueryData<PdfBookmark[]>(keyRef.current, prev => [...(prev ?? []), created]);
      },
      remove: async (bookmark: PdfBookmark) => {
        await removePdfBookmark(bookmark.id);
        client.setQueryData<PdfBookmark[]>(keyRef.current, prev =>
          (prev ?? []).filter(b => b.id !== bookmark.id)
        );
      },
    }),
    [client, pdfId]
  );

  return { bookmarks: query.data ?? null, ...actions };
}

/* ───────── AI 索引 ───────── */

const failedStatus = (pdfId: number, error: unknown): PdfIndexStatus => ({
  pdfId,
  state: "failed",
  pageCount: 0,
  updatedAt: Date.now(),
  error: error instanceof Error ? error.message : String(error),
});

interface IndexRequestScope {
  identity: string;
  latestRequest: number;
}

interface IndexRequest {
  queryKey: ReturnType<typeof indexKey>;
  scopeKey: string;
  scope: IndexRequestScope;
  sequence: number;
  force: boolean;
  params: Omit<Parameters<typeof ensurePdfIndex>[0], "resolvedPath" | "force"> & {
    resolvedPath: string | null;
  };
}

/**
 * 这份 PDF 的索引状态。文件就位后自动准备一次索引（沿用旧阅读器：对话与「按意思找」都依赖它）；
 * 状态只经批量接口读——单查接口会为没建过索引的文件新建库。建索引期间轮询进度。
 */
export function usePdfIndex(pdf: Pdf, resolvedPath: string | null) {
  const client = useQueryClient();
  const { database, ready } = useDatabaseReady();
  const key = indexKey(database, pdf.id);
  const identity = `${database}:${pdf.id}:${pdf.updateTime}:${resolvedPath}`;
  const passwordRef = useRef<{ identity: string; value?: string }>({ identity });
  if (passwordRef.current.identity !== identity) passwordRef.current = { identity };
  const scopes = useRef(new Map<string, IndexRequestScope>());
  const scopeKey = JSON.stringify(key);
  const previousScope = scopes.current.get(scopeKey);
  const scope =
    previousScope?.identity === identity ? previousScope : { identity, latestRequest: 0 };
  if (scope !== previousScope) scopes.current.set(scopeKey, scope);

  const status = useQuery({
    queryKey: key,
    queryFn: async () =>
      (await getPdfIndexStatuses({ pdfIds: [pdf.id], mainDbName: database }))[0] ?? null,
    enabled: ready,
    staleTime: 30_000,
    refetchInterval: query =>
      query.state.data?.state === "building" || query.state.data?.state === "pending"
        ? 1500
        : false,
  });

  const isCurrentRequest = useCallback(
    (request: IndexRequest) =>
      scopes.current.get(request.scopeKey) === request.scope &&
      request.scope.latestRequest === request.sequence,
    []
  );
  const createRequest = useCallback(
    (force: boolean): IndexRequest => {
      const requestScope = scopes.current.get(scopeKey);
      if (!requestScope || requestScope.identity !== identity)
        throw new Error("PDF 阅读会话已变化");
      return {
        queryKey: indexKey(database, pdf.id),
        scopeKey,
        scope: requestScope,
        sequence: ++requestScope.latestRequest,
        force,
        params: {
          pdfId: pdf.id,
          resolvedPath,
          fileName: pdf.fileName,
          mainDbName: database,
          sourceVersion: pdf.updateTime,
          password:
            passwordRef.current.identity === identity ? passwordRef.current.value : undefined,
        },
      };
    },
    [database, pdf.id, pdf.fileName, pdf.updateTime, resolvedPath, scopeKey, identity]
  );
  const settle = useCallback(
    (next: PdfIndexStatus, request: IndexRequest) => {
      if (!isCurrentRequest(request)) return;
      client.setQueryData(request.queryKey, next);
      // 列表页的索引列跟着刷新
      void client.invalidateQueries({ queryKey: ["pdfs", "index", request.params.mainDbName] });
    },
    [client, isCurrentRequest]
  );

  const prepare = useMutation({
    gcTime: 0,
    mutationFn: async (request: IndexRequest) => {
      const { resolvedPath, ...fields } = request.params;
      if (!resolvedPath) throw new Error("PDF 文件尚未就位");
      const params = { ...fields, resolvedPath };
      // 发起后立即刷一次状态，建库过程由状态查询轮询进度
      const task = request.force ? rebuildPdfIndex(params) : ensurePdfIndex(params);
      window.setTimeout(() => {
        if (isCurrentRequest(request))
          void client.invalidateQueries({ queryKey: request.queryKey });
      }, 300);
      return task;
    },
    onSuccess: settle,
    onError: (error, request) => settle(failedStatus(request.params.pdfId, error), request),
    onSettled: (_next, _error, request) => {
      request.params.password = undefined;
    },
  });
  const { mutate, mutateAsync } = prepare;

  const autoPrepared = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !resolvedPath || autoPrepared.current === identity) return;
    autoPrepared.current = identity;
    mutate(createRequest(false));
  }, [ready, resolvedPath, identity, mutate, createRequest]);

  return {
    status: status.data ?? null,
    preparing: prepare.isPending,
    /** 确保索引就绪（已就绪直接返回），返回最终状态 */
    ensure: (password?: string) => {
      if (passwordRef.current.identity !== identity)
        return Promise.reject(new Error("PDF 阅读会话已变化"));
      if (password !== undefined) passwordRef.current.value = password;
      return mutateAsync(createRequest(false));
    },
    rebuild: () => {
      if (passwordRef.current.identity === identity) mutate(createRequest(true));
    },
  };
}
