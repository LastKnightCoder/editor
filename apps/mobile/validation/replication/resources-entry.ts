import { MobileReplicaHost } from "../../src/services/replica-host";
import { HttpReplicaProvider } from "@tau/database-replication/http-provider";
import type { MobileCaptureScope, ReplicaInvoke } from "../../src/services/replica-capture";
import type { WorkerReplicaOptions } from "../../src/services/replica-worker/protocol";
import { settleLibraryRequests } from "../../src/services/ipc-requests";

let host: MobileReplicaHost | undefined;
let mode: "normal" | "missing" | "corrupt" | "offline" | "lost-upload" = "normal";
let crash: { action: "installChunk" | "resolve"; reference?: string } | undefined;
let closed = false;
let reads = 0,
  uploadedBytes = 0,
  downloadedBytes = 0,
  faults = 0,
  nativeCalls = 0;
let missingParts = 0,
  corruptParts = 0,
  lostUploads = 0;
let nativeChunkReads = 0;
let barrier: { reached(): void; wait: Promise<void> } | undefined;
let barrierReached: Promise<void> | undefined;
let releaseBarrier: (() => void) | undefined;
async function native<T>(input: unknown): Promise<T> {
  const response = await fetch("/replica-native", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const reply = (await response.json()) as { result?: T; error?: string };
  if (!response.ok || reply.error)
    throw new Error(reply.error ?? `native failure ${response.status}`);
  return reply.result as T;
}
const transport: ReplicaInvoke = async <T>(
  command: string,
  args: { payload: unknown }
): Promise<T> => {
  nativeCalls++;
  if (command === "library_resource") {
    const request = args.payload as { action: string; reference: string };
    const exiting =
      request.action === crash?.action &&
      (!crash.reference || crash.reference === request.reference);
    let result: T;
    try {
      result = await native<T>({
        action: "libraryResource",
        payload: args.payload,
        crashAfter: exiting,
      });
    } catch (error) {
      if (exiting) crash = undefined;
      throw error;
    }
    if (exiting && result !== null) crash = undefined;
    if (request.action === "readChunk") nativeChunkReads++;
    if (request.action === "readChunk" && barrier) {
      const blocked = barrier;
      barrier = undefined;
      blocked.reached();
      await blocked.wait;
    }
    return result;
  }
  if (command === "replica_endpoint")
    return native<T>({ action: "endpoint", payload: args.payload });
  const names: Record<string, string> = {
    replica_capture_observe: "observe",
    replica_capture_snapshot: "snapshot",
    replica_capture_inverse: "inverse",
    replica_capture_tail: "tail",
    replica_capture_commit: "convert",
  };
  const action = names[command],
    value = args.payload as Record<string, unknown>;
  if (!action) throw new Error("unexpected resource native command");
  return native<T>(
    action === "tail"
      ? { action, request: value }
      : action === "snapshot"
        ? { action }
        : { action, ...(action === "observe" ? { scope: value } : value) }
  );
};
const resourceBrowser = {
  async open(input: {
    scope: MobileCaptureScope;
    options: WorkerReplicaOptions;
    relayToken: string;
  }) {
    host = new MobileReplicaHost(
      {
        scope: input.scope,
        options: input.options,
        schemaRevision: 1,
        pollMilliseconds: 60000,
        provider: async signal => {
          const actual = new HttpReplicaProvider(location.origin, input.relayToken);
          const check = () => {
            if (signal.aborted) throw new Error("resource provider closed");
            if (mode === "offline") throw new Error("resource provider offline");
          };
          return {
            get: async name => {
              check();
              const resource = name.includes("/resources/chunks/");
              if (resource && mode === "missing") {
                faults++;
                missingParts++;
                return;
              }
              const value = await actual.get(name);
              check();
              if (value && resource) {
                reads++;
                downloadedBytes += value.length;
                if (mode === "corrupt") {
                  const bytes = Uint8Array.from(value);
                  bytes[0] = (bytes[0] ?? 0) ^ 255;
                  faults++;
                  corruptParts++;
                  return bytes;
                }
              }
              return value;
            },
            putImmutable: async (name, bytes) => {
              check();
              await actual.putImmutable(name, bytes);
              check();
              if (name.includes("/resources/chunks/")) {
                uploadedBytes += bytes.length;
                if (mode === "lost-upload") {
                  mode = "normal";
                  faults++;
                  lostUploads++;
                  throw new Error("resource upload acknowledgement lost");
                }
              }
            },
            list: async (prefix, after) => {
              check();
              return actual.list(prefix, after);
            },
            changes: async (prefix, cursor) => {
              check();
              return actual.changes(prefix, cursor);
            },
          };
        },
      },
      () => {
        if (closed) throw new Error("resource browser scope closed");
      },
      transport
    );
    await host.resume();
  },
  setMode(value: typeof mode) {
    mode = value;
  },
  armCrash(action: "installChunk" | "resolve", reference?: string) {
    crash = { action, reference };
  },
  async flush() {
    if (!host) throw new Error("resource host absent");
    try {
      await host.resume();
      return { status: host.status };
    } catch (error) {
      return { status: host.status, error: error instanceof Error ? error.message : String(error) };
    }
  },
  status() {
    return host?.status;
  },
  async pause() {
    await host?.pause();
  },
  armBarrier() {
    barrierReached = new Promise<void>(resolve => {
      const wait = new Promise<void>(done => {
        releaseBarrier = done;
      });
      barrier = { reached: resolve, wait };
    });
  },
  async waitBarrier() {
    await barrierReached;
  },
  async cancelBarrier() {
    let drained = false;
    const drain = settleLibraryRequests().then(() => {
      drained = true;
    });
    await Promise.resolve();
    if (drained) throw new Error("resource native request was not tracked");
    const pause = host?.pause();
    releaseBarrier?.();
    await Promise.all([pause, drain]);
    if (host?.status.phase !== "stopped") throw new Error("canceled resource host remained active");
  },
  diagnostics() {
    return {
      reads,
      uploadedBytes,
      downloadedBytes,
      faults,
      missingParts,
      corruptParts,
      lostUploads,
      nativeChunkReads,
      nativeCalls,
      status: host?.status,
    };
  },
  async close() {
    closed = true;
    await host?.close();
  },
};
declare global {
  interface Window {
    resourceBrowser: typeof resourceBrowser;
  }
}
window.resourceBrowser = resourceBrowser;
