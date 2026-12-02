import { app, BrowserWindow, type WebContents } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import {
  LIBRARY_STORAGE_ERROR_PREFIX,
  libraryStorageCommands,
} from "@/commands/contracts/library-storage";
import PathUtil from "../../utils/PathUtil";
import { LibraryRegistry } from "./registry";
import { LibraryExecutionContext } from "./context";
import { LibraryCreation } from "./creation";
import { LibraryCatalog } from "./catalog";
import { LibraryRemoteMap } from "./remote-map";
import { isMissingFile, LibraryStorageError } from "./error";
import { isAbsoluteDirectory } from "./files";

export const libraryRegistry = new LibraryRegistry({
  profileDirectory: () => app.getPath("userData"),
  appDirectory: () => PathUtil.getAppDir(),
});
export const libraryExecution = new LibraryExecutionContext(libraryRegistry);
export const libraryRemoteMap = new LibraryRemoteMap();

let catalog: Promise<LibraryCatalog> | undefined;
export function getLibraryCatalog(): Promise<LibraryCatalog> {
  return (catalog ??= import("./database-files")
    .then(({ libraryDatabaseFiles, probeLegacyLibrary }) => {
      const creation = new LibraryCreation({
        registry: libraryRegistry,
        transactionsDirectory: () => path.join(app.getPath("userData"), "library-transactions"),
        database: libraryDatabaseFiles,
      });
      return new LibraryCatalog({
        registry: libraryRegistry,
        creation,
        database: libraryDatabaseFiles,
        appDirectory: () => PathUtil.getAppDir(),
        probeLegacy: probeLegacyLibrary,
        async legacyModelDirectories() {
          let raw: string;
          try {
            raw = await fs.readFile(
              path.join(app.getPath("userData"), "model-storage.json"),
              "utf8"
            );
          } catch (error) {
            if (isMissingFile(error)) return {};
            throw error;
          }
          const value: unknown = JSON.parse(raw);
          if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1)
            throw new LibraryStorageError(
              "invalid-registry",
              "原模型目录配置无法确认，已保留原文件"
            );
          const directories: Partial<Record<"embedding" | "transcription", string>> = {};
          for (const kind of ["embedding", "transcription"] as const) {
            const directory: unknown = Reflect.get(value, kind);
            if (directory === undefined) continue;
            if (!isAbsoluteDirectory(directory))
              throw new LibraryStorageError("invalid-registry", "原模型目录配置无效");
            directories[kind] = directory;
          }
          return directories;
        },
        async configuredLegacyNames() {
          let raw: string;
          try {
            raw = await fs.readFile(path.join(PathUtil.getAppDir(), "setting.json"), "utf8");
          } catch (error) {
            if (isMissingFile(error)) return [];
            throw error;
          }
          const value = JSON.parse(raw) as {
            database?: { databases?: unknown };
          };
          if (value.database?.databases === undefined) return [];
          if (
            !Array.isArray(value.database.databases) ||
            value.database.databases.some(item => !item || typeof item.name !== "string")
          )
            throw new LibraryStorageError("invalid-registry", "原数据库清单无法确认，已保留原配置");
          return value.database.databases.map(item => item.name);
        },
      });
    })
    .catch(error => {
      catalog = undefined;
      throw error;
    }));
}

/** IPC 只保留错误文案；把错误码编进文案，界面据此选择处理方式。 */
const coded =
  <A extends unknown[], R>(handler: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    try {
      return await handler(...args);
    } catch (error) {
      if (error instanceof LibraryStorageError)
        throw new Error(`${LIBRARY_STORAGE_ERROR_PREFIX}:${error.code}:${error.message}`);
      throw error;
    }
  };

export function registerLibraryStorageCommands(): void {
  const assertWindow = (event: { sender: unknown; senderFrame?: unknown }) => {
    const sender = event.sender as WebContents;
    const window = BrowserWindow.fromWebContents(sender);
    if (!window || event.senderFrame !== sender.mainFrame)
      throw new Error("请在应用窗口中管理数据库");
  };
  libraryStorageCommands.read.register(
    coded(async event => {
      assertWindow(event);
      return (await getLibraryCatalog()).read();
    })
  );
  libraryStorageCommands.moves.register(
    coded(async event => {
      assertWindow(event);
      return (await import("./migration-host")).libraryMigrations.snapshot();
    })
  );
  libraryStorageCommands.move.register(
    coded(async (event, request) => {
      assertWindow(event);
      return (await import("./migration-host")).libraryMigrations.schedule(request);
    })
  );
  libraryStorageCommands.create.register(
    coded(async (event, request) => {
      assertWindow(event);
      return (await getLibraryCatalog()).create(request);
    })
  );
  libraryStorageCommands.open.register(
    coded(async (event, directory) => {
      assertWindow(event);
      return (await getLibraryCatalog()).open(directory);
    })
  );
  libraryStorageCommands.relocate.register(
    coded(async (event, name, locationId, directory) => {
      assertWindow(event);
      const { default: databases } = await import("../../modules/database");
      if (databases.getDatabase(name)?.open)
        throw new Error("数据库仍有打开的连接，请重启应用后重新定位");
      return (await getLibraryCatalog()).relocate(name, locationId, directory);
    })
  );
  libraryStorageCommands.detach.register(
    coded(async (event, name, locationId) => {
      assertWindow(event);
      const { default: databases } = await import("../../modules/database");
      if ([...databases.windowToDatabase.values()].some(value => value === name))
        throw new Error("数据库仍在窗口中使用，请先切换到其他数据库");
      await databases.closeForSync(name);
      await libraryRegistry.detach(name, locationId);
    })
  );
  libraryStorageCommands.context.register(async (event, scope) => {
    assertWindow(event);
    const { fileContextForEvent } = await import("./request");
    return fileContextForEvent(event, scope);
  });
  libraryStorageCommands.remoteCached.register(async (event, url, scope) => {
    assertWindow(event);
    const { fileContextForEvent } = await import("./request");
    const context = fileContextForEvent(event, scope);
    return libraryRemoteMap.cached(context, url);
  });
  libraryStorageCommands.rememberRemote.register(async (event, url, filename, scope) => {
    assertWindow(event);
    const { fileContextForEvent } = await import("./request");
    const context = fileContextForEvent(event, scope);
    await libraryRemoteMap.remember(context.directory, url, filename, () => {
      libraryRegistry.location(context.databaseName, context.locationId);
    });
  });
}
