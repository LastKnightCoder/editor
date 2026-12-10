import { on, off } from "@/electron";
import { BATCH_DELETE_PROGRESS, type BatchDeleteProgress } from "../../shared/batch-deletion";

export async function withBatchDeleteProgress<T>(
  execute: (operationId: string) => Promise<T>,
  onProgress: (done: number, total: number) => void
): Promise<T> {
  const operationId = crypto.randomUUID();
  const listener = (_event: unknown, progress: BatchDeleteProgress) => {
    if (progress.operationId === operationId) onProgress(progress.done, progress.total);
  };
  on(BATCH_DELETE_PROGRESS, listener);
  try {
    return await execute(operationId);
  } finally {
    off(BATCH_DELETE_PROGRESS, listener);
  }
}
