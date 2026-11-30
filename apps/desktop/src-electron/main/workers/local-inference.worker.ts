import { EmbeddingRuntime } from "../modules/local-inference/runtime";
import type { InferenceReply, InferenceRequest } from "../modules/local-inference/protocol";
import { AsyncLocalStorage } from "node:async_hooks";
import type { PerfTrace } from "../../../shared/perf-diagnostics";

const port = process.parentPort;
if (!port) throw new Error("本地推理必须运行在 utilityProcess 中");
const send = (reply: InferenceReply) => port.postMessage(reply);
const scope = new AsyncLocalStorage<{ id: number; trace?: PerfTrace }>();
const runtime = new EmbeddingRuntime(event => {
  const request = scope.getStore();
  if (!request?.trace) return;
  send({
    kind: "diagnostic",
    id: request.id,
    event: {
      ...event,
      operationId: event.operationId ?? request.trace.operationId,
      context: { ...request.trace.context, ...event.context },
    },
  });
});

port.on("message", ({ data }: { data: InferenceRequest }) =>
  scope.run(data, async () => {
    try {
      if (data.kind === "unload") {
        await runtime.unload();
        send({ kind: "result", id: data.id, result: { kind: "unload" } });
      } else if (data.kind === "embed") {
        const value = await runtime.embed([data.text], data.modelPath, data.devicePolicy);
        send({ kind: "result", id: data.id, result: { kind: "embed", value } });
      } else {
        await runtime.warmup(data.modelPath, data.devicePolicy);
        send({ kind: "result", id: data.id, result: { kind: "warmup", value: runtime.health() } });
      }
    } catch (error) {
      send({
        kind: "error",
        id: data.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  })
);

send({ kind: "ready" });
