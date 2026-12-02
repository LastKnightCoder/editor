// @vitest-environment node
import { expect, it } from "vitest";
import type { AppFeedbackMineItem, AppFeedbackReply } from "@/types/app-feedback";
import {
  applyOwnReply,
  DONE_QUIET_MS,
  EMPTY_INBOX,
  isUnread,
  mergeInbox,
  markSeen,
  readInbox,
  snapshotOf,
  pullInbox,
  shouldPoll,
  type InboxState,
} from "../app-feedback-inbox";

const at = (minutes: number) => `2026-11-20T00:${String(minutes).padStart(2, "0")}:00.000Z`;

const reply = (
  id: string,
  author: AppFeedbackReply["author"],
  createdAt: string
): AppFeedbackReply => ({
  id,
  author,
  body: `正文 ${id}`,
  requests: [],
  attachments: [],
  createdAt,
});

const item = (id: string, patch: Partial<AppFeedbackMineItem> = {}): AppFeedbackMineItem => ({
  id,
  kind: "bug",
  message: `反馈 ${id}`,
  imageCount: 0,
  status: "received",
  replies: [],
  createdAt: at(0),
  publicUpdatedAt: at(0),
  ...patch,
});

it("首次全量把历史回复当作已读起点不提醒，之后增量里的开发者回复与状态变化才提醒", () => {
  const first = mergeInbox(
    EMPTY_INBOX,
    [item("a", { replies: [reply("r1", "staff", at(5))], publicUpdatedAt: at(5) })],
    at(6),
    Date.parse(at(6))
  );
  expect(first.notices).toEqual([]);
  expect(isUnread(first.state, first.state.items[0])).toBe(false);

  const replied = mergeInbox(
    first.state,
    [
      item("a", {
        replies: [reply("r1", "staff", at(5)), reply("r2", "staff", at(8))],
        publicUpdatedAt: at(8),
      }),
    ],
    at(9),
    Date.parse(at(9))
  );
  expect(replied.notices).toEqual([{ feedbackId: "a", kind: "reply", message: "反馈 a" }]);
  expect(isUnread(replied.state, replied.state.items[0])).toBe(true);

  const waiting = mergeInbox(
    replied.state,
    [
      item("a", {
        status: "waiting_user",
        replies: [
          reply("r1", "staff", at(5)),
          reply("r2", "staff", at(8)),
          reply("r3", "staff", at(12)),
        ],
        publicUpdatedAt: at(12),
      }),
    ],
    at(13),
    Date.parse(at(13))
  );
  expect(waiting.notices).toEqual([{ feedbackId: "a", kind: "waiting_user", message: "反馈 a" }]);
  // 原样重拉同一页不会重复提醒
  expect(
    mergeInbox(waiting.state, [waiting.state.items[0]], at(14), Date.parse(at(14))).notices
  ).toEqual([]);
});

it("带 since 的一页拉满时立即续拉，游标先取最后一条的 publicUpdatedAt，最后落在 serverTime", async () => {
  const full = Array.from({ length: 50 }, (_, index) =>
    item(`f${index}`, { publicUpdatedAt: at(10 + index) })
  );
  const asked: (string | null)[] = [];
  const pages = [
    { items: full, serverTime: "server-1" },
    { items: [item("last", { publicUpdatedAt: at(70) })], serverTime: "server-2" },
  ];
  const start: InboxState = { ...EMPTY_INBOX, since: "cursor", lastSyncedAt: 1 };
  const pulled = await pullInbox(
    start,
    async since => {
      asked.push(since);
      return pages[asked.length - 1] ?? null;
    },
    100
  );
  expect(asked).toEqual(["cursor", full[49].publicUpdatedAt]);
  expect(pulled).toMatchObject({ complete: true });
  expect(pulled.state.since).toBe("server-2");
  expect(pulled.state.lastSyncedAt).toBe(100);
  expect(pulled.state.items.map(entry => entry.id)).toContain("last");

  // 不带 since 的首次全量只有一页：最新的若干条即全部，不续拉更早的
  const initial = await pullInbox(EMPTY_INBOX, async () => pages[0], 100);
  expect(initial.state.items).toHaveLength(50);
});

it("中途失败保留已合并的页，游标停在最后一条已并入的条目上，轮询时钟不动；首页就失败原样返回", async () => {
  const start: InboxState = { ...EMPTY_INBOX, since: "cursor", lastSyncedAt: 7 };
  const full = Array.from({ length: 50 }, (_, index) =>
    item(`f${index}`, { publicUpdatedAt: at(index) })
  );
  const pulled = await pullInbox(
    start,
    async since => (since === "cursor" ? { items: full, serverTime: "server-1" } : null),
    100
  );
  expect(pulled.complete).toBe(false);
  expect(pulled.state.items).toHaveLength(50);
  expect(pulled.state.lastSyncedAt).toBe(7);
  // 下一页从最后一条之后继续，而不是 serverTime
  expect(pulled.state.since).toBe(full[49].publicUpdatedAt);

  const untouched = await pullInbox(start, async () => null, 100);
  expect(untouched.state).toBe(start);
});

it("后到的旧版本不回退已并入的条目，也不产生提醒", () => {
  const newer = item("a", { status: "done", publicUpdatedAt: at(10) });
  const state = mergeInbox(EMPTY_INBOX, [newer], "server-1", 1, false).state;
  const stale = item("a", { status: "received", publicUpdatedAt: at(4) });
  const merged = mergeInbox(state, [stale], "server-2", 2, false);
  expect(merged.state.items[0]).toEqual(newer);
  expect(merged.notices).toEqual([]);
});

it("本机新提交在首次入箱前收到开发者回复时仍提醒，历史恢复保持已读", () => {
  const waiting = item("new", {
    status: "waiting_user",
    replies: [reply("staff", "staff", at(5))],
    publicUpdatedAt: at(5),
  });
  for (const since of [null, at(1)]) {
    const result = mergeInbox({ ...EMPTY_INBOX, since, known: [waiting.id] }, [waiting], at(6), 1);
    expect(isUnread(result.state, waiting)).toBe(true);
    expect(result.notices).toEqual([
      { feedbackId: waiting.id, kind: "waiting_user", message: waiting.message },
    ]);
  }
  const history = mergeInbox(EMPTY_INBOX, [waiting], at(6), 1);
  expect(isUnread(history.state, waiting)).toBe(false);
  expect(history.notices).toEqual([]);
});

it("轮询找回自己的回复不标未读，也不抹掉尚未查看的开发者回复", () => {
  const original = item("a");
  const start = mergeInbox(EMPTY_INBOX, [original], at(1), 1).state;
  const own = item("a", {
    replies: [reply("own", "user", at(5))],
    publicUpdatedAt: at(5),
  });
  const recovered = mergeInbox(start, [own], at(6), 2);
  expect(isUnread(recovered.state, own)).toBe(false);
  expect(recovered.notices).toEqual([]);

  const staff = item("a", {
    replies: [reply("staff", "staff", at(3))],
    publicUpdatedAt: at(3),
  });
  const unread = mergeInbox(start, [staff], at(4), 2).state;
  const supplemented = { ...own, replies: [...staff.replies, ...own.replies] };
  const stillUnread = mergeInbox(unread, [supplemented], at(6), 3);
  expect(isUnread(stillUnread.state, supplemented)).toBe(true);
});

it("回复成功后并入条目：清掉待确认的提交、不算未读、拉取游标与轮询时钟不动", () => {
  const start: InboxState = { ...EMPTY_INBOX, since: "cursor", known: ["a"], lastSyncedAt: 1 };
  const next = applyOwnReply(
    start,
    item("a", { replies: [reply("r1", "user", at(3))], publicUpdatedAt: at(3) }),
    5
  );
  expect(next.known).toEqual([]);
  expect(next.since).toBe("cursor");
  expect(next.lastSyncedAt).toBe(1);
  expect(isUnread(next, next.items[0])).toBe(false);
});

it("还有未结束的反馈、刚提交未出现的反馈或已处理未满 30 天时才轮询", () => {
  const base = Date.parse(at(0));
  expect(shouldPoll({ ...EMPTY_INBOX, known: ["pending"] }, base)).toBe(true);
  expect(shouldPoll({ ...EMPTY_INBOX, items: [item("a")] }, base)).toBe(true);
  expect(
    shouldPoll({ ...EMPTY_INBOX, items: [item("a", { status: "done" })] }, base + DONE_QUIET_MS - 1)
  ).toBe(true);
  expect(
    shouldPoll({ ...EMPTY_INBOX, items: [item("a", { status: "done" })] }, base + DONE_QUIET_MS)
  ).toBe(false);
  expect(shouldPoll(EMPTY_INBOX, base)).toBe(false);
});

it("旧缓存保留条目与已读基线，标已读的快照版本前进但同步时间不变", () => {
  const entry = item("a", { publicUpdatedAt: at(5) });
  const loaded = readInbox({ items: [entry], seen: { a: at(0) }, since: at(6), lastSyncedAt: 10 });
  const before = snapshotOf(loaded);
  const after = snapshotOf(markSeen(loaded, entry));
  expect(before.items[0].unread).toBe(true);
  expect(after.items[0].unread).toBe(false);
  expect(after.revision).toBeGreaterThan(before.revision);
  expect(after.lastSyncedAt).toBe(before.lastSyncedAt);
  expect(readInbox(JSON.parse(JSON.stringify(loaded)))).toEqual(loaded);
});
