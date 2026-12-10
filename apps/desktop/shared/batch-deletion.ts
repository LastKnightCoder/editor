export const BATCH_DELETE_PROGRESS = "batch-delete:progress";

export interface BatchDeleteProgress {
  operationId: string;
  done: number;
  total: number;
}

export interface BatchDeleteFailure {
  id: string | number;
  title: string;
  reason: string;
}

export interface BatchDeleteExecutionResult {
  succeededCount: number;
  failed: BatchDeleteFailure[];
}
