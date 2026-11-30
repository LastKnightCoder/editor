/**
 * 「我的反馈」列表：按「待你回复 / 进行中 / 已结束」分组，待你回复置顶，组内最近有动态的在前。
 * 拉取失败不打扰用户，只在底部显示上次更新时间。
 */

import { MessageSquareHeart, RefreshCw } from "lucide-react";
import { cn } from "@tau/ui";
import type { AppFeedbackPublicStatus } from "@/types/app-feedback";
import { feedbackText, feedbackTranslator, useFeedbackI18n, type FeedbackMessageKey } from "./i18n";
import { feedbackFirstLine, formatFeedbackTime } from "./format";
import { useFeedbackInbox, type InboxItem } from "./inboxStore";
import { KindLabel, StatusTag } from "./InboxParts";

const groupOf = (status: AppFeedbackPublicStatus) =>
  status === "waiting_user" ? "waiting" : status === "done" ? "done" : "active";

const GROUPS: [ReturnType<typeof groupOf>, FeedbackMessageKey][] = [
  ["waiting", "inbox.group.waiting"],
  ["active", "inbox.group.active"],
  ["done", "inbox.group.done"],
];

/** 列表里的「最新」一行：开发者的回复原文，或「你：」加自己的回复 */
function latestLine(item: InboxItem): string | null {
  const reply = item.replies[item.replies.length - 1];
  if (!reply) return null;
  const body = feedbackFirstLine(reply.body);
  return reply.author === "user" ? feedbackText("inbox.youReply", { body }) : body;
}

function InboxRow({ item, onOpen }: { item: InboxItem; onOpen: (id: string) => void }) {
  const { locale } = useFeedbackI18n();
  const latest = latestLine(item);
  return (
    <button
      type="button"
      onClick={() => onOpen(item.id)}
      className="hover:bg-hover flex w-full gap-2.5 rounded-[10px] px-2.5 py-2.5 text-left transition-colors"
    >
      <span className="w-[7px] shrink-0 pt-[7px]">
        {item.unread && <span className="bg-accent block size-[7px] rounded-full" />}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "text-tau-body text-ink-1 line-clamp-2 whitespace-pre-wrap break-words",
            item.unread && "font-medium"
          )}
        >
          {item.message}
        </span>
        {latest && (
          <span className="text-tau-sm text-ink-2 border-accent mt-1.5 block truncate border-l-2 pl-[9px]">
            {latest}
          </span>
        )}
        <span className="text-tau-sm text-ink-3 mt-1.5 flex items-center gap-2">
          <StatusTag status={item.status} />
          <KindLabel kind={item.kind} />
          <span>{formatFeedbackTime(item.createdAt, locale)}</span>
        </span>
      </span>
    </button>
  );
}

export function FeedbackInbox({
  syncing,
  onOpen,
}: {
  syncing: boolean;
  onOpen: (id: string) => void;
}) {
  const { locale } = useFeedbackI18n();
  const { items, lastSyncedAt, loaded } = useFeedbackInbox();
  const byLatest = (a: InboxItem, b: InboxItem) =>
    b.publicUpdatedAt.localeCompare(a.publicUpdatedAt);
  const groups = GROUPS.map(([group, label]) => ({
    label,
    items: items.filter(item => groupOf(item.status) === group).sort(byLatest),
  })).filter(group => group.items.length > 0);

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-1 pb-3">
        {loaded && !items.length && (
          <div className="text-tau-sm text-ink-3 flex h-full flex-col items-center justify-center gap-2.5 px-8 text-center">
            <span className="bg-hover text-ink-2 grid size-[42px] place-items-center rounded-full">
              <MessageSquareHeart size={18} strokeWidth={1.75} />
            </span>
            <p className="text-tau-body text-ink-1">{feedbackTranslator.t("inbox.empty.title")}</p>
            <p>{feedbackTranslator.t("inbox.empty.description")}</p>
          </div>
        )}
        {groups.map(group => (
          <section key={group.label}>
            <h2 className="text-tau-sm text-ink-3 px-2.5 pt-2.5 pb-1">
              {feedbackTranslator.t(group.label)}
            </h2>
            {group.items.map(item => (
              <InboxRow key={item.id} item={item} onOpen={onOpen} />
            ))}
          </section>
        ))}
      </div>
      <p
        role="status"
        className="border-line-1 text-tau-sm text-ink-3 flex shrink-0 items-center gap-1.5 border-t px-4 py-2.5"
      >
        {(syncing || lastSyncedAt !== null || loaded) && <RefreshCw size={12} />}
        {syncing
          ? feedbackTranslator.t("inbox.syncing")
          : lastSyncedAt !== null
            ? feedbackText("inbox.synced", { time: formatFeedbackTime(lastSyncedAt, locale) })
            : loaded
              ? feedbackTranslator.t("inbox.unavailable")
              : null}
      </p>
    </>
  );
}
