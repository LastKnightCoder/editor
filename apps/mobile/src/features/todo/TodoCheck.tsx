// 任务圆形复选框：一次性任务勾选变 accent；周期任务未打卡虚线圈、打卡后变 ok 绿；逾期边框 danger。

import { Check } from "lucide-react";

type TodoCheckProps = {
  checked: boolean;
  onToggle: (next: boolean) => void;
  recurring?: boolean;
  overdue?: boolean;
  small?: boolean;
  size?: "sm" | "md" | "lg";
  "aria-label"?: string;
};

export function TodoCheck({
  checked,
  onToggle,
  recurring = false,
  overdue = false,
  small = false,
  size,
  "aria-label": ariaLabel,
}: TodoCheckProps) {
  const resolvedSize = size ?? (small ? "sm" : "md");
  const boxClass =
    resolvedSize === "sm"
      ? "h-4 w-4 border-[1.8px]"
      : resolvedSize === "lg"
        ? "h-[27px] w-[27px] border-[2.5px]"
        : "h-[22px] w-[22px] border-2";
  const iconSize = resolvedSize === "sm" ? 9 : resolvedSize === "lg" ? 14 : 12;

  const borderClass = checked
    ? "border-transparent"
    : overdue
      ? "border-danger bg-surface"
      : "border-ink-3/60 bg-surface";
  const dashedClass = recurring && !checked ? "border-dashed" : "";

  return (
    <button
      data-no-drag="true"
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={event => {
        event.stopPropagation();
        onToggle(!checked);
      }}
      className={`grid shrink-0 place-items-center rounded-full ${boxClass} ${borderClass} ${dashedClass} ${
        checked ? "text-ink-inverse" : "text-transparent"
      }`}
      style={{
        background: checked ? (recurring ? "var(--tau-ok)" : "var(--tau-accent)") : undefined,
        transform: checked ? "rotate(360deg)" : undefined,
        boxShadow: checked ? "var(--tau-shadow-lift)" : undefined,
        transition: "all 0.25s var(--ease-bounce)",
      }}
    >
      <Check
        size={iconSize}
        strokeWidth={3.4}
        aria-hidden="true"
        style={{
          opacity: checked ? 1 : 0,
          transform: checked ? "scale(1)" : "scale(0.3)",
          transition: "all 0.22s var(--ease-bounce)",
        }}
      />
    </button>
  );
}
