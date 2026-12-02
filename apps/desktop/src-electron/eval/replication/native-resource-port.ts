import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { appendFileSync } from "node:fs";
import type {
  CapturedSourceConfiguration,
  CapturedSourceReceipt,
  CapturedSourceTail,
} from "@tau/database-replication/captured-source";

export async function nativeCaptureTail(
  port: { request<T>(input: unknown): Promise<T> },
  configuration: CapturedSourceConfiguration,
  input: { expected: string; after: string }
): Promise<CapturedSourceTail> {
  const result = await port.request<
    | { status: "snapshot-required" }
    | {
        status: "ready";
        stamp: string;
        sequences: Record<string, string>;
        batches: { receipt: CapturedSourceReceipt; bytes: string }[];
      }
  >({ action: "tail", request: { scope: { database: "library", configuration }, ...input } });
  return result.status === "snapshot-required"
    ? result
    : {
        ...result,
        batches: result.batches.map(batch => ({
          ...batch,
          bytes: Buffer.from(batch.bytes, "base64"),
        })),
      };
}

export function nativeResourcePort(
  directory: string,
  log: string,
  options?: { test: string; environment: Record<string, string>; marker: string }
) {
  const marker = options?.marker ?? "TAU_NATIVE_RESOURCE_REPLY:";
  const child = spawn(
    process.execPath,
    [
      resolve("../../output/run-mobile-history-resources-native.mjs"),
      "test",
      "--manifest-path",
      "apps/mobile/src-tauri/Cargo.toml",
      "--lib",
      options?.test ?? "replica_resource_files::tests::native_resource_ports",
      "--",
      "--include-ignored",
      "--nocapture",
      "--test-threads=1",
    ],
    {
      cwd: resolve("../.."),
      env: { ...process.env, TAU_NATIVE_RESOURCE_DIRECTORY: directory, ...options?.environment },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    }
  );
  let current: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined,
    closed = false;
  let fragments: Buffer[] = [],
    length = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      if (end < 0) {
        const tail = chunk.subarray(start);
        fragments.push(tail);
        length += tail.length;
        break;
      }
      const part = chunk.subarray(start, end);
      // 按字节拼完整行，避免重复扫描大映像并截断跨块的UTF-8字符。
      const line = (
        fragments.length ? Buffer.concat([...fragments, part], length + part.length) : part
      ).toString("utf8");
      fragments = [];
      length = 0;
      start = end + 1;
      const markerStart = line.indexOf(marker);
      if (markerStart < 0) continue;
      const value = JSON.parse(line.slice(markerStart + marker.length)) as {
          ok?: unknown;
          error?: string;
        },
        waiting = current;
      current = undefined;
      if (!waiting) throw new Error("unexpected native resource reply");
      appendFileSync(log, JSON.stringify({ replyBytes: line.length, error: value.error }) + "\n");
      if (value.error) waiting.reject(new Error(value.error));
      else waiting.resolve(value.ok);
    }
  });
  child.stderr.on("data", chunk => appendFileSync(log, chunk));
  let failure: Error | undefined;
  const exited = new Promise<number | null>(done => {
    child.on("error", error => {
      closed = true;
      failure = error;
      current?.reject(error);
      done(null);
    });
    child.on("exit", code => {
      closed = true;
      current?.reject(new Error(`native resource peer exited ${code}`));
      done(code);
    });
  });
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request<T>(input: unknown): Promise<T> {
      const task = tail.then(
        () =>
          new Promise<T>((resolve, reject) => {
            if (closed || current) {
              reject(failure ?? new Error("native resource peer unavailable"));
              return;
            }
            current = { resolve: value => resolve(value as T), reject };
            child.stdin.write(JSON.stringify(input) + "\n");
          })
      );
      tail = task.catch(() => undefined);
      return task;
    },
    async close() {
      await tail;
      if (!closed) child.stdin.end(JSON.stringify({ action: "stop" }) + "\n");
      const code = await exited;
      if (code !== 0) throw failure ?? new Error(`native resource peer exited ${code}`);
    },
  };
}
