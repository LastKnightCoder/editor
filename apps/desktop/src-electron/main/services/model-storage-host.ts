import { BrowserWindow, shell, type WebContents } from "electron";
import fs from "node:fs/promises";
import { modelStorageCommands, type ModelStorageResult } from "@/commands/contracts/model-storage";
import { modelStorage } from "./model-storage";
import { ModelStorageError } from "./model-storage-error";
import type { LibraryFileScope } from "@/commands/contracts/library-storage";
import type { CommandEvent } from "@tau/rpc";
import { fileContextForEvent } from "./library-storage/request";
import { libraryExecution } from "./library-storage/host";

function broadcast(channel: string, data: unknown) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    try {
      window.webContents.send(channel, data);
    } catch (error) {
      console.warn("[ModelStorage] 目录状态广播失败", error);
    }
  }
}

async function result<T>(operation: () => Promise<T>): Promise<ModelStorageResult<T>> {
  try {
    return { success: true, data: await operation() };
  } catch (error) {
    const fileCode = error instanceof Error && "code" in error ? String(error.code) : "";
    const code =
      error instanceof ModelStorageError
        ? error.code
        : fileCode === "ENOSPC"
          ? "no-space"
          : ["EACCES", "EPERM", "ENOENT", "ENOTDIR"].includes(fileCode)
            ? "unavailable"
            : ["EEXIST", "ENOTEMPTY"].includes(fileCode)
              ? "conflict"
              : ["EBUSY", "ETXTBSY"].includes(fileCode)
                ? "busy"
                : "io";
    console.warn("[ModelStorage] 目录操作未完成", error);
    return { success: false, code, error: error instanceof Error ? error.message : String(error) };
  }
}

export function registerModelStorageCommands() {
  const scoped = <T>(
    event: CommandEvent,
    scope: LibraryFileScope | undefined,
    operation: () => T
  ) => {
    const context = fileContextForEvent(event, scope);
    return libraryExecution.run(context.databaseName, context.locationId, operation);
  };
  modelStorage.setHooks({
    progress: progress =>
      broadcast("model-storage:progress", {
        ...progress,
        databaseName: libraryExecution.paths().location.name,
        locationId: libraryExecution.paths().location.locationId,
      }),
    async beforeChange(kind) {
      if (kind === "embedding") {
        const { default: inference } = await import("../modules/local-inference");
        await inference.unload();
      }
    },
  });
  modelStorageCommands.read.register((event, kind, scope) =>
    result(() => scoped(event, scope, () => modelStorage.snapshot(kind)))
  );
  modelStorageCommands.inspect.register((event, kind, target, scope) =>
    result(() => scoped(event, scope, () => modelStorage.inspect(kind, target)))
  );
  modelStorageCommands.open.register((event, kind, scope) =>
    result(() =>
      scoped(event, scope, async () => {
        await modelStorage.use(kind, async directory => {
          await fs.mkdir(directory, { recursive: true });
          const error = await shell.openPath(directory);
          if (error) throw new Error(error);
        });
        return null;
      })
    )
  );
  modelStorageCommands.openRetained.register((event, kind, scope) =>
    result(() =>
      scoped(event, scope, async () => {
        const error = await shell.openPath(modelStorage.retainedRoot(kind));
        if (error) throw new Error(error);
        return null;
      })
    )
  );
  modelStorageCommands.dismissRetained.register((event, kind, scope) =>
    result(() =>
      scoped(event, scope, async () => {
        await modelStorage.dismissRetained(kind);
        return null;
      })
    )
  );
  modelStorageCommands.reset.register((event, kind, mode, id, scope) =>
    result(() => scoped(event, scope, () => modelStorage.reset(kind, mode, id)))
  );
  modelStorageCommands.change.register(async (event, input, scope) =>
    scoped(event, scope, async () => {
      const response = await result(async () => {
        const sender = event.sender as WebContents;
        const window = BrowserWindow.fromWebContents(sender);
        if (!window || event.senderFrame !== sender.mainFrame)
          throw new Error("目录更改需要应用窗口");
        return modelStorage.change(input);
      });
      if (
        input &&
        (response.success || response.code !== "busy") &&
        ["embedding", "transcription"].includes(input.kind) &&
        !modelStorage.isChanging(input.kind)
      ) {
        broadcast("model-storage:changed", {
          kind: input.kind,
          directory: modelStorage.directory(input.kind),
          databaseName: libraryExecution.paths().location.name,
          locationId: libraryExecution.paths().location.locationId,
        });
        if (input.kind === "embedding") {
          // 失败后同样恢复原目录的索引对账，不改变模型身份或已有向量。
          void import("../modules/embedding-index-orchestrator")
            .then(module => module.default.notifyEmbeddingProviderReady())
            .catch(error => console.warn("[ModelStorage] 恢复索引对账失败", error));
        }
      }
      return response;
    })
  );
}
