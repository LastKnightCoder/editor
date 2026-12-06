import { insightActionText as actionText } from "@/services/insight-actions.i18n";
/**
 * 单篇内容洞见标记气泡：展示理由、涉及笔记（重复展示 delta 差异、矛盾展示双方主张）及清晰行动出口。
 * - link：正文插入引用 / 仅建立文档关联
 * - dup：右栏并排对比（可编辑）/ AI 合并建议 / 仅保留关联
 * - conflict：右栏并排对比（可编辑）/ 按演化保留并关联 / 聊一聊
 * - gap：去补写（打开文内常驻参考条，不丢提示不误标完成）
 * 全部类型均提供「加入待办」暂缓与「忽略」。
 */

import type { ReactNode } from "react";
import {
  Columns2,
  FileText,
  FolderKanban,
  Layers,
  Link2,
  MessageCircle,
  PenLine,
  Puzzle,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";
import { AnchoredPanel, Button, IconButton } from "@tau/ui";
import type { InsightMark } from "@/types/content-insights";
import { useInsightsI18n } from "../i18n";

const TARGET_ICON = {
  card: Layers,
  article: FileText,
  "project-item": FolderKanban,
  "diary-moment": FileText,
  "plugin-entity": Puzzle,
};

export interface InsightPopoverProps {
  mark: InsightMark;
  anchor: HTMLElement | null;
  walking: boolean;
  onPrimary(mark: InsightMark): void;
  onDocLink?(mark: InsightMark): void;
  onMerge?(mark: InsightMark): void;
  onDiscuss?(mark: InsightMark): void;
  onDefer?(mark: InsightMark): void;
  onDismiss(mark: InsightMark): void;
  onOpenTarget(mark: InsightMark): void;
  targetAction?(mark: InsightMark): ReactNode;
  onClose(): void;
}

export type InsightPrimaryAction = "connect" | "compare" | "write" | "discuss";

export const primaryActionOf = (mark: InsightMark): InsightPrimaryAction =>
  mark.kind === "gap"
    ? "write"
    : mark.kind === "dup" || mark.kind === "conflict"
      ? "compare"
      : "connect";

const PRIMARY_ICON: Record<InsightPrimaryAction, LucideIcon> = {
  connect: Link2,
  compare: Columns2,
  write: PenLine,
  discuss: MessageCircle,
};

export function InsightPopover({
  mark,
  anchor,
  walking,
  onPrimary,
  onDocLink,
  onMerge,
  onDiscuss,
  onDefer,
  onDismiss,
  onOpenTarget,
  targetAction,
  onClose,
}: InsightPopoverProps) {
  const { t } = useInsightsI18n();
  const target = mark.target;
  const Icon = target ? TARGET_ICON[target.ref.kind] : Layers;
  const targetName = target ? `${target.title}${target.heading ? ` › ${target.heading}` : ""}` : "";
  const action = primaryActionOf(mark);
  const label =
    action === "compare"
      ? actionText("compare")
      : action === "connect"
        ? actionText("inlineReference")
        : action === "write"
          ? t("insights.write")
          : t("insights.discuss");
  const IconPrimary = PRIMARY_ICON[action];

  return (
    <AnchoredPanel anchor={anchor} placement="bottom-start" className="w-[380px] max-w-[380px]">
      <div
        data-insight-popover
        className="text-tau-body text-ink-1 relative px-3.5 pt-3 pb-2.5 leading-[1.65]"
        onMouseDown={event => event.stopPropagation()}
      >
        <IconButton
          className="absolute top-1.5 right-1.5 size-6"
          title={t("insights.closeShortcut")}
          aria-label={t("insights.close")}
          onClick={onClose}
        >
          <X className="size-3.5" strokeWidth={1.75} />
        </IconButton>

        <p className="pr-5 font-medium">{mark.kind === "gap" ? mark.text : mark.why}</p>
        {mark.kind === "gap" && mark.why && mark.why !== mark.text && (
          <p className="text-ink-2 text-tau-meta mt-1">{mark.why}</p>
        )}

        {mark.kind === "gap" && Boolean(mark.angles?.length) && (
          <ul className="text-ink-2 text-tau-meta mt-1.5 list-disc space-y-0.5 pl-4">
            {mark.angles?.map((angle, index) => (
              <li key={index}>{angle}</li>
            ))}
          </ul>
        )}

        {mark.kind === "dup" && mark.delta && (
          <div className="border-line-1 text-ink-2 text-tau-meta mt-2 space-y-1 border-l-2 pl-2.5">
            {mark.delta.onlyHere && (
              <div>
                <span className="text-ink-1 font-medium">{actionText("onlyHere")}</span>
                {mark.delta.onlyHere}
              </div>
            )}
            {mark.delta.onlyThere && (
              <div>
                <span className="text-ink-1 font-medium">{actionText("onlyThere")}</span>
                {mark.delta.onlyThere}
              </div>
            )}
          </div>
        )}

        {target && (mark.mine || mark.theirs) ? (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <div className="bg-surface-hover rounded-tau-sm text-ink-2 text-tau-meta px-2.5 py-2 leading-[1.6]">
              <span className="text-ink-3 block text-[11px]">{t("insights.here")}</span>
              {mark.mine || mark.anchor}
            </div>
            <button
              type="button"
              title={actionText("openEditable")}
              onClick={() => onOpenTarget(mark)}
              className="bg-surface-hover rounded-tau-sm text-ink-2 text-tau-meta hover:bg-hover px-2.5 py-2 text-left leading-[1.6]"
            >
              <span className="text-ink-3 block truncate text-[11px]">《{targetName}》</span>
              {mark.theirs || target.excerpt}
            </button>
          </div>
        ) : (
          target && (
            <button
              type="button"
              title={actionText("openEditable")}
              onClick={() => onOpenTarget(mark)}
              className="bg-surface-hover rounded-tau-sm hover:bg-hover mt-2 block w-full px-2.5 py-2 text-left"
            >
              <span className="text-ink-1 text-tau-meta flex min-w-0 items-center gap-1.5 font-medium">
                <Icon className="text-ink-3 size-[13px] shrink-0" strokeWidth={1.75} />
                <span className="min-w-0 truncate">{targetName}</span>
                {targetAction?.(mark)}
              </span>
              {target.excerpt && (
                <span className="text-ink-2 text-tau-meta mt-0.5 line-clamp-3 block leading-[1.6]">
                  {target.excerpt}
                </span>
              )}
            </button>
          )
        )}

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="primary" icon={IconPrimary} onClick={() => onPrimary(mark)}>
            {label}
          </Button>

          {mark.kind === "link" && target && onDocLink && (
            <Button size="sm" variant="secondary" onClick={() => onDocLink(mark)}>
              {actionText("docLink")}
            </Button>
          )}

          {mark.kind === "dup" && onMerge && (
            <Button size="sm" variant="secondary" icon={Sparkles} onClick={() => onMerge(mark)}>
              {actionText("mergeAdvice")}
            </Button>
          )}
          {mark.kind === "dup" && target && onDocLink && (
            <Button size="sm" variant="ghost" onClick={() => onDocLink(mark)}>
              {actionText("keepLink")}
            </Button>
          )}

          {mark.kind === "conflict" && target && onDocLink && (
            <Button size="sm" variant="secondary" onClick={() => onDocLink(mark)}>
              {actionText("keepEvolution")}
            </Button>
          )}
          {mark.kind === "conflict" && onDiscuss && (
            <Button size="sm" variant="ghost" onClick={() => onDiscuss(mark)}>
              {t("insights.discuss")}
            </Button>
          )}

          {onDefer && (
            <Button size="sm" variant="ghost" onClick={() => onDefer(mark)}>
              {actionText("addTodo")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => onDismiss(mark)}>
            {t("insights.dismiss")}
          </Button>

          {walking && (
            <span className="text-ink-3 ml-auto text-[11px]">
              {t("insights.walkPrimary", { action: label })}
            </span>
          )}
        </div>
      </div>
    </AnchoredPanel>
  );
}
