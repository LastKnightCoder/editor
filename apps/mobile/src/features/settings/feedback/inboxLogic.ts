// 「我的反馈」的纯派生：开发者请求的附件、列表排序、对话里事件线的还原。

import type {
  AppFeedbackAttachmentKind,
  AppFeedbackPublicStatus,
} from "../../../services/appFeedback";
import type { FeedbackMessageKey } from "./i18n";
import type { InboxItem } from "./inboxStore";

/** 「等待补充」时最后一条开发者回复请求的附件；其余状态为空 */
export function openRequests(item: InboxItem): AppFeedbackAttachmentKind[] {
  if (item.status !== "waiting_user") return [];
  const staff = item.replies.filter(reply => reply.author === "staff");
  return staff[staff.length - 1]?.requests ?? [];
}

const groupRank = (status: AppFeedbackPublicStatus) =>
  status === "waiting_user" ? 0 : status === "done" ? 2 : 1;

/** 待你回复的在前，其后按最近有动态排序 */
export function orderInbox(items: InboxItem[]): InboxItem[] {
  return [...items].sort(
    (a, b) =>
      groupRank(a.status) - groupRank(b.status) ||
      b.publicUpdatedAt.localeCompare(a.publicUpdatedAt)
  );
}

/** 回复之后发生的状态变化：带 requests 的开发者回复即「请求补充」，紧随其后的用户补充让反馈
 *  回到已收到；已处理且最后一条是开发者回复即「已修复并告知」 */
export function eventsAfter(item: InboxItem, index: number): FeedbackMessageKey[] {
  const reply = item.replies[index];
  const previous = item.replies[index - 1];
  const events: FeedbackMessageKey[] = [];
  if (reply.author === "staff" && reply.requests.length) events.push("thread.event.waiting_user");
  if (reply.author === "user" && previous?.author === "staff" && previous.requests.length)
    events.push("thread.event.replied");
  if (item.status === "done" && index === item.replies.length - 1 && reply.author === "staff")
    events.push("thread.event.done");
  return events;
}
