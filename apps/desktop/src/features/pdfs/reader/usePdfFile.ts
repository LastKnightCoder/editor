/**
 * 读出 PDF 文件字节给引擎：本地直接读，远程先缓存到本地；原件不可用时可使用同一 PDF 的资料副本。
 * 查询按库连接、PDF 版本与备用路径隔离；离开后不留大体积字节缓存。
 */

import { useQuery } from "@tanstack/react-query";
import { readBinaryFile } from "@/commands";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { bindDatabaseCommands, databaseQueryKey } from "@/services/command-context";
import { captureLibraryFiles } from "@/services/library-files";
import type { Pdf } from "@/types";
import { resolvePdfPath, useDatabaseReady } from "../queries";

export interface PdfFileSource {
  bytes: Uint8Array | null;
  resolvedPath: string | null;
  error: Error | null;
}

const FILE_COMMANDS = { captureLibraryFiles, readBinaryFile };

export function usePdfFile(pdf: Pdf, fallbackPath?: string): PdfFileSource {
  const { database } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(FILE_COMMANDS, database);
  const query = useQuery({
    queryKey: databaseQueryKey(
      ["pdfs", "file", database, pdf.id, pdf.updateTime, fallbackPath ?? null],
      connectionId
    ),
    queryFn: async ({ signal }) => {
      const { context } = await commands.captureLibraryFiles();
      const files = bindDatabaseCommands({ readBinaryFile }, { ...context, signal });
      const read = async (source: Pdf) => {
        const resolvedPath = await resolvePdfPath(source, context);
        const raw = await files.readBinaryFile(resolvedPath);
        return { bytes: raw.slice(), resolvedPath };
      };
      try {
        return await read(pdf);
      } catch (error) {
        signal.throwIfAborted();
        if (!fallbackPath || fallbackPath === (pdf.isLocal ? pdf.filePath : pdf.remoteUrl))
          throw error;
        console.warn("[pdfs] 原件位置不可用，尝试资料中的副本", error);
        const remote = /^https?:\/\//i.test(fallbackPath);
        return read({
          ...pdf,
          isLocal: !remote,
          filePath: remote ? "" : fallbackPath,
          remoteUrl: remote ? fallbackPath : "",
        });
      }
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    structuralSharing: false,
  });
  return {
    bytes: query.data?.bytes ?? null,
    resolvedPath: query.data?.resolvedPath ?? null,
    error: query.error ? (query.error as Error) : null,
  };
}
