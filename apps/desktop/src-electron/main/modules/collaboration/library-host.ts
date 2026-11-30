import { ipcMain } from "electron";
import { basename, dirname, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { collaborationCommands } from "@/commands/contracts/collaboration";
import { libraryExecution, libraryRegistry } from "../../services/library-storage/host";
import { LibraryIpcRouter } from "../../services/library-storage/ipc-router";
import PathUtil from "../../utils/PathUtil";
import {
  databaseForLibraryRequest,
  libraryNameForRequest,
} from "../../services/library-storage/request";
import type { CollaborationManager } from "./index";
import { CollaborationClient } from "./client";
import { CollaborationLocalStore } from "./local-store";
import { resourceContextForLocation } from "../../services/library-storage/resource-context";

export class LibraryCollaborationHost {
  readonly name = "collaboration";
  private readonly runtimes = new Map<
    string,
    Promise<{ name: string; manager: CollaborationManager }>
  >();
  private deviceStore?: CollaborationLocalStore;
  private client?: CollaborationClient;
  private readonly router: LibraryIpcRouter;

  constructor(private readonly create: (name: string) => CollaborationManager) {
    this.router = new LibraryIpcRouter({
      handle: (channel, handler) => ipcMain.handle(channel, handler),
      removeHandler: channel => ipcMain.removeHandler(channel),
      libraryForEvent: libraryNameForRequest,
      assertCurrent: () => {
        libraryExecution.paths();
      },
      ensureLibrary: async name => {
        await this.forLibrary(name);
      },
      run: (name, task) =>
        libraryExecution.run(name, libraryRegistry.location(name).locationId, task),
    });
  }

  async init(): Promise<void> {
    this.router.install(Object.values(collaborationCommands).map(command => command.channel));
  }

  documentClient(): CollaborationClient {
    if (!this.client) {
      this.deviceStore = new CollaborationLocalStore(join(PathUtil.getAppDir(), "collaboration"));
      this.client = new CollaborationClient(this.deviceStore);
    }
    return this.client;
  }

  async forLibrary(name: string): Promise<CollaborationManager> {
    const paths = libraryRegistry.paths(name);
    if (!existsSync(paths.database)) throw new Error("原数据库文件不可访问，请重新定位");
    const key =
      paths.location.layout === "legacy" ? paths.location.root : paths.location.locationId;
    let pending = this.runtimes.get(key);
    if (!pending) {
      const manager = this.create(paths.location.name);
      pending = manager
        .init({
          directory: paths.location.root,
          registration: this.router.forLibrary(paths.location.name),
          client: this.documentClient(),
          resourceContext: resourceContextForLocation(paths.location),
          sessionDatabaseName: db => libraryRegistry.sessionDatabasePath(basename(db.name)),
          databaseForEvent: databaseForLibraryRequest,
          ownsDatabase: db =>
            !db.memory && resolve(dirname(db.name)) === resolve(paths.location.root),
        })
        .then(() => ({ manager, name: paths.location.name }))
        .catch(error => {
          manager.shutdown();
          if (manager.store?.db.open) manager.store.db.close();
          this.runtimes.delete(key);
          throw error;
        });
      this.runtimes.set(key, pending);
    }
    const entry = await pending;
    if (entry.name !== paths.location.name) this.router.alias(paths.location.name, entry.name);
    return entry.manager;
  }

  async refreshShared(): Promise<void> {
    for (const pending of this.runtimes.values()) await (await pending).manager.refreshShared();
  }

  shutdown(): void {
    this.router.dispose();
    for (const pending of this.runtimes.values())
      void pending
        .then(({ manager }) => {
          manager.shutdown();
          if (manager.store.db.open) manager.store.db.close();
        })
        .catch(error => console.warn("[collaboration] 资料库服务关停未完成", error));
    this.runtimes.clear();
    this.client = undefined;
    this.deviceStore?.db.close();
    this.deviceStore = undefined;
  }
}
