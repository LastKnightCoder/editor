import { invoke } from "@tauri-apps/api/core";
import wasmUrl from "@sqlite.org/sqlite-wasm/sqlite3.wasm?url";
import { Buffer } from "@tau/database-replication/bytes";
import {
  CapturedSourcePlanner,
  type CapturedSourceAccess,
  type CapturedSourceConfiguration,
  type CapturedSourceOptions,
  type CapturedSourceReceipt,
} from "@tau/database-replication/captured-source";
import { WasmReplicaRuntime } from "@tau/database-replication/wasm";
import { trackLibraryRequest } from "./ipc-requests";

export interface MobileCaptureScope {
  readonly database: string;
  readonly configuration: CapturedSourceConfiguration;
}
export type ReplicaInvoke = <T>(command: string, args: { payload: unknown }) => Promise<T>;

/** 捕获规划只消费准确原生作用域，业务写入与耐久确认仍由Rust完成。 */
export async function createMobileCapturePlanner(
  scope: MobileCaptureScope,
  options: Omit<CapturedSourceOptions, "configuration" | "createDriver">,
  check: () => void,
  transport: ReplicaInvoke = invoke
) {
  const frozen = structuredClone(scope);
  const request = async <T>(command: string, payload: unknown): Promise<T> => {
    check();
    const result = await trackLibraryRequest(transport<T>(command, { payload }), command);
    check();
    return result;
  };
  const runtime = await WasmReplicaRuntime.create({ wasmUrl });
  check();
  const access: CapturedSourceAccess = {
    observe: () => request("replica_capture_observe", frozen),
    async snapshot() {
      const value = await request<{ stamp: string; image: string }>(
        "replica_capture_snapshot",
        frozen
      );
      return { stamp: value.stamp, image: Buffer.from(value.image, "base64") };
    },
    async inverse(receipt) {
      return Buffer.from(
        await request<string>("replica_capture_inverse", { scope: frozen, receipt }),
        "base64"
      );
    },
    async tail(input) {
      const value = await request<
        | { status: "snapshot-required" }
        | {
            status: "ready";
            stamp: string;
            sequences: Record<string, string>;
            batches: { receipt: CapturedSourceReceipt; bytes: string }[];
          }
      >("replica_capture_tail", { scope: frozen, ...input });
      return value.status === "snapshot-required"
        ? value
        : {
            ...value,
            batches: value.batches.map(batch => ({
              ...batch,
              bytes: Buffer.from(batch.bytes, "base64"),
            })),
          };
    },
    commit: input =>
      request("replica_capture_commit", {
        scope: frozen,
        ...input,
        bytes: Buffer.from(input.bytes).toString("base64"),
      }),
    check,
  };
  return {
    runtime,
    planner: new CapturedSourcePlanner(access, {
      ...options,
      configuration: frozen.configuration,
      createDriver: image => runtime.open(image),
    }),
  };
}
