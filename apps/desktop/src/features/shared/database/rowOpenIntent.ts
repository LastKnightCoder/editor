/**
 * 跳转到目标数据库时要打开的行。
 * 按 `${scope}:${target}:${tableId}` 绑定目标页面/归属，避免当前页已挂载的同表内嵌实例提前抢走意图。
 */
const intents = new Map<string, string>();
const listeners = new Map<string, Set<(rowId: string) => void>>();
const keyOf = (scope: string, tableId: number, target = "table") => `${scope}:${target}:${tableId}`;

export function queueRowOpenIntent(scope: string, tableId: number, rowId: string, target?: string) {
  const key = keyOf(scope, tableId, target);
  const mounted = listeners.get(key);
  if (mounted?.size) {
    for (const listener of mounted) listener(rowId);
    return;
  }
  intents.set(key, rowId);
}

export function takeRowOpenIntent(
  scope: string,
  tableId: number | undefined,
  target?: string
): string | undefined {
  if (tableId === undefined) return undefined;
  const key = keyOf(scope, tableId, target);
  const rowId = intents.get(key);
  intents.delete(key);
  return rowId;
}

export function subscribeRowOpenIntent(
  scope: string,
  tableId: number,
  listener: (rowId: string) => void,
  target?: string
) {
  const key = keyOf(scope, tableId, target);
  const set = listeners.get(key) ?? new Set();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(key);
  };
}
