import type { NativeImportRequest } from "../../../shared/content-import-native";
import { ipcMain, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { ImportWorkspace, type AssetLocation } from "../services/import-workspace";
import { runLibraryRequest } from "../services/library-storage/request";
import { libraryExecution } from "../services/library-storage/host";
import {
  parseOnlineImportRequest,
  type OnlineImportRequest,
} from "../../../shared/content-import-online";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function registerImportWorkspaces() {
  const sessions = new Map<
    string,
    {
      owner: WebContents;
      work: ImportWorkspace;
      close: () => Promise<void>;
      name: string;
      locationId: string;
    }
  >();
  const session = (sender: WebContents, id: string) => {
    const found = sessions.get(id);
    if (!found || found.owner !== sender) throw new Error("导入已关闭");
    return found;
  };
  const create = (
    sender: WebContents,
    path: string | string[],
    online?: OnlineImportRequest,
    cleanup?: () => Promise<void>
  ) => {
    const id = randomUUID();
    const location = libraryExecution.paths().location;
    const work = new ImportWorkspace(path, online, location.root);
    const close = async () => {
      sender.removeListener("did-navigate", close);
      sender.removeListener("destroyed", close);
      sender.removeListener("render-process-gone", close);
      sessions.delete(id);
      await work.close();
      await cleanup?.();
    };
    sessions.set(id, {
      owner: sender,
      work,
      close,
      name: location.name,
      locationId: location.locationId,
    });
    sender.once("did-navigate", close);
    sender.once("destroyed", close);
    sender.once("render-process-gone", close);
    return id;
  };
  ipcMain.handle("import:open", (event, path: string | string[]) =>
    runLibraryRequest(event, () => create(event.sender, path))
  );
  ipcMain.handle("import:online-open", (event, value: OnlineImportRequest) =>
    runLibraryRequest(event, async () => {
      const { sender } = event;
      const request = parseOnlineImportRequest(value);
      let navigated = false;
      const navigation = () => {
        navigated = true;
      };
      sender.once("did-start-navigation", navigation);
      const root = await mkdtemp(join(tmpdir(), "tau-online-import-"));
      try {
        // A non-secret marker lets the ordinary format registry select the built-in codec.
        await writeFile(
          join(root, `${request.provider}.tauapi`),
          JSON.stringify({ provider: request.provider, source: request.source })
        );
        if (navigated || sender.isDestroyed()) throw new Error("导入窗口已关闭或导航");
        return create(sender, root, request, () => rm(root, { recursive: true, force: true }));
      } catch (error) {
        await rm(root, { recursive: true, force: true });
        throw error;
      } finally {
        sender.removeListener("did-start-navigation", navigation);
      }
    })
  );
  ipcMain.handle("import:index", ({ sender }, id) => session(sender, id).work.index());
  ipcMain.handle("import:paths", ({ sender }, id, after) => session(sender, id).work.paths(after));
  ipcMain.handle("import:save", ({ sender }, id, path, body) =>
    session(sender, id).work.save(path, body)
  );
  ipcMain.handle("import:load", ({ sender }, id, path) => session(sender, id).work.load(path));
  ipcMain.handle("import:directory", ({ sender }, id, path: string) =>
    session(sender, id).work.directoryOf(path)
  );
  ipcMain.handle("import:relative-resource", ({ sender }, id, document: string, url: string) =>
    session(sender, id).work.relativeResource(document, url)
  );
  ipcMain.handle("import:text", async ({ sender }, id, path) =>
    new TextDecoder().decode(
      await session(sender, id).work.bytes({ kind: "source", path }, 16 * 1024 * 1024)
    )
  );
  ipcMain.handle("import:bytes", ({ sender }, id, location: AssetLocation, version?: string) =>
    session(sender, id).work.bytes(location, 32 * 1024 * 1024, version)
  );
  ipcMain.handle("import:reader-open", ({ sender }, id, path: string, version?: string) =>
    session(sender, id).work.openReader({ kind: "source", path }, version)
  );
  ipcMain.handle("import:disk-version", ({ sender }, id, path: string) =>
    session(sender, id).work.diskVersion(path)
  );
  ipcMain.handle("import:reader-next", ({ sender }, id, reader: string) =>
    session(sender, id).work.readChunk(reader)
  );
  ipcMain.handle("import:reader-close", ({ sender }, id, reader: string) =>
    session(sender, id).work.closeReader(reader)
  );
  ipcMain.handle("import:archive-open", ({ sender }, id, path: string, version?: string) =>
    session(sender, id).work.expandArchive(path, version)
  );
  ipcMain.handle("import:archive-paths", ({ sender }, id, scope: string, after: number) =>
    session(sender, id).work.archivePaths(scope, after)
  );
  ipcMain.handle(
    "import:database-open",
    ({ sender }, id, path: string, table: string, columns: string[], version?: string) =>
      session(sender, id).work.openDatabase(path, table, columns, version)
  );
  ipcMain.handle("import:database-next", ({ sender }, id, reader: string) =>
    session(sender, id).work.databasePage(reader)
  );
  ipcMain.handle("import:database-close", ({ sender }, id, reader: string) =>
    session(sender, id).work.closeDatabase(reader)
  );
  ipcMain.handle("import:native-open", ({ sender }, id, request: NativeImportRequest) =>
    session(sender, id).work.openNative(request.importer, request.files, request.databases)
  );
  ipcMain.handle("import:native-next", ({ sender }, id, reader: string) =>
    session(sender, id).work.nativeNext(reader)
  );
  ipcMain.handle("import:native-close", ({ sender }, id, reader: string) =>
    session(sender, id).work.closeNative(reader)
  );
  ipcMain.handle("import:stage-open", ({ sender }, id, name: string) =>
    session(sender, id).work.beginStage(name)
  );
  ipcMain.handle("import:stage-write", ({ sender }, id, writer: string, bytes: Uint8Array) =>
    session(sender, id).work.writeStage(writer, bytes)
  );
  ipcMain.handle("import:stage-finish", ({ sender }, id, writer: string) =>
    session(sender, id).work.finishStage(writer)
  );
  ipcMain.handle("import:stage-discard", ({ sender }, id, writer: string) =>
    session(sender, id).work.discardStage(writer)
  );
  ipcMain.handle(
    "import:copy",
    ({ sender }, id, location: AssetLocation, name, compress, version?: string) => {
      const entry = session(sender, id);
      return libraryExecution.run(entry.name, entry.locationId, () =>
        entry.work.copyAsset(location, name, compress, version)
      );
    }
  );
  ipcMain.handle("import:close", ({ sender }, id) => session(sender, id).close());
}
