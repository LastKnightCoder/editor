export interface DocumentDrainScope {
  signal?: AbortSignal;
  databaseName?: string;
  windowId?: number;
  /** 覆盖安装期间旧正文视图保持冻结，直到会话被释放。 */
  replace?: boolean;
  reason: "window-close" | "database-change" | "database-sync" | "quit";
}
export interface DocumentDrain {
  commit(): void;
  rollback(): void;
}
interface Provider {
  priority?: number;
  has(scope: DocumentDrainScope): boolean;
  prepare(scope: DocumentDrainScope): Promise<DocumentDrain>;
  preserve?(scope: DocumentDrainScope): void;
}
const providers = new Set<Provider>();
export function registerDurableDocuments(provider: Provider): () => void {
  providers.add(provider);
  return () => providers.delete(provider);
}
export function hasDurableDocuments(scope: DocumentDrainScope): boolean {
  return [...providers].some(provider => provider.has(scope));
}

/** 强制退出只保全恢复材料，不确认主库投影，也不清理失败的草稿。 */
export function preserveDurableDocuments(scope: DocumentDrainScope): void {
  for (const provider of providers) {
    try {
      provider.preserve?.(scope);
    } catch (error) {
      console.error("[document-exit] 恢复检查点未能补存，保留已有日志与草稿", error);
    }
  }
}

function prepareProvider(provider: Provider, scope: DocumentDrainScope): Promise<DocumentDrain> {
  scope.signal?.throwIfAborted();
  const task = provider.prepare(scope);
  const signal = scope.signal;
  if (!signal) return task;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    task.then(
      drain => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) {
          try {
            drain.rollback();
          } catch (error) {
            console.error("[document-exit] 迟到的保存屏障回滚失败", error);
          }
          reject(signal.reason);
        } else resolve(drain);
      },
      error => {
        signal.removeEventListener("abort", abort);
        reject(error);
      }
    );
    if (signal.aborted) abort();
  });
}
export async function prepareDurableDocuments(scope: DocumentDrainScope): Promise<DocumentDrain> {
  const drains: DocumentDrain[] = [];
  try {
    for (const provider of [...providers].sort(
      (left, right) => (left.priority ?? 0) - (right.priority ?? 0)
    ))
      drains.push(await prepareProvider(provider, scope));
    scope.signal?.throwIfAborted();
  } catch (error) {
    for (const drain of drains.reverse()) {
      try {
        drain.rollback();
      } catch (rollbackError) {
        console.error("[document-exit] 保存屏障回滚失败，继续恢复其他文档", rollbackError);
      }
    }
    throw error;
  }
  return {
    commit: () => drains.forEach(drain => drain.commit()),
    rollback: () => drains.reverse().forEach(drain => drain.rollback()),
  };
}
export async function withDurableDocuments<T>(
  scope: DocumentDrainScope,
  action: () => Promise<T>
): Promise<T> {
  const drain = await prepareDurableDocuments(scope);
  try {
    const result = await action();
    drain.commit();
    return result;
  } catch (error) {
    drain.rollback();
    throw error;
  }
}
