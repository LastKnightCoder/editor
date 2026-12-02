import { createMobileReplicaWorker } from "../../src/services/replica-worker/endpoint";
import type { WorkerReplicaOptions } from "../../src/services/replica-worker/protocol";
import type { MobileCaptureScope, ReplicaInvoke } from "../../src/services/replica-capture";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import { HttpReplicaProvider } from "@tau/database-replication/http-provider";
import {
  prepareContentHistoryWithAccess,
  type HistoryPreparationHead,
  type HistoryPreparationState,
} from "../../src/services/content-history-preparation";

export interface BusinessBrowserFixture {
  scope: MobileCaptureScope;
  options: WorkerReplicaOptions;
  relayToken: string;
}
let session: Awaited<ReturnType<typeof createMobileReplicaWorker>> | undefined;
let sync: AutomaticReplicaSync | undefined;
let fault: "late" | "lost" | "crash" | undefined;
let faults = 0;
let closed = false;
let notices = 0;
let historyScope: MobileCaptureScope | undefined,
  historyAfter = 0;
let historyTask: Promise<void> | undefined;
let historyPrepared = 0;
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
function prepareHistoryPage() {
  if (!historyScope) return Promise.resolve();
  if (historyTask) return historyTask;
  const scope = historyScope;
  const check = () => {
    if (closed || historyScope !== scope) throw new Error("history fixture scope changed");
  };
  historyTask = (async () => {
    check();
    const page = await native<{ contentIds: number[]; after: number; hasMore: boolean }>({
      action: "preparationPage",
      payload: {
        expectedDatabaseName: scope.database,
        expectedGeneration: scope.configuration.generation,
        after: historyAfter,
        limit: 4,
        pendingOnly: true,
      },
    });
    check();
    for (const id of page.contentIds) {
      const current = await native<{
        detail: HistoryPreparationHead;
        state: HistoryPreparationState | null;
      }>({ action: "readContent", id });
      check();
      const result = await prepareContentHistoryWithAccess(
        current.detail,
        { database: scope.database, generation: scope.configuration.generation },
        {
          readState: async () => current.state,
          readCache: id => native({ action: "readHistoryCache", id }),
          prepare: payload => native({ action: "prepareHistory", payload }),
          readResources: resourceScope =>
            native({ action: "readHistoryResources", scope: resourceScope }),
          commitResources: request => native({ action: "commitHistoryResources", request }),
          check,
        }
      );
      check();
      if (result.phase === "migration-required")
        throw new Error("history capture coverage is incomplete");
      if (result.prepared) historyPrepared++;
    }
    historyAfter = page.hasMore ? page.after : 0;
  })().finally(() => {
    historyTask = undefined;
  });
  return historyTask;
}
const transport: ReplicaInvoke = async <T>(
  command: string,
  args: { payload: unknown }
): Promise<T> => {
  const value = args.payload as Record<string, unknown>;
  if (command === "replica_capture_observe") await prepareHistoryPage();
  if (command === "replica_endpoint") {
    const request = value.request as { command: string };
    const mode = request.command === "commit" ? fault : undefined;
    if (mode) {
      fault = undefined;
      faults++;
    }
    if (mode === "late")
      await native({
        action: "business",
        kind: "statement",
        sql: "UPDATE todo_item SET sort_index=sort_index+1 WHERE title LIKE '手机父任务 %'",
      });
    const result = await native<T>({
      action: "endpoint",
      payload: args.payload,
      crashAfter: mode === "crash",
    });
    if (mode === "lost") throw new Error("business receive acknowledgement lost");
    return result;
  }
  const names: Record<string, string> = {
    replica_capture_observe: "observe",
    replica_capture_snapshot: "snapshot",
    replica_capture_inverse: "inverse",
    replica_capture_tail: "tail",
    replica_capture_commit: "convert",
  };
  const action = names[command];
  if (!action) throw new Error("unexpected business capture command");
  return native<T>(
    action === "tail"
      ? { action, request: value }
      : action === "snapshot"
        ? { action }
        : { action, ...(action === "observe" ? { scope: value } : value) }
  );
};
const mobileBusiness = {
  async open(fixture: BusinessBrowserFixture) {
    historyScope =
      fixture.options.projections?.includes("content") &&
      fixture.options.policies.content_history_versions?.scope !== "local"
        ? structuredClone(fixture.scope)
        : undefined;
    session = await createMobileReplicaWorker(
      fixture.scope,
      fixture.options,
      () => {
        if (closed) throw new Error("business browser closed");
      },
      transport
    );
    session.endpoint.onCommitted(() => {
      notices++;
    });
    sync = new AutomaticReplicaSync(
      session.endpoint,
      new HttpReplicaProvider(location.origin, fixture.relayToken),
      1,
      600000
    );
    await sync.start();
  },
  async flush() {
    if (!sync) throw new Error("business sync absent");
    await sync.flush();
  },
  async rows(sql: string) {
    if (!session) throw new Error("business session absent");
    return session.endpoint.rows(sql);
  },
  arm(mode: typeof fault) {
    fault = mode;
  },
  async diagnostics() {
    return {
      worker: await session?.diagnostics(),
      faults,
      notices,
      status: sync?.status,
      historyPrepared,
    };
  },
  async close() {
    closed = true;
    await sync?.stop();
    await session?.close();
  },
};
declare global {
  interface Window {
    mobileBusiness: typeof mobileBusiness;
  }
}
window.mobileBusiness = mobileBusiness;
