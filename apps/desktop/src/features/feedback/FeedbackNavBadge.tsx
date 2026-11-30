/**
 * 侧栏「反馈」入口的未读回复数：离开反馈窗口也能发现开发者的回复；
 * 收起为图标列时退化为角点。
 */

import { useFeedbackI18n, feedbackText } from "./i18n";
import { useFeedbackUnread } from "./inboxStore";

export function FeedbackNavBadge({ collapsed }: { collapsed: boolean }) {
  const { locale } = useFeedbackI18n();
  const unread = useFeedbackUnread();
  if (!unread) return null;
  if (collapsed)
    return <i aria-hidden className="bg-accent absolute top-2 right-2.5 size-1.5 rounded-full" />;
  return (
    <span
      aria-label={feedbackText("inbox.unreadCount", { count: unread })}
      className="bg-accent text-ink-inverse ml-auto min-w-[18px] shrink-0 rounded-full px-[5px] text-center text-[11px] leading-[18px] font-[600] tabular-nums"
    >
      {unread.toLocaleString(locale)}
    </span>
  );
}
