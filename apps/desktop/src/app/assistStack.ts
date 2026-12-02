/**
 * 右栏历史栈的纯状态转换：栈顶是当前视图，其下是被盖住、可以返回的视图。
 * 页面对话占位（PAGE_CHAT_ENTRY）代表打开右栏前页面自带的对话栏：只作返回目标，永不显示在栈顶。
 */

export const PAGE_CHAT_ENTRY = "page-chat";

export interface AssistEntryInput {
  view: string;
  /** 视图的打开参数：被盖住后卸载再回来时据此重建（网页地址、卡片 id、插件目标） */
  params?: unknown;
  /** 返回按钮上的名字；缺省用视图登记的 label */
  label?: string;
}

export interface AssistEntry extends AssistEntryInput {
  key: number;
  /** 打开方原地替换参数时递增（网页内再开链接），视图据此重新加载；视图回写参数不递增 */
  revision: number;
}

/** 栈顶的页面对话占位不可见，一并放下 */
export function trimTop(stack: readonly AssistEntry[]): readonly AssistEntry[] {
  let end = stack.length;
  while (end > 0 && stack[end - 1].view === PAGE_CHAT_ENTRY) end--;
  return end === stack.length ? stack : stack.slice(0, end);
}

/**
 * 依次压入 entries：要压入的视图与栈顶相同且不可叠放时原地替换参数（保留身份与挂载）。
 */
export function pushEntries(
  stack: readonly AssistEntry[],
  entries: readonly AssistEntryInput[],
  options: { stackable(view: string): boolean; nextKey(): number }
): readonly AssistEntry[] {
  const next = [...stack];
  for (const entry of entries) {
    const top = next.at(-1);
    if (top && top.view === entry.view && !options.stackable(entry.view))
      next[next.length - 1] = { ...top, ...entry, revision: top.revision + 1 };
    else next.push({ ...entry, key: options.nextKey(), revision: 0 });
  }
  return trimTop(next);
}

/** 返回到 key 那一项；目标是页面对话占位时连它一起放下，把位置交还页面 */
export function backTo(stack: readonly AssistEntry[], key: number): readonly AssistEntry[] {
  const index = stack.findIndex(entry => entry.key === key);
  if (index < 0) return stack;
  return trimTop(stack.slice(0, stack[index].view === PAGE_CHAT_ENTRY ? index : index + 1));
}

export interface CoveredLimit {
  /** 同类视图被盖住时最多保留几个挂载 */
  live: number;
  /** 被盖住超过这么久就卸载 */
  idleMs: number;
}

/**
 * 被盖住的视图里该卸载（休眠）哪些：盖住超时的，以及超出同类保留数时盖得最久的。
 * 只返回新增的休眠项；休眠是粘性的，由调用方在视图回到栈顶或离开栈时解除。
 */
export function selectDormant(
  stack: readonly AssistEntry[],
  coveredSince: ReadonlyMap<number, number>,
  dormant: ReadonlySet<number>,
  now: number,
  limitOf: (view: string) => CoveredLimit | undefined
): number[] {
  const added: number[] = [];
  const liveByView = new Map<string, { live: number; covered: { key: number; since: number }[] }>();
  for (const entry of stack.slice(0, -1)) {
    const limit = limitOf(entry.view);
    const since = coveredSince.get(entry.key);
    if (!limit || since === undefined || dormant.has(entry.key)) continue;
    if (now - since >= limit.idleMs) {
      added.push(entry.key);
      continue;
    }
    const group = liveByView.get(entry.view) ?? { live: limit.live, covered: [] };
    group.covered.push({ key: entry.key, since });
    liveByView.set(entry.view, group);
  }
  for (const { live, covered } of liveByView.values()) {
    if (covered.length <= live) continue;
    const oldestFirst = covered.sort((a, b) => a.since - b.since);
    added.push(...oldestFirst.slice(0, covered.length - live).map(item => item.key));
  }
  return added;
}

/** 下一次可能有视图超时的时刻；没有则 undefined */
export function nextDormancyAt(
  stack: readonly AssistEntry[],
  coveredSince: ReadonlyMap<number, number>,
  dormant: ReadonlySet<number>,
  limitOf: (view: string) => CoveredLimit | undefined
): number | undefined {
  let at: number | undefined;
  for (const entry of stack.slice(0, -1)) {
    const limit = limitOf(entry.view);
    const since = coveredSince.get(entry.key);
    if (!limit || since === undefined || dormant.has(entry.key)) continue;
    at = Math.min(at ?? Infinity, since + limit.idleMs);
  }
  return at;
}
