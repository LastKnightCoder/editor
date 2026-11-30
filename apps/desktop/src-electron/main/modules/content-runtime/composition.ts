import { basename, dirname, resolve } from "node:path";
import { existsSync } from "node:fs";
import { ipcMain } from "electron";
import { localContentCommands } from "@/commands/contracts/collaboration";
import { CollaborationAssetService } from "../collaboration/asset-service";
import { CollaborationLocalStore } from "../collaboration/local-store";
import { ContentSessionRuntime } from ".";
import { ContentAgent } from "./agent";
import agentSchema from "@tau/db-schema/schema/content-agent.sql?raw";
import { createDesktopContentServices } from "./desktop-services";
import { libraryExecution, libraryRegistry } from "../../services/library-storage/host";
import { LibraryIpcRouter } from "../../services/library-storage/ipc-router";
import {
  databaseForLibraryRequest,
  libraryNameForRequest,
} from "../../services/library-storage/request";
import { resourceContextForLocation } from "../../services/library-storage/resource-context";

export function createLocalContentRuntime(
  store: CollaborationLocalStore,
  assets: CollaborationAssetService,
  ownsDatabase?: (db: import("better-sqlite3").Database) => boolean,
  sessionDatabaseName?: (db: import("better-sqlite3").Database) => string,
  databaseForEvent?: () => import("./index").ContentDatabase
): ContentSessionRuntime {
  return new ContentSessionRuntime(
    {
      ...createDesktopContentServices(store, assets, sessionDatabaseName),
      ownsDatabase,
      databaseForEvent,
    },
    { createAgent: host => new ContentAgent(store.db, host) }
  );
}

const runtimes = new Map<string, { runtime: ContentSessionRuntime; name: string }>();
const router = new LibraryIpcRouter({
  handle: (channel, handler) => ipcMain.handle(channel, handler),
  removeHandler: channel => ipcMain.removeHandler(channel),
  libraryForEvent: libraryNameForRequest,
  assertCurrent: () => {
    libraryExecution.paths();
  },
  ensureLibrary: name => {
    getLocalContentRuntime(name);
  },
  run: (name, task) => libraryExecution.run(name, libraryRegistry.location(name).locationId, task),
});
let initialized = false;

export function withLocalHistoryStore(
  action: (store: CollaborationLocalStore) => void,
  name?: string
): void {
  const paths = name ? libraryRegistry.paths(name) : libraryExecution.paths();
  const key = paths.location.layout === "legacy" ? paths.location.root : paths.location.locationId;
  const loaded = runtimes.get(key);
  if (loaded) return action(loaded.runtime.store);
  const store = new CollaborationLocalStore(paths.localContent, "content.db");
  try {
    action(store);
  } finally {
    store.db.close();
  }
}

export function initLocalContent(): void {
  router.install(Object.values(localContentCommands).map(command => command.channel));
  initialized = true;
}

export function getLocalContentRuntime(name?: string): ContentSessionRuntime {
  if (!initialized) throw new Error("本机正文尚未就绪");
  const paths = name ? libraryRegistry.paths(name) : libraryExecution.paths();
  if (!existsSync(paths.database)) throw new Error("原数据库文件不可访问，请重新定位");
  const key = paths.location.layout === "legacy" ? paths.location.root : paths.location.locationId;
  const loaded = runtimes.get(key);
  if (loaded) {
    if (loaded.name !== paths.location.name) router.alias(paths.location.name, loaded.name);
    return loaded.runtime;
  }
  const store = new CollaborationLocalStore(paths.localContent, "content.db");
  let runtime: ContentSessionRuntime | undefined;
  try {
    store.db.exec(agentSchema);
    const assets = new CollaborationAssetService(
      store,
      paths.location.root,
      async () => {
        throw new Error("本机正文资源无需远端身份");
      },
      resourceContextForLocation(paths.location)
    );
    runtime = createLocalContentRuntime(
      store,
      assets,
      db => !db.memory && resolve(dirname(db.name)) === resolve(paths.location.root),
      db => libraryRegistry.sessionDatabasePath(basename(db.name)),
      databaseForLibraryRequest
    );
    runtime.startLocal(router.forLibrary(paths.location.name));
    runtimes.set(key, { runtime, name: paths.location.name });
    return runtime;
  } catch (error) {
    runtime?.shutdown();
    store.db.close();
    throw error;
  }
}

export function shutdownLocalContent(): void {
  for (const { runtime } of runtimes.values()) {
    runtime.shutdown();
    if (runtime.store.db.open) runtime.store.db.close();
  }
  runtimes.clear();
  router.dispose();
  initialized = false;
}
