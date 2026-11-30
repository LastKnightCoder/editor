/**
 * 「我的反馈」各视图共用的小件：对外状态标签与反馈类型；纯派生见 inboxLogic.ts。
 */

import { Bug, Lightbulb, MessageCircle, type LucideIcon } from "lucide-react";
import { cn } from "@tau/ui";
import type { AppFeedbackPublicStatus } from "../../../services/appFeedback";
import { feedbackTranslator } from "./i18n";
import type { InboxItem } from "./inboxStore";

const STATUS_STYLE: Record<AppFeedbackPublicStatus, string> = {
  received: "bg-page text-ink-3",
  doing: "bg-info-soft text-info",
  waiting_user: "bg-warn-soft text-warn",
  done: "bg-ok-soft text-ok",
};

export function StatusTag({ status }: { status: AppFeedbackPublicStatus }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2 py-0.5 text-[11.5px] font-semibold",
        STATUS_STYLE[status]
      )}
    >
      {feedbackTranslator.t(`status.${status}`)}
    </span>
  );
}

const KIND_ICON = {
  bug: Bug,
  idea: Lightbulb,
  other: MessageCircle,
} satisfies Record<InboxItem["kind"], LucideIcon>;

export function KindLabel({ kind }: { kind: InboxItem["kind"] }) {
  const Icon = KIND_ICON[kind];
  return (
    <span className="flex items-center gap-1">
      <Icon size={12} strokeWidth={1.9} aria-hidden="true" />
      {feedbackTranslator.t(`kind.${kind}`)}
    </span>
  );
}
