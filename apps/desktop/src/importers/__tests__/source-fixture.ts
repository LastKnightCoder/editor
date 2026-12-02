import type { ImportSource, ImportPlanSource, ImportFile } from "@tau/content-import";
import { readImportText } from "@tau/content-import";
import { ImportWorkspace } from "../../../src-electron/main/services/import-workspace";

export async function openFixture(path: string) {
  const workspace = new ImportWorkspace(path);
  const index = await workspace.index();
  const entries: ImportFile[] = [];
  let after = 0;
  for (;;) {
    const page = workspace.paths(after);
    if (!page.files.length) break;
    entries.push(...page.entries);
    after = page.after;
  }
  const host: ImportPlanSource = {
    session: "fixture",
    rootPath: path,
    name: index.name,
    kind: index.kind,
    markers: index.markers,
    entries,
    files: entries.map(entry => entry.path),
    has: path => entries.some(entry => entry.path === path),
    readText: async path =>
      new TextDecoder().decode(await workspace.bytes({ kind: "source", path }, 16 * 1024 * 1024)),
    snapshots: {
      save: async (key, body) => workspace.save(key, body),
      load: async key => workspace.load(key),
    },
    close: async () => workspace.close(),
  };
  async function* read(path: string, signal: AbortSignal) {
    const entry = entries.find(entry => entry.path === path);
    const reader = await workspace.openReader({ kind: "source", path }, entry?.version);
    try {
      for (;;) {
        signal.throwIfAborted();
        const bytes = await workspace.readChunk(reader);
        if (!bytes) break;
        yield bytes;
      }
    } finally {
      await workspace.closeReader(reader);
    }
  }
  const source: ImportSource = {
    kind: index.kind,
    name: index.name,
    markers: index.markers,
    async *files(signal) {
      for (const entry of entries) {
        signal.throwIfAborted();
        yield entry;
      }
    },
    read,
    readText: (path, signal, budget) => readImportText(read(path, signal), signal, budget),
    async *archiveEntries(path, signal) {
      signal.throwIfAborted();
      const scope = await workspace.expandArchive(
        path,
        entries.find(entry => entry.path === path)?.version
      );
      let after = 0;
      for (;;) {
        signal.throwIfAborted();
        const page = workspace.archivePaths(scope, after);
        if (!page.entries.length) break;
        for (const entry of page.entries) {
          if (!entries.some(known => known.path === entry.path)) {
            entries.push(entry);
            host.files.push(entry.path);
          }
          yield entry;
        }
        after = page.after;
      }
    },
    async *databaseRows(path, table, columns, signal) {
      signal.throwIfAborted();
      const reader = await workspace.openDatabase(
        path,
        table,
        columns,
        entries.find(entry => entry.path === path)?.version
      );
      try {
        for (;;) {
          signal.throwIfAborted();
          const page = await workspace.databasePage(reader);
          if (!page) break;
          for (const row of page) {
            signal.throwIfAborted();
            yield row;
          }
        }
      } finally {
        workspace.closeDatabase(reader);
      }
    },
    async stage(fileName, chunks, signal) {
      const writer = await workspace.beginStage(fileName);
      try {
        for await (const chunk of chunks) {
          for (let offset = 0; offset < chunk.length; offset += 64 * 1024) {
            signal.throwIfAborted();
            await workspace.writeStage(writer, chunk.subarray(offset, offset + 64 * 1024));
          }
        }
        const resource = await workspace.finishStage(writer);
        entries.push({ path: resource.path, size: 0, version: resource.version });
        host.files.push(resource.path);
        return resource;
      } catch (error) {
        await workspace.discardStage(writer);
        throw error;
      }
    },
  };
  return { workspace, host, source };
}
