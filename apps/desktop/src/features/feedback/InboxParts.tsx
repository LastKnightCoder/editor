/**
 * 「我的反馈」各视图共用的小件：对外状态标签与反馈类型。
 */

import { Bug, Lightbulb, MessageCircle, type LucideIcon } from "lucide-react";
import { Tag, type TagColor } from "@tau/ui";
import type { AppFeedbackMineItem, AppFeedbackPublicStatus } from "@/types/app-feedback";
import { feedbackTranslator } from "./i18n";

const STATUS_COLOR = {
  received: "gray",
  doing: "blue",
  waiting_user: "yellow",
  done: "green",
} satisfies Record<AppFeedbackPublicStatus, TagColor>;

export function StatusTag({ status }: { status: AppFeedbackPublicStatus }) {
  return <Tag color={STATUS_COLOR[status]}>{feedbackTranslator.t(`status.${status}`)}</Tag>;
}

const KIND_ICON: Record<AppFeedbackMineItem["kind"], LucideIcon> = {
  bug: Bug,
  idea: Lightbulb,
  other: MessageCircle,
};

export function KindLabel({ kind }: { kind: AppFeedbackMineItem["kind"] }) {
  const Icon = KIND_ICON[kind];
  return (
    <span className="flex items-center gap-1">
      <Icon size={12} strokeWidth={1.75} />
      {feedbackTranslator.t(`kind.${kind}`)}
    </span>
  );
}
