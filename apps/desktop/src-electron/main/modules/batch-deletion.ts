import type { CommandContext } from "@tau/rpc";
import {
  BATCH_DELETE_PROGRESS,
  type BatchDeleteExecutionResult,
} from "../../../shared/batch-deletion";

/** 单项自行提交事务；通知故障不能把已提交的数据误报为删除失败。 */
export function executeBatchDeletion<T>(
  targets: readonly T[],
  operationId: string,
  context: CommandContext,
  identify: (target: T) => { id: string | number; title: string },
  remove: (target: T) => void
): BatchDeleteExecutionResult {
  const result: BatchDeleteExecutionResult = { succeededCount: 0, failed: [] };
  for (const [index, target] of targets.entries()) {
    try {
      remove(target);
      result.succeededCount++;
    } catch (error) {
      result.failed.push({
        ...identify(target),
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      context.broadcastAll(BATCH_DELETE_PROGRESS, {
        operationId,
        done: index + 1,
        total: targets.length,
      });
    } catch (error) {
      console.warn("[batch-delete] 进度通知失败", error);
    }
  }
  return result;
}
