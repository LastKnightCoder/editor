import { BrowserWindow, ipcMain } from "electron";
import { existsSync } from "node:fs";
import type Database from "better-sqlite3";
import databaseModule from "../database";
import { libraryExecution, libraryRegistry } from "../../services/library-storage/host";
import { LibraryIpcRouter } from "../../services/library-storage/ipc-router";
import type { WhiteboardDocumentsModule } from ".";
import { registerWhiteboardDocumentIpc } from "./ipc";
import { resourceContextForLocation } from "../../services/library-storage/resource-context";
import { libraryNameForRequest } from "../../services/library-storage/request";

export class LibraryWhiteboardHost {
  private readonly instances = new Map<string, WhiteboardDocumentsModule>();
  private readonly opening = new Map<string, Promise<WhiteboardDocumentsModule>>();
  private readonly router: LibraryIpcRouter;

  constructor(private readonly create: () => WhiteboardDocumentsModule) {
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
    const registration = this.router.forLibrary("*");
    registerWhiteboardDocumentIpc(
      () => this.current(),
      () => this.current().stateStore,
      (databaseName, documentId) => {
        databaseModule.notifyExternalWrite("whiteboard-document:projected", databaseName);
        for (const window of BrowserWindow.getAllWindows())
          if (!window.isDestroyed())
            window.webContents.send("whiteboard-document:projected", { databaseName, documentId });
      },
      registration.handle
    );
  }

  private current(): WhiteboardDocumentsModule {
    const location = libraryExecution.paths().location;
    const instance = this.instances.get(
      location.layout === "legacy" ? location.root : location.locationId
    );
    if (!instance) throw new Error("本库白板服务尚未就绪");
    return instance;
  }

  async forLibrary(name: string): Promise<WhiteboardDocumentsModule> {
    const paths = libraryRegistry.paths(name);
    if (!existsSync(paths.database)) throw new Error("原数据库文件不可访问，请重新定位");
    const key =
      paths.location.layout === "legacy" ? paths.location.root : paths.location.locationId;
    const instance = this.instances.get(key);
    if (instance) return instance;
    let pending = this.opening.get(key);
    if (!pending) {
      const next = this.create();
      pending = next
        .init(paths.location.root, false, resourceContextForLocation(paths.location))
        .then(() => {
          this.instances.set(key, next);
          return next;
        })
        .catch(error => {
          next.shutdown();
          throw error;
        })
        .finally(() => this.opening.delete(key));
      this.opening.set(key, pending);
    }
    return pending;
  }

  private nameForDatabase(db: Database.Database): string {
    const name = [...databaseModule.databases].find(([, value]) => value === db)?.[0];
    if (!name) throw new Error("白板所属资料库尚未连接");
    return name;
  }

  async healPage(db: Database.Database, id: number): Promise<void> {
    await (await this.forLibrary(this.nameForDatabase(db))).healPage(db, id);
  }

  async deleteBoard(
    db: Database.Database,
    id: number,
    remove?: () => void
  ): Promise<number | void> {
    return (await this.forLibrary(this.nameForDatabase(db))).deleteBoard(db, id, remove);
  }

  async releaseLibrary(name: string): Promise<void> {
    (await this.forLibrary(name)).releaseLibrary(name);
  }

  shutdown(): void {
    this.router.dispose();
    for (const instance of this.instances.values()) instance.shutdown();
    this.instances.clear();
  }
}
