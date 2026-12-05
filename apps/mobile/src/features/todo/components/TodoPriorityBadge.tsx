// 待办优先级 3 阶信号标与中性标签胶囊（与桌面端 TodoBits.tsx 同口径）。

import type { TodoPriority } from "../../../types";
import { useTodoI18n } from "../i18n";

export const PRIORITY_TONE: Record<TodoPriority, { badge: string; text: string; chip: string }> = {
  high: {
    badge: "bg-danger-soft text-danger",
    text: "text-danger",
    chip: "bg-danger-soft text-danger",
  },
  medium: {
    badge: "bg-warn-soft text-warn",
    text: "text-warn",
    chip: "bg-warn-soft text-warn",
  },
  low: {
    badge: "bg-info-soft text-info",
    text: "text-info",
    chip: "bg-info-soft text-info",
  },
  none: {
    badge: "bg-hover text-ink-3",
    text: "text-ink-3",
    chip: "bg-page text-ink-3",
  },
};

export function PriorityIcon({
  priority,
  className = "",
}: {
  priority: TodoPriority;
  className?: string;
}) {
  const bars = priority === "high" ? 3 : priority === "medium" ? 2 : priority === "low" ? 1 : 0;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 12 12"
      className={`h-[11px] w-[11px] shrink-0 ${className}`}
    >
      <rect
        x="1"
        y="7"
        width="2"
        height="4"
        rx="0.6"
        fill="currentColor"
        opacity={bars >= 1 ? 1 : 0.25}
      />
      <rect
        x="5"
        y="4.5"
        width="2"
        height="6.5"
        rx="0.6"
        fill="currentColor"
        opacity={bars >= 2 ? 1 : 0.25}
      />
      <rect
        x="9"
        y="2"
        width="2"
        height="9"
        rx="0.6"
        fill="currentColor"
        opacity={bars >= 3 ? 1 : 0.25}
      />
    </svg>
  );
}

export function PriorityBadge({
  priority,
  dimmed = false,
}: {
  priority?: TodoPriority | null;
  dimmed?: boolean;
}) {
  const { t } = useTodoI18n();
  if (!priority || priority === "none") return null;
  return (
    <span
      className={`inline-flex h-[18px] shrink-0 items-center gap-[3px] rounded-[5px] px-[5.5px] text-[10.5px] leading-none font-bold whitespace-nowrap ${PRIORITY_TONE[priority].badge} ${
        dimmed ? "opacity-50" : ""
      }`}
    >
      <PriorityIcon priority={priority} className="h-[10px] w-[10px]" />
      {t(`priority.${priority}`)}
    </span>
  );
}

export function TodoTagPill({
  tag,
  active = false,
  onRemove,
}: {
  tag: string;
  active?: boolean;
  onRemove?: () => void;
}) {
  const { t } = useTodoI18n();
  return (
    <span
      className={`inline-flex h-[20px] max-w-[11em] items-center gap-1 rounded-full border px-[7px] text-[11px] leading-none whitespace-nowrap ${
        active
          ? "bg-accent-soft text-accent-text border-transparent font-semibold"
          : "border-line-1 bg-surface text-ink-2 font-medium"
      }`}
    >
      <span className="truncate">#{tag}</span>
      {onRemove ? (
        <button
          type="button"
          onClick={event => {
            event.stopPropagation();
            onRemove();
          }}
          aria-label={t("tags.remove", { tag })}
          className="text-ink-3 active:text-ink-1 ml-0.5 text-[12px] leading-none"
        >
          ×
        </button>
      ) : null}
    </span>
  );
}

export function normalizeTagList(tags: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}
