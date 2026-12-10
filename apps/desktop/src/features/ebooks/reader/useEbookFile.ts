/**
 * 读取电子书字节给 foliate-js：本地直接读，远程先缓存到本地。
 * 查询按库连接与 updateTime 隔离；离开后不常驻大体积字节缓存。
 */

import { useQuery } from "@tanstack/react-query";
import { readBinaryFile } from "@/commands";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { bindDatabaseCommands, databaseQueryKey } from "@/services/command-context";
import { captureLibraryFiles } from "@/services/library-files";
import type { Ebook } from "@/types";
import { useDatabaseReady } from "@/features/pdfs/queries";
import { resolveEbookPath } from "../queries";

export interface EbookFileSource {
  bytes: Uint8Array | null;
  resolvedPath: string | null;
  loading: boolean;
  error: Error | null;
}

const FILE_COMMANDS = { captureLibraryFiles, readBinaryFile };

export function useEbookFile(book: Ebook): EbookFileSource {
  const { database } = useDatabaseReady();
  const { commands, connectionId } = useDatabaseCommands(FILE_COMMANDS, database);
  const query = useQuery({
    queryKey: databaseQueryKey(
      ["ebooks", "file", database, book.id, book.updateTime],
      connectionId
    ),
    queryFn: async ({ signal }) => {
      const { context } = await commands.captureLibraryFiles();
      const files = bindDatabaseCommands({ readBinaryFile }, { ...context, signal });
      const resolvedPath = await resolveEbookPath(book, context);
      const raw = await files.readBinaryFile(resolvedPath);
      return { bytes: raw.slice(), resolvedPath };
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    structuralSharing: false,
  });

  return {
    bytes: query.data?.bytes ?? null,
    resolvedPath: query.data?.resolvedPath ?? null,
    loading: query.isPending,
    error: query.error ? (query.error as Error) : null,
  };
}
