import { invoke } from "@/electron";
import { ensureModule } from "@/commands/module-init";
import {
  onlineImportUrl,
  parseOnlineImportRequest,
  type OnlineImportRequest,
} from "../../../shared/content-import-online";
import {
  readImportText,
  type ImportFile,
  type ImportSource,
  type ImportResource,
  type ImportDatabaseRow,
} from "@tau/content-import";

export interface SnapshotStore {
  save(path: string, body: string): Promise<void>;
  load(path: string): Promise<string>;
}

export interface TransferSource {
  session: string;
  close(): Promise<void>;
  kind: "files" | "folder" | "zip";
  name: string;
  rootPath: string;
  files: string[];
  entries?: ImportFile[];
  paths?: readonly string[];
  markers: string[];
  has: (path: string) => boolean;
  readText: (path: string) => Promise<string>;
  snapshots: SnapshotStore;
}

/** 规范化包内相对路径：统一 /，消解 . 与 ..；越出根目录返回 null */
export const normalizeRelativePath = (path: string): string | null => {
  const out: string[] = [];
  for (const segment of path.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(segment);
    }
  }
  return out.join("/");
};

export const isZipPath = (path: string) => /\.(zip|textpack)$/i.test(path);

export async function openTransferSource(
  input: string | readonly string[] | OnlineImportRequest,
  signal?: AbortSignal
): Promise<TransferSource> {
  await ensureModule("file");
  signal?.throwIfAborted();
  const online =
    typeof input === "object" && !Array.isArray(input)
      ? parseOnlineImportRequest(input as OnlineImportRequest)
      : undefined;
  const rootPath = online
    ? onlineImportUrl(online)
    : typeof input === "string"
      ? input
      : (input as readonly string[])[0];
  const session = online
    ? await invoke<string>("import:online-open", online)
    : await invoke<string>("import:open", input);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await invoke("import:close", session);
  };
  const abort = () => {
    void close().catch(console.error);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    const { name, markers, kind } = await invoke<{
      name: string;
      markers: string[];
      kind: TransferSource["kind"];
    }>("import:index", session);
    const files: string[] = [];
    const entries: ImportFile[] = [];
    let after = 0;
    while (true) {
      const page = await invoke<{ after: number; files: string[]; entries: ImportFile[] }>(
        "import:paths",
        session,
        after
      );
      if (!page.files.length) break;
      files.push(...page.files);
      entries.push(...page.entries);
      after = page.after;
    }
    const paths = new Set(files);
    return {
      session,
      kind,
      name,
      markers,
      rootPath,
      files,
      entries,
      paths: online ? [] : typeof input === "string" ? [input] : (input as readonly string[]),
      has: path => paths.has(path),
      readText: path => invoke<string>("import:text", session, path),
      snapshots: {
        save: (path, body) => invoke<void>("import:save", session, path, body),
        load: path => invoke<string>("import:load", session, path),
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

const builtinSources = new WeakMap<ImportSource, TransferSource>();
export function builtinSourceScope(source: ImportSource): TransferSource {
  const scope = builtinSources.get(source);
  if (!scope) throw new Error("本地解析需要有效的来源会话");
  return scope;
}

/** Exposes source-scoped streaming IO, without the host's absolute disk paths. */
export function asImportSource(source: TransferSource): ImportSource {
  const versions = new Map(
    (source.entries ?? source.files.map(path => ({ path, version: "" }))).map(entry => [
      entry.path,
      entry.version,
    ])
  );
  source.has = path => versions.has(path);
  async function* read(path: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const reader = await invoke<string>(
      "import:reader-open",
      source.session,
      path,
      versions.get(path)
    );
    try {
      while (true) {
        signal.throwIfAborted();
        const chunk = await invoke<Uint8Array | null>("import:reader-next", source.session, reader);
        signal.throwIfAborted();
        if (chunk === null) break;
        yield chunk;
      }
    } finally {
      await invoke("import:reader-close", source.session, reader).catch(() => {});
    }
  }
  const reader: ImportSource = {
    name: source.name,
    kind: source.kind,
    markers: source.markers,
    async *files(signal) {
      for (const entry of source.entries ??
        source.files.map(path => ({ path, size: 0, version: "" }))) {
        signal.throwIfAborted();
        yield entry;
      }
    },
    read,
    readText: (path, signal, maxBytes) => readImportText(read(path, signal), signal, maxBytes),
    async *archiveEntries(path, signal) {
      signal.throwIfAborted();
      const scope = await invoke<string>(
        "import:archive-open",
        source.session,
        path,
        versions.get(path)
      );
      let after = 0;
      for (;;) {
        signal.throwIfAborted();
        const page = await invoke<{ after: number; entries: ImportFile[] }>(
          "import:archive-paths",
          source.session,
          scope,
          after
        );
        signal.throwIfAborted();
        if (!page.entries.length) break;
        for (const entry of page.entries) {
          if (!versions.has(entry.path)) {
            source.files.push(entry.path);
            (source.entries ??= []).push(entry);
          }
          versions.set(entry.path, entry.version);
          yield entry;
        }
        after = page.after;
      }
    },
    async *databaseRows(path, table, columns, signal) {
      signal.throwIfAborted();
      const reader = await invoke<string>(
        "import:database-open",
        source.session,
        path,
        table,
        columns,
        versions.get(path)
      );
      try {
        for (;;) {
          signal.throwIfAborted();
          const page = await invoke<ImportDatabaseRow[] | null>(
            "import:database-next",
            source.session,
            reader
          );
          signal.throwIfAborted();
          if (!page) break;
          for (const row of page) {
            signal.throwIfAborted();
            yield row;
          }
        }
      } finally {
        await invoke("import:database-close", source.session, reader).catch(() => {});
      }
    },
    async stage(fileName, chunks, signal) {
      signal.throwIfAborted();
      const writer = await invoke<string>("import:stage-open", source.session, fileName);
      try {
        for await (const chunk of chunks) {
          for (let offset = 0; offset < chunk.length; offset += 64 * 1024) {
            signal.throwIfAborted();
            await invoke(
              "import:stage-write",
              source.session,
              writer,
              chunk.subarray(offset, offset + 64 * 1024)
            );
          }
        }
        signal.throwIfAborted();
        const resource = await invoke<ImportResource>(
          "import:stage-finish",
          source.session,
          writer
        );
        versions.set(resource.path, resource.version);
        source.files.push(resource.path);
        source.entries?.push({ path: resource.path, size: 0, version: resource.version });
        return resource;
      } catch (error) {
        await invoke("import:stage-discard", source.session, writer).catch(() => {});
        throw error;
      }
    },
  };
  builtinSources.set(reader, source);
  return reader;
}
