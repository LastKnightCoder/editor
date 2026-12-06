import { recordPerf } from "../../perf-record";
import type { PerfInput } from "../../../../../shared/perf-diagnostics";

export function suggestionPayloadBytes(values: Iterable<unknown>): number {
  let bytes = 0;
  for (const value of values) if (typeof value === "string") bytes += Buffer.byteLength(value);
  return bytes;
}

export function measureSuggestionStage<T>(
  stage: "create" | "read" | "claim" | "accept",
  values: Record<string, number>,
  run: () => T,
  contentId?: number
): T {
  const started = performance.now();
  const sample = (kind: "stage-start" | "stage", status?: PerfInput["status"]) => {
    const memory = process.memoryUsage();
    recordPerf({
      t: Date.now(),
      kind,
      label: `content.suggestions.${stage}`,
      context: contentId === undefined ? undefined : { contentId },
      status,
      ms: kind === "stage" ? performance.now() - started : undefined,
      values: {
        ...values,
        rssMB: memory.rss / 1024 / 1024,
        usedMB: memory.heapUsed / 1024 / 1024,
        totalMB: memory.heapTotal / 1024 / 1024,
        externalMB: memory.external / 1024 / 1024,
        arrayBuffersMB: memory.arrayBuffers / 1024 / 1024,
      },
    });
  };
  sample("stage-start");
  try {
    const result = run();
    if (result instanceof Promise)
      return result.then(
        value => {
          sample("stage", "ok");
          return value;
        },
        error => {
          sample("stage", "error");
          throw error;
        }
      ) as T;
    sample("stage", "ok");
    return result;
  } catch (error) {
    sample("stage", "error");
    throw error;
  }
}
