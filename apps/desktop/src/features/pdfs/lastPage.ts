/**
 * PDF「上次读到的页」的全局记忆：pdfs.last_page 一份，PDF 阅读页、白板阅读纸、白板卡面翻页共用。
 * 白板上同一份 PDF 的卡面都订阅同一个查询键，任何一处写入后一起换页。
 */

import { useQuery, type QueryClient } from "@tanstack/react-query";
import { getPdfById } from "@/commands";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { databaseQueryKey, getDatabaseConnection } from "@/services/command-context";
import type { Pdf } from "@/types";
import { detailKey, useDatabaseReady } from "./queries";

const LAST_PAGE_COMMANDS = { getPdfById };

export const lastPageKey = (database: string, id: number, connectionId: string | undefined) =>
  databaseQueryKey(["pdfs", "last-page", database, id] as const, connectionId);

/** 写入页码后同步各处缓存：卡面、PDF 详情、列表（阅读进度） */
export function syncLastPage(
  client: QueryClient,
  database: string,
  id: number,
  page: number,
  connectionId: string | undefined
) {
  if (getDatabaseConnection(database)?.connectionId !== connectionId) return;
  client.setQueryData<number>(lastPageKey(database, id, connectionId), page);
  client.setQueryData<Pdf | null>(detailKey(database, id), prev =>
    prev ? { ...prev, lastPage: page } : prev
  );
  void client.invalidateQueries({ queryKey: ["pdfs", "library", database] });
}

/** 卡面与阅读纸共同使用的起始页（从 1 开始）。 */
export function usePdfLastPage(pdf: Pick<Pdf, "id" | "pageCount"> | null) {
  const { database, ready } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(LAST_PAGE_COMMANDS, database);
  const id = pdf?.id ?? 0;
  const query = useQuery({
    queryKey: lastPageKey(database, id, connectionId),
    queryFn: async () => (await commands.getPdfById(id))?.lastPage ?? 1,
    enabled: ready && id > 0,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  const pageCount = pdf?.pageCount ?? null;
  const clamp = (page: number) => Math.max(1, pageCount ? Math.min(pageCount, page) : page);
  return {
    page: clamp(query.data ?? 1),
    pageCount,
    // 页码读取失败仍允许打开原件，但不能用上一连接的 PDF 行兜底。
    ready: query.isSuccess || query.isError,
    database,
    connectionId,
  };
}
