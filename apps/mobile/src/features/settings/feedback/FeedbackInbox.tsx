// 「我的反馈」列表：待你回复的在前，其后按最近有动态排序；底部一行显示上次更新时间。
// 打开列表时拉一次（一分钟内的重复打开由 Rust 侧节流），拉取失败不打扰用户。

import { MessageSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { feedbackText, feedbackTranslator, useFeedbackI18n } from "./i18n";
import { feedbackExcerpt } from "./format";
import { formatDateTimeCompact, formatTimeDisplay } from "../../../utils/formatTime";
import { refreshFeedbackInbox, useFeedbackInboxStore, type InboxItem } from "./inboxStore";
import { KindLabel, StatusTag } from "./InboxParts";
import { orderInbox } from "./inboxLogic";

/** 列表里的「最新」一行：开发者的回复原文，或「你：」加自己的回复 */
function latestLine(item: InboxItem): string | null {
  const reply = item.replies[item.replies.length - 1];
  if (!reply) return null;
  const body = feedbackExcerpt(reply.body, 80);
  return reply.author === "user" ? feedbackText("inbox.youReply", { body }) : body;
}

// 按钮里只放行内元素（同设置页的 ListItem），块级排布用 span 承担
function InboxCard({ item, onOpen }: { item: InboxItem; onOpen: (id: string) => void }) {
  const latest = latestLine(item);
  return (
    <button
      type="button"
      onClick={() => onOpen(item.id)}
      className="bg-surface shadow-card active:bg-hover block w-full rounded-[14px] px-3.5 py-3 text-left transition-colors"
    >
      <span className="flex items-start gap-2">
        <span
          className={`text-ink-1 line-clamp-2 min-w-0 flex-1 ${item.unread ? "font-medium" : ""}`}
        >
          {item.message}
        </span>
        {item.unread && (
          <span
            role="img"
            aria-label={feedbackTranslator.t("inbox.unread")}
            className="bg-accent mt-[7px] size-[7px] shrink-0 rounded-full"
          />
        )}
      </span>
      {latest && (
        <span className="border-accent text-ink-2 mt-2 block border-l-2 pl-[9px] text-[12.5px]">
          <span className="block truncate">{latest}</span>
        </span>
      )}
      <span className="text-ink-3 mt-1.5 flex items-center gap-2 text-[11.5px]">
        <StatusTag status={item.status} />
        <KindLabel kind={item.kind} />
        <span>{formatTimeDisplay(Date.parse(item.createdAt))}</span>
      </span>
    </button>
  );
}

export function FeedbackInboxList({ onOpen }: { onOpen: (id: string) => void }) {
  useFeedbackI18n();
  const { items, lastSyncedAt, loaded } = useFeedbackInboxStore();
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    let active = true;
    setSyncing(true);
    void refreshFeedbackInbox().finally(() => {
      if (active) setSyncing(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const ordered = orderInbox(items);
  return (
    <>
      {loaded && !syncing && !ordered.length && (
        <div className="text-ink-3 flex flex-col items-center gap-2.5 px-8 py-8 text-center text-[12.5px]">
          <span className="bg-hover text-ink-2 grid size-[42px] place-items-center rounded-full">
            <MessageSquare size={18} strokeWidth={1.75} aria-hidden="true" />
          </span>
          <p className="text-ink-1 text-[13.5px]">{feedbackTranslator.t("inbox.empty.title")}</p>
          <p>{feedbackTranslator.t("inbox.empty.description")}</p>
        </div>
      )}
      <div className="space-y-2.5">
        {ordered.map(item => (
          <InboxCard key={item.id} item={item} onOpen={onOpen} />
        ))}
      </div>
      <p role="status" className="text-ink-3 min-h-[17px] text-center text-[11.5px]">
        {syncing
          ? feedbackTranslator.t("inbox.syncing")
          : lastSyncedAt !== null
            ? feedbackText("inbox.synced", { time: formatDateTimeCompact(lastSyncedAt) })
            : loaded
              ? feedbackTranslator.t("inbox.unavailable")
              : null}
      </p>
    </>
  );
}
