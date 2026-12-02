import { invoke } from "@tauri-apps/api/core";
import type { ReplicaCheckpointSource } from "@tau/db-schema/replication";
import type { ReplicaCommitted } from "@tau/database-replication/store";
import type { ReplicaEndpoint } from "@tau/database-replication/transport";
import type { MobileCaptureScope, ReplicaInvoke } from "../replica-capture";
import { trackLibraryRequest } from "../ipc-requests";
import type {
  WorkerNativeReply,
  WorkerReplicaCall,
  WorkerReplicaCalls,
  WorkerReplicaOptions,
  WorkerReplicaReply,
} from "./protocol";

const nativeCommands = new Set([
  "replica_capture_observe",
  "replica_capture_snapshot",
  "replica_capture_inverse",
  "replica_capture_tail",
  "replica_capture_commit",
  "replica_endpoint",
]);

/** 线程只持有规划副本；原生请求由当前WebView核验作用域并纳入切库排空。 */
export async function createMobileReplicaWorker(
  scope: MobileCaptureScope,
  options: WorkerReplicaOptions,
  check: () => void,
  transport: ReplicaInvoke = invoke,
  signal?: AbortSignal
) {
  check();
  if (signal?.aborted) throw new Error("REPLICA_CLOSED: 规划工作线程已取消");
  const frozen = structuredClone(scope);
  const worker = new Worker(new URL("./runtime.worker.ts", import.meta.url), { type: "module" });
  let closed = false,
    sequence = 0;
  let failure: Error | undefined;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const native = new Set<Promise<unknown>>();
  const listeners = new Set<(change: ReplicaCommitted) => void>();
  const active = () => {
    if (closed) throw failure ?? new Error("REPLICA_CLOSED: 规划工作线程已关闭");
    check();
  };
  const terminate = (error: Error) => {
    if (closed) return;
    closed = true;
    failure = error;
    signal?.removeEventListener("abort", abort);
    worker.terminate();
    for (const task of pending.values()) task.reject(error);
    pending.clear();
    listeners.clear();
  };
  const abort = () => terminate(new Error("REPLICA_CLOSED: 规划工作线程已取消"));
  signal?.addEventListener("abort", abort, { once: true });
  const reply = (value: WorkerNativeReply) => {
    if (!closed) worker.postMessage(value);
  };
  const request = <K extends keyof WorkerReplicaCalls>(
    method: K,
    input: WorkerReplicaCalls[K]["input"]
  ): Promise<WorkerReplicaCalls[K]["output"]> => {
    try {
      active();
    } catch (error) {
      return Promise.reject(error);
    }
    if (pending.size >= 128) return Promise.reject(new Error("REPLICA_CAPACITY: 规划请求超过预算"));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, {
        resolve: value => resolve(value as WorkerReplicaCalls[K]["output"]),
        reject,
      });
      try {
        // method/input 在泛型边界成对约束，判别联合在这里恢复。
        worker.postMessage({ type: "call", id, method, input } as WorkerReplicaCall);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  };
  worker.onerror = event => {
    event.preventDefault();
    terminate(new Error("REPLICA_WORKER_FAILED: 规划线程中断，耐久输入保留"));
  };
  worker.onmessageerror = () => terminate(new Error("REPLICA_WORKER_FAILED: 规划回执无法解码"));
  worker.onmessage = ({ data }: MessageEvent<WorkerReplicaReply>) => {
    if (closed) return;
    if (data.type === "reply") {
      const task = pending.get(data.id);
      if (!task) {
        terminate(new Error("REPLICA_REPLY_INVALID: 规划回执身份无效"));
        return;
      }
      pending.delete(data.id);
      try {
        active();
        if (data.ok) task.resolve(data.value);
        else task.reject(new Error(data.error));
      } catch (error) {
        task.reject(error instanceof Error ? error : new Error(String(error)));
      }
      return;
    }
    if (data.type === "committed") {
      try {
        active();
      } catch {
        return;
      }
      for (const listener of listeners)
        try {
          listener(data.change);
        } catch (error) {
          console.error("复制提交订阅失败", error);
        }
      return;
    }
    const operation = (async () => {
      try {
        active();
        if (!nativeCommands.has(data.command))
          throw new Error("REPLICA_REQUEST_INVALID: 工作线程原生命令无效");
        const incoming = data.args.payload;
        if (!incoming || typeof incoming !== "object")
          throw new Error("REPLICA_REQUEST_INVALID: 原生请求无效");
        const payload =
          data.command === "replica_capture_observe" || data.command === "replica_capture_snapshot"
            ? frozen
            : { ...incoming, scope: frozen };
        const value = await trackLibraryRequest(
          transport<unknown>(data.command, { payload }),
          data.command
        );
        active();
        reply({ type: "nativeReply", id: data.id, ok: true, value });
      } catch (error) {
        reply({
          type: "nativeReply",
          id: data.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
    native.add(operation);
    void operation
      .finally(() => native.delete(operation))
      .catch(error =>
        terminate(
          error instanceof Error ? error : new Error("REPLICA_REPLY_INVALID: 原生回执无法交付")
        )
      );
  };
  const close = async () => {
    terminate(new Error("REPLICA_CLOSED: 规划工作线程已关闭"));
    await Promise.allSettled([...native]);
  };
  try {
    const opened = await request("open", { scope: frozen, options });
    const endpoint: ReplicaEndpoint & {
      rows(sql: string): Promise<Record<string, unknown>[]>;
      refreshProjections(): Promise<void>;
    } = {
      ...opened,
      receive: bytes => request("receive", bytes),
      reconcile: () => request("reconcile", undefined),
      frames: () => request("frames", undefined),
      framesPage: after => request("framesPage", after),
      knownEncodings: encodings => request("knownEncodings", encodings),
      backlog: () => request("backlog", undefined),
      flushPublications: () => request("flushPublications", undefined),
      refreshProjections: () => request("refreshProjections", undefined),
      rows: sql => request("rows", sql),
      onCommitted(listener) {
        active();
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      async checkpointSource(): Promise<ReplicaCheckpointSource> {
        const source = await request("checkpointOpen", undefined);
        return {
          ...source,
          pages: (async function* () {
            try {
              for (;;) {
                const next = await request("checkpointNext", source.stream);
                if (next.done) return;
                yield next.value;
              }
            } finally {
              if (!closed) await request("checkpointClose", source.stream);
            }
          })(),
        };
      },
    };
    return {
      endpoint,
      get closed() {
        return closed;
      },
      diagnostics: () => request("diagnostics", undefined),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
