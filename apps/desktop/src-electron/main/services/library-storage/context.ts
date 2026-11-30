import { AsyncLocalStorage } from "node:async_hooks";
import type { LibraryLocation, LibraryPaths } from "@/commands/contracts/library-storage";
import type { LibraryRegistry } from "./registry";
import { LibraryStorageError } from "./error";

/** 异步调用保留发起时的库与位置代次，不从后来的全局活动库重新取目录。 */
export class LibraryExecutionContext {
  private readonly storage = new AsyncLocalStorage<Pick<LibraryLocation, "name" | "locationId">>();
  private active = 0;
  private paused = false;

  constructor(private readonly registry: LibraryRegistry) {}

  run<T>(name: string, locationId: string, operation: () => T): T {
    if (this.paused) throw new LibraryStorageError("busy", "数据库迁移正在交接，请等待应用重启");
    const location = this.registry.location(name, locationId);
    this.active++;
    try {
      const value = this.storage.run(
        { name: location.name, locationId: location.locationId },
        operation
      );
      if (
        value &&
        (typeof value === "object" || typeof value === "function") &&
        "then" in value &&
        typeof value.then === "function"
      )
        return Promise.resolve(value).finally(() => {
          this.active--;
        }) as T;
      this.active--;
      return value;
    } catch (error) {
      this.active--;
      throw error;
    }
  }

  pauseForRestart(): () => void {
    if (this.paused || this.active)
      throw new LibraryStorageError("busy", "还有资料库任务未结束，请稍后重试迁移");
    this.paused = true;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.paused = false;
      }
    };
  }

  paths(): LibraryPaths {
    const captured = this.storage.getStore();
    if (!captured)
      throw new LibraryStorageError("not-registered", "文件操作缺少明确的数据库上下文");
    return this.registry.paths(captured.name, captured.locationId);
  }

  optionalPaths(): LibraryPaths | undefined {
    const captured = this.storage.getStore();
    return captured ? this.registry.paths(captured.name, captured.locationId) : undefined;
  }

  bind<Args extends unknown[], Result>(
    name: string,
    locationId: string,
    operation: (...args: Args) => Result
  ): (...args: Args) => Result {
    const captured = this.registry.location(name, locationId);
    return (...args) => this.run(captured.name, captured.locationId, () => operation(...args));
  }
}
