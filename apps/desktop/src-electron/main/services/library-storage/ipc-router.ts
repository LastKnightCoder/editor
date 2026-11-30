import type { ipcMain, IpcMainInvokeEvent } from "electron";
import { LibraryStorageError } from "./error";

type Handler = Parameters<typeof ipcMain.handle>[1];
export interface LibraryIpcRegistration {
  handle: typeof ipcMain.handle;
  removeHandler: typeof ipcMain.removeHandler;
}

interface RouterDependencies extends LibraryIpcRegistration {
  libraryForEvent(event: IpcMainInvokeEvent, scope?: unknown): string;
  ensureLibrary(name: string): void | Promise<void>;
  assertCurrent(): void;
  run<T>(name: string, task: () => T): T;
}

/** 每个通道只向 Electron 注册一次，具体实现由请求窗口的资料库拥有。 */
export class LibraryIpcRouter {
  private readonly channels = new Set<string>();
  private readonly handlers = new Map<string, Map<string, Handler>>();

  constructor(private readonly deps: RouterDependencies) {}

  install(channels: readonly string[]): void {
    const added: string[] = [];
    try {
      for (const channel of channels) {
        if (this.channels.has(channel)) continue;
        this.deps.handle(channel, async (event, ...args) => {
          const last = args.at(-1);
          const scope =
            last && typeof last === "object" && "toolDatabaseName" in last ? args.pop() : undefined;
          const name = this.deps.libraryForEvent(event, scope);
          return this.deps.run(name, async () => {
            await this.deps.ensureLibrary(name);
            if (this.deps.libraryForEvent(event, scope) !== name)
              throw new LibraryStorageError(
                "stale-location",
                "窗口所属数据库已经改变，请重新打开内容"
              );
            this.deps.assertCurrent();
            const handler =
              this.handlers.get(name)?.get(channel) ?? this.handlers.get("*")?.get(channel);
            if (!handler) throw new Error("资料库服务未完成初始化");
            return handler(event, ...args);
          });
        });
        this.channels.add(channel);
        added.push(channel);
      }
    } catch (error) {
      for (const channel of added.reverse()) {
        this.deps.removeHandler(channel);
        this.channels.delete(channel);
      }
      throw error;
    }
  }

  forLibrary(name: string): LibraryIpcRegistration {
    const registered = new Map<string, Handler>();
    return {
      handle: (channel, handler) => {
        let handlers = this.handlers.get(name);
        if (!handlers) {
          handlers = new Map();
          this.handlers.set(name, handlers);
        }
        if (handlers.has(channel)) throw new Error("资料库通道重复注册：" + channel);
        handlers.set(channel, handler);
        registered.set(channel, handler);
        try {
          this.install([channel]);
        } catch (error) {
          handlers.delete(channel);
          registered.delete(channel);
          if (!handlers.size) this.handlers.delete(name);
          throw error;
        }
      },
      removeHandler: channel => {
        const handlers = this.handlers.get(name);
        if (handlers && handlers.get(channel) === registered.get(channel)) handlers.delete(channel);
        registered.delete(channel);
        if (!handlers?.size) this.handlers.delete(name);
      },
    };
  }

  alias(name: string, registeredName: string): void {
    const registered = this.handlers.get(registeredName);
    if (!registered) throw new Error("资料库通道尚未注册");
    this.handlers.set(name, registered);
  }

  dispose(): void {
    for (const channel of this.channels) this.deps.removeHandler(channel);
    this.channels.clear();
    this.handlers.clear();
  }
}
