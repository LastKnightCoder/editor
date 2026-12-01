/**
 * 跳转到目标数据库时要打开的行。目标页新挂载时取走一次；
 * 目标页已经打开（页面实例被复用）时，由已挂载的实例经订阅直接取走。
 */
const intents = new Map<number, string>();
const listeners = new Map<number, Set<(rowId: string) => void>>();

export function queueRowOpenIntent(tableId: number, rowId: string) {
  const mounted = listeners.get(tableId);
  if (mounted?.size) {
    for (const listener of mounted) listener(rowId);
    return;
  }
  intents.set(tableId, rowId);
}

export function takeRowOpenIntent(tableId: number | undefined): string | undefined {
  if (tableId === undefined) return undefined;
  const rowId = intents.get(tableId);
  intents.delete(tableId);
  return rowId;
}

export function subscribeRowOpenIntent(tableId: number, listener: (rowId: string) => void) {
  const set = listeners.get(tableId) ?? new Set();
  set.add(listener);
  listeners.set(tableId, set);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(tableId);
  };
}
