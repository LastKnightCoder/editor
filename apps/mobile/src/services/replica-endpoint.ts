import { invoke } from "@tauri-apps/api/core";
import { PlannedReplicaEndpoint } from "@tau/database-replication/planned-endpoint";
import type { CapturedSourceOptions } from "@tau/database-replication/captured-source";
import { trackLibraryRequest } from "./ipc-requests";
import {
  createMobileCapturePlanner,
  type MobileCaptureScope,
  type ReplicaInvoke,
} from "./replica-capture";

/** 来源队列先整理，再在锁外规划远端输入；原主库只接受短CAS安装。 */
export async function createMobileReplicaEndpoint(
  scope: MobileCaptureScope,
  options: Omit<CapturedSourceOptions, "configuration" | "createDriver">,
  check: () => void,
  transport: ReplicaInvoke = invoke
) {
  const frozen = structuredClone(scope);
  let closed = false;
  const active = () => {
    if (closed) throw new Error("REPLICA_CLOSED: 复制端点已关闭");
    check();
  };
  const capture = await createMobileCapturePlanner(frozen, options, active, transport);
  const endpoint = new PlannedReplicaEndpoint(
    {
      check: active,
      createDriver: image => capture.runtime.open(image),
      allocators: frozen.configuration.tables,
      async committed(input) {
        await capture.planner.advance(input);
      },
      async prepare(advance) {
        for (let page = 0; page < 32; page++) {
          active();
          const result = await capture.planner.convert();
          active();
          if (result.status === "committed" && result.continuation) advance(result.continuation);
          if (result.status === "idle" || (result.status === "committed" && !result.pending))
            return;
        }
        throw new Error("REPLICA_CAPTURE_PENDING: 本机队列仍在整理，稍后继续");
      },
      async request(input) {
        active();
        const request = { ...input };
        delete request.crashBeforeCommit;
        const result = await trackLibraryRequest(
          transport<unknown>("replica_endpoint", { payload: { scope: frozen, request } }),
          "replica_endpoint"
        );
        active();
        return result;
      },
    },
    {
      source: frozen.configuration.sourceId,
      epoch: frozen.configuration.epoch,
      actor: frozen.configuration.actor,
    },
    options.policies,
    options.codecs,
    options.storeOptions
  );
  try {
    await endpoint.initialize();
  } catch (error) {
    closed = true;
    await endpoint.close();
    await capture.planner.close();
    throw error;
  }
  return {
    endpoint,
    get diagnostics() {
      return { receive: endpoint.diagnostics, capture: capture.planner.diagnostics };
    },
    async close() {
      closed = true;
      await endpoint.close();
      await capture.planner.close();
    },
  };
}
