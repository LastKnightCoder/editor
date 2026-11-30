import {
  APP_FEEDBACK_LIMITS,
  type AppFeedbackInboxSnapshot,
  type AppFeedbackMineItem,
  type AppFeedbackNotice,
} from "@/types/app-feedback";

/**
 * 「我的反馈」本地缓存的纯逻辑：合并服务端增量、判定是否需要轮询、计算未读与提醒。
 * 文件读写、网络与通知由调用方注入（electron-free，便于单测）。
 */

/** 已处理超过这么久且再无变化的反馈不再触发轮询 */
export const DONE_QUIET_MS = 30 * 24 * 3600_000;
export const POLL_INTERVAL_MS = 6 * 3600_000;

export interface InboxState {
  revision: number;
  /** 下次增量拉取的 since；null 表示从未全量拉过 */
  since: string | null;
  /** 本机提交过但还没在服务端列表里出现过的反馈 */
  known: string[];
  items: AppFeedbackMineItem[];
  /** 反馈 ID → 用户最后看过的 publicUpdatedAt */
  seen: Record<string, string>;
  lastSyncedAt: number | null;
}

export const EMPTY_INBOX: InboxState = {
  revision: 0,
  since: null,
  known: [],
  items: [],
  seen: {},
  lastSyncedAt: null,
};

export function readInbox(value: unknown): InboxState {
  if (!value || typeof value !== "object") return EMPTY_INBOX;
  const raw = value as Partial<InboxState>;
  return {
    revision:
      typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0
        ? raw.revision
        : 0,
    since: typeof raw.since === "string" ? raw.since : null,
    known: Array.isArray(raw.known) ? raw.known.filter(id => typeof id === "string") : [],
    items: Array.isArray(raw.items) ? raw.items : [],
    seen: raw.seen && typeof raw.seen === "object" ? raw.seen : {},
    lastSyncedAt: typeof raw.lastSyncedAt === "number" ? raw.lastSyncedAt : null,
  };
}

/** 未读：有晚于上次查看的可见变化。用户自己回复时会同步把 seen 推到最新，不会误标 */
export function isUnread(state: InboxState, item: AppFeedbackMineItem) {
  const seen = state.seen[item.id];
  return seen !== undefined && seen < item.publicUpdatedAt;
}

/** 标为已读；用户自己回复后也调用，自己的回复不算未读 */
export function markSeen(state: InboxState, item: AppFeedbackMineItem): InboxState {
  return {
    ...state,
    revision: state.revision + 1,
    seen: { ...state.seen, [item.id]: item.publicUpdatedAt },
  };
}

/** 只在还有可能收到回复时轮询：刚提交、未结束，或已处理未满 30 天 */
export function shouldPoll(state: InboxState, now: number) {
  if (state.known.length) return true;
  return state.items.some(
    item => item.status !== "done" || now - Date.parse(item.publicUpdatedAt) < DONE_QUIET_MS
  );
}

export function isPollDue(state: InboxState, now: number) {
  return (
    shouldPoll(state, now) &&
    (state.lastSyncedAt === null || now - state.lastSyncedAt >= POLL_INTERVAL_MS)
  );
}

/** 合并服务端返回的条目（整条替换），返回新状态与需要提醒的变化 */
export function mergeInbox(
  state: InboxState,
  incoming: AppFeedbackMineItem[],
  serverTime: string,
  now: number,
  /** 首次全量拉取时不提醒历史变化 */
  initial = state.since === null
): { state: InboxState; notices: AppFeedbackNotice[] } {
  const previous = new Map(state.items.map(item => [item.id, item]));
  const seen = { ...state.seen };
  const notices: AppFeedbackNotice[] = [];
  for (const item of incoming) {
    const before = previous.get(item.id);
    // 后到的旧版本不回退：并发拉取时较晚返回的那一份可能落后于已并入的
    if (before && before.publicUpdatedAt > item.publicUpdatedAt) continue;
    previous.set(item.id, item);
    const history = initial && !state.known.includes(item.id);
    if (!before) seen[item.id] ??= history ? item.publicUpdatedAt : item.createdAt;
    if (history || before?.publicUpdatedAt === item.publicUpdatedAt) continue;
    const staffBefore = before?.replies.filter(reply => reply.author === "staff").length ?? 0;
    const staffNow = item.replies.filter(reply => reply.author === "staff").length;
    const statusChanged = (before?.status ?? "received") !== item.status;
    const usersBefore = before?.replies.filter(reply => reply.author === "user").length ?? 0;
    const users = item.replies.filter(reply => reply.author === "user");
    const ownUpdate =
      users.length > usersBefore &&
      users.at(-1)?.createdAt === item.publicUpdatedAt &&
      staffNow === staffBefore &&
      (!statusChanged ||
        (item.status === "received" &&
          (before?.status === "waiting_user" || before?.status === "done")));
    // 回执丢失后由轮询找回的用户回复不制造未读，已有的开发者未读仍保留。
    if (ownUpdate && (!before || !isUnread(state, before))) seen[item.id] = item.publicUpdatedAt;
    if (statusChanged && (item.status === "waiting_user" || item.status === "done"))
      notices.push({ feedbackId: item.id, kind: item.status, message: item.message });
    else if (staffNow > staffBefore)
      notices.push({ feedbackId: item.id, kind: "reply", message: item.message });
  }
  const items = [...previous.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const listed = new Set(items.map(item => item.id));
  return {
    state: {
      ...state,
      revision: state.revision + 1,
      items,
      seen,
      known: state.known.filter(id => !listed.has(id)),
      since: serverTime,
      lastSyncedAt: now,
    },
    notices,
  };
}

export function snapshotOf(state: InboxState): AppFeedbackInboxSnapshot {
  return {
    revision: state.revision,
    items: state.items.map(item => ({ ...item, unread: isUnread(state, item) })),
    lastSyncedAt: state.lastSyncedAt,
  };
}

export interface InboxPage {
  items: AppFeedbackMineItem[];
  serverTime: string;
}

/**
 * 拉取并合并：带 since 的一页拉满时以最后一条的 publicUpdatedAt 立即续拉。
 * 任一页失败即停并保留已合并的页，但轮询时钟不动，下次到点会重试。
 */
export async function pullInbox(
  state: InboxState,
  fetchPage: (since: string | null) => Promise<InboxPage | null>,
  now: number
): Promise<{ state: InboxState; notices: AppFeedbackNotice[]; complete: boolean }> {
  let current = state;
  const notices: AppFeedbackNotice[] = [];
  for (let since = state.since, initial = since === null; ; initial = false) {
    const page = await fetchPage(since);
    if (!page)
      return {
        // 首页就失败时原样返回，调用方据此判断没有变化；否则游标停在最后一条已并入的条目上，
        // 失败那页之后的变更下次从这里继续，不会因为落在 serverTime 之前被跳过
        state: current === state ? state : { ...current, since, lastSyncedAt: state.lastSyncedAt },
        notices,
        complete: false,
      };
    const merged = mergeInbox(current, page.items, page.serverTime, now, initial);
    current = merged.state;
    notices.push(...merged.notices);
    if (initial || page.items.length < APP_FEEDBACK_LIMITS.inboxItems) break;
    since = page.items[page.items.length - 1].publicUpdatedAt;
  }
  return { state: current, notices, complete: true };
}

/** 回复成功后并入服务端返回的条目并标为已读：自己的回复不算未读，也不改变拉取游标与轮询时钟 */
export function applyOwnReply(state: InboxState, item: AppFeedbackMineItem, now: number) {
  const merged = mergeInbox(state, [item], state.since ?? "", now, false).state;
  const latest = merged.items.find(entry => entry.id === item.id) ?? item;
  return markSeen({ ...merged, since: state.since, lastSyncedAt: state.lastSyncedAt }, latest);
}
