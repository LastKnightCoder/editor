import { parentPort, workerData } from "node:worker_threads";
import type { ImportResource } from "@tau/content-import";
import type { NativeImporter } from "../importers/types";
import type {
  NativeImportReply,
  NativeImportWorkerData,
} from "../../../shared/content-import-native";

const port = parentPort;
if (!port) throw new Error("Content import worker requires its parent");
const input = workerData as NativeImportWorkerData,
  cancel = new Int32Array(input.cancel);
const modules = import.meta.glob<{ default: NativeImporter }>("../importers/**/*.native.ts", {
  eager: true,
});
const importers = Object.values(modules).map(module => module.default);
const importer = importers.find(importer => importer.id === input.importer);
let sequence = 0;
const pending = new Map<
  number,
  { resolve: (value: NativeImportReply) => void; reject: (error: Error) => void }
>();
port.on("message", (reply: NativeImportReply) => {
  const waiter = pending.get(reply.sequence);
  pending.delete(reply.sequence);
  waiter?.resolve(reply);
});
const checkpoint = () => {
  if (Atomics.load(cancel, 0)) throw new Error("已停止导入来源解析");
};
const request = (message: object) => {
  checkpoint();
  const id = ++sequence;
  return new Promise<NativeImportReply>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    port.postMessage({ ...message, sequence: id });
  });
};

void (async () => {
  try {
    if (!importer) throw new Error("没有可用的本地格式解析器");
    await importer.run({
      inputs: input.inputs,
      outputDirectory: input.outputDirectory,
      online: input.online,
      checkpoint,
      async emit(item) {
        await request({ kind: "item", item });
      },
      async stage(path, fileName): Promise<ImportResource> {
        const result = await request({ kind: "asset", path, fileName });
        if (result.kind !== "asset" || !result.resource)
          throw new Error(
            result.kind === "asset" ? result.error || "生成附件登记失败" : "无效的附件回执"
          );
        return result.resource;
      },
      async locate(paths, suffixes = []) {
        const result = await request({ kind: "locate", paths, suffixes });
        if (result.kind !== "locate" || result.error)
          throw new Error(result.kind === "locate" ? result.error : "无效的附件定位回执");
        return result.resource;
      },
      progress(done, total) {
        checkpoint();
        port.postMessage({ kind: "progress", done, total });
      },
    });
    port.postMessage({ kind: "done" });
  } catch (error) {
    port.postMessage({
      kind: "failure",
      message: error instanceof Error ? error.message : "来源解析失败",
    });
  } finally {
    port.close();
  }
})();
