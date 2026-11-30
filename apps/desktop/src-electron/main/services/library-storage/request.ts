import { BrowserWindow, type ipcMain, type WebContents } from "electron";
import databaseModule from "../../modules/database";
import { libraryExecution, libraryRegistry } from "./host";
import type { LibraryFileContext, LibraryFileScope } from "@/commands/contracts/library-storage";
import PathUtil from "../../utils/PathUtil";

export function runLibraryRequest<T>(
  event: { sender: unknown },
  operation: () => T,
  scope?: unknown,
  allowUnbound = false
): T {
  const location = locationForRequest(event, scope, allowUnbound);
  return location
    ? libraryExecution.run(location.name, location.locationId, operation)
    : operation();
}

function locationForRequest(event: { sender: unknown }, scope?: unknown, allowUnbound = false) {
  const window = BrowserWindow.fromWebContents(event.sender as WebContents);
  const metadata =
    scope && typeof scope === "object"
      ? (scope as {
          toolDatabaseName?: unknown;
          toolDatabaseConnection?: unknown;
          toolLibraryLocation?: unknown;
        })
      : undefined;
  const explicit =
    typeof metadata?.toolDatabaseName === "string" ? metadata.toolDatabaseName : undefined;
  const name = explicit ?? (window && databaseModule.windowToDatabase.get(window.id));
  if (!name) {
    if (allowUnbound) return undefined;
    throw new Error("资料库窗口尚未连接，请先创建或打开数据库");
  }
  if (
    explicit &&
    databaseModule.commandConnection(explicit).connectionId !== metadata?.toolDatabaseConnection
  )
    throw new Error("DATABASE_CONNECTION_CHANGED: 原资料库连接已失效");
  return libraryRegistry.location(
    name,
    typeof metadata?.toolLibraryLocation === "string" ? metadata.toolLibraryLocation : undefined
  );
}

export function libraryNameForRequest(event: { sender: unknown }, scope?: unknown): string {
  const location = locationForRequest(event, scope);
  if (!location) throw new Error("资料库窗口尚未连接");
  return location.name;
}

export function databaseForLibraryRequest() {
  const { location } = libraryExecution.paths();
  const db = databaseModule.getDatabase(location.name);
  if (!db?.open) throw new Error("原资料库连接已经关闭，请重新打开正文");
  return { db, name: location.name };
}

export function libraryRequestHandler(
  handler: Parameters<typeof ipcMain.handle>[1],
  allowUnbound = false
): Parameters<typeof ipcMain.handle>[1] {
  return (event, ...args) => {
    const last = args.at(-1);
    const scope =
      last && typeof last === "object" && "toolDatabaseName" in last ? args.pop() : undefined;
    return runLibraryRequest(event, () => handler(event, ...args), scope, allowUnbound);
  };
}

export function fileContextForEvent(
  event: { sender: unknown },
  scope?: LibraryFileScope
): LibraryFileContext {
  return runLibraryRequest(
    event,
    () => {
      const paths = libraryExecution.paths();
      return {
        databaseName: paths.location.name,
        connectionId: databaseModule.commandConnection(paths.location.name).connectionId,
        directory: paths.location.root,
        locationId: paths.location.locationId,
        historicalDirectories: paths.location.historicalRoots,
        home: PathUtil.getHomeDir(),
      };
    },
    scope?.databaseName
      ? {
          toolDatabaseName: scope.databaseName,
          toolDatabaseConnection: scope.connectionId,
          toolLibraryLocation: scope.locationId,
        }
      : undefined
  );
}
