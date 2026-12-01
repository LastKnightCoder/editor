/**
 * 跳转到目标数据库时要打开的行。目标页新挂载时取走一次；
 * 目标页已经打开（页面实例被复用）时，由已挂载的实例经订阅直接取走。
 */
const intents = new Map<string, string>();
const listeners = new Map<string, Set<(rowId: string) => void>>();
const keyOf = (scope: string, tableId: number) => `${scope}:${tableId}`;

export function queueRowOpenIntent(scope: string, tableId: number, rowId: string) {
  const key = keyOf(scope, tableId);
  const mounted = listeners.get(key);
  if (mounted?.size) {
    for (const listener of mounted) listener(rowId);
    return;
  }
  intents.set(key, rowId);
}

export function takeRowOpenIntent(scope: string, tableId: number | undefined): string | undefined {
  if (tableId === undefined) return undefined;
  const key = keyOf(scope, tableId);
  const rowId = intents.get(key);
  intents.delete(key);
  return rowId;
}

export function subscribeRowOpenIntent(
  scope: string,
  tableId: number,
  listener: (rowId: string) => void
) {
  const key = keyOf(scope, tableId);
  const set = listeners.get(key) ?? new Set();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(key);
  };
}
