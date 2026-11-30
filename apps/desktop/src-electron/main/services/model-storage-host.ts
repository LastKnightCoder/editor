import { BrowserWindow, shell, type WebContents } from "electron";
import fs from "node:fs/promises";
import { modelStorageCommands, type ModelStorageResult } from "@/commands/contracts/model-storage";
import { modelStorage } from "./model-storage";
import { ModelStorageError } from "./model-storage-error";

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
  modelStorage.setHooks({
    progress: progress => broadcast("model-storage:progress", progress),
    async beforeChange(kind) {
      if (kind === "embedding") {
        const { default: inference } = await import("../modules/local-inference");
        await inference.unload();
      }
    },
  });
  modelStorageCommands.read.register((_event, kind) => result(() => modelStorage.snapshot(kind)));
  modelStorageCommands.inspect.register((_event, kind, target) =>
    result(() => modelStorage.inspect(kind, target))
  );
  modelStorageCommands.open.register((_event, kind) =>
    result(async () => {
      await modelStorage.use(kind, async directory => {
        await fs.mkdir(directory, { recursive: true });
        const error = await shell.openPath(directory);
        if (error) throw new Error(error);
      });
      return null;
    })
  );
  modelStorageCommands.openRetained.register((_event, kind) =>
    result(async () => {
      const error = await shell.openPath(modelStorage.retainedRoot(kind));
      if (error) throw new Error(error);
      return null;
    })
  );
  modelStorageCommands.dismissRetained.register((_event, kind) =>
    result(async () => {
      await modelStorage.dismissRetained(kind);
      return null;
    })
  );
  modelStorageCommands.change.register(async (event, input) => {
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
      });
      if (input.kind === "embedding") {
        // 失败后同样恢复原目录的索引对账，不改变模型身份或已有向量。
        void import("../modules/embedding-index-orchestrator")
          .then(module => module.default.notifyEmbeddingProviderReady())
          .catch(error => console.warn("[ModelStorage] 恢复索引对账失败", error));
      }
    }
    return response;
  });
}
