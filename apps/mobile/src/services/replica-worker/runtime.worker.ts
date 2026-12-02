import { mobileReplicaCodecs } from "../replica-codecs";
import { calendarRecordProjection } from "@tau/database-replication/main/calendar-record-projection";
import { mobileContentReplicaProjection } from "../replica-content-projection";
import { flashcardReplicaProjection } from "@tau/database-replication/main/flashcard-projection";
import { createContentPublicationPolicy } from "@tau/database-replication/main/content-publication";
import type { LogicalRow } from "@tau/db-schema/replication";
import { createMobileReplicaEndpoint } from "../replica-endpoint";
import type { ReplicaInvoke } from "../replica-capture";
import type { WorkerNativeReply, WorkerReplicaCall, WorkerReplicaReply } from "./protocol";

let endpoint: Awaited<ReturnType<typeof createMobileReplicaEndpoint>> | undefined;
let queue: Promise<unknown> = Promise.resolve();
let nativeId = 0,
  streamId = 0;
const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
const streams = new Map<number, AsyncIterator<readonly LogicalRow[], undefined>>();
const post = (message: WorkerReplicaReply) => self.postMessage(message);
const transport: ReplicaInvoke = <T>(command: string, args: { payload: unknown }) =>
  new Promise<T>((resolve, reject) => {
    if (pending.size >= 64) {
      reject(new Error("REPLICA_CAPACITY: 在途原生请求超过预算"));
      return;
    }
    const id = ++nativeId;
    pending.set(id, { resolve: value => resolve(value as T), reject });
    try {
      post({ type: "native", id, command, args });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
async function call(request: WorkerReplicaCall): Promise<unknown> {
  if (request.method === "open") {
    if (endpoint) throw new Error("REPLICA_OPEN: 工作线程已经持有资料库");
    if (typeof document !== "undefined")
      throw new Error("REPLICA_WORKER_REQUIRED: 规划只能运行于工作线程");
    const { scope, options } = request.input;
    if (
      options.projections?.some(
        name => name !== "calendar-records" && name !== "content" && name !== "flashcards"
      ) ||
      new Set(options.projections).size !== (options.projections?.length ?? 0)
    )
      throw new Error("REPLICA_PROFILE_INVALID: 移动读取投影配置无效");
    const projector = options.projections?.length
      ? (
          db: Parameters<typeof calendarRecordProjection>[0],
          profile: Parameters<typeof calendarRecordProjection>[1]
        ) => {
          const projections =
            options.projections?.map(name =>
              name === "content"
                ? mobileContentReplicaProjection(db, profile)
                : name === "flashcards"
                  ? flashcardReplicaProjection(db, profile)
                  : calendarRecordProjection(db, profile)
            ) ?? [];
          return {
            tables: [...new Set(projections.flatMap(projection => projection.tables))],
            apply(changes: Parameters<ReturnType<typeof calendarRecordProjection>["apply"]>[0]) {
              return [...new Set(projections.flatMap(projection => projection.apply(changes)))];
            },
          };
        }
      : undefined;
    endpoint = await createMobileReplicaEndpoint(
      scope,
      {
        policies: options.policies,
        maxBatches: options.maxBatches,
        maxBytes: options.maxBytes,
        codecs: mobileReplicaCodecs,
        storeOptions: {
          eventWindow: options.eventWindow,
          projector,
          publicationPolicy: options.projections?.includes("content")
            ? createContentPublicationPolicy()
            : undefined,
        },
      },
      () => undefined,
      transport
    );
    endpoint.endpoint.onCommitted(change => post({ type: "committed", change }));
    return { configuration: endpoint.endpoint.configuration, profile: endpoint.endpoint.profile };
  }
  if (!endpoint) throw new Error("REPLICA_CLOSED: 工作线程尚未打开资料库");
  const value = endpoint.endpoint;
  switch (request.method) {
    case "receive":
      return value.receive(request.input);
    case "reconcile":
      return value.reconcile();
    case "frames":
      return value.frames();
    case "framesPage":
      return value.framesPage(request.input);
    case "knownEncodings":
      return value.knownEncodings(request.input);
    case "backlog":
      return value.backlog();
    case "flushPublications":
      return value.flushPublications();
    case "refreshProjections":
      return value.refreshProjections();
    case "diagnostics":
      return endpoint.diagnostics;
    case "rows":
      return value.rows(request.input);
    case "checkpointOpen": {
      if (streams.size >= 4) throw new Error("REPLICA_CAPACITY: 检查点读取超过预算");
      const source = await value.checkpointSource(),
        stream = ++streamId;
      streams.set(stream, source.pages[Symbol.asyncIterator]());
      return { stream, header: source.header, rowCount: source.rowCount };
    }
    case "checkpointNext": {
      const iterator = streams.get(request.input);
      if (!iterator) throw new Error("REPLICA_CHECKPOINT_CLOSED: 检查点读取已经结束");
      const result = await iterator.next();
      if (result.done) streams.delete(request.input);
      return result;
    }
    case "checkpointClose": {
      const iterator = streams.get(request.input);
      streams.delete(request.input);
      await iterator?.return?.();
      return;
    }
  }
}
self.onmessage = ({ data }: MessageEvent<WorkerReplicaCall | WorkerNativeReply>) => {
  if (data.type === "nativeReply") {
    const task = pending.get(data.id);
    if (!task) throw new Error("REPLICA_REPLY_INVALID: 原生回执身份无效");
    pending.delete(data.id);
    if (data.ok) task.resolve(data.value);
    else task.reject(new Error(data.error));
    return;
  }
  queue = queue.then(async () => {
    try {
      post({ type: "reply", id: data.id, ok: true, value: await call(data) });
    } catch (error) {
      post({
        type: "reply",
        id: data.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};
