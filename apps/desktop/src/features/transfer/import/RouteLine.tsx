/**
 * 路线句：来源 · 格式 → 导入到。导入前每段是可点按钮，锁定段显示锁形；导入开始后整句只读。
 */

import type { ReactNode } from "react";
import { ChevronDown, Lock } from "lucide-react";
import { cn } from "@tau/ui";
import { useImportText } from "./useImportText";

export interface RouteSegment {
  label: string;
  value: string;
  /** 缺省为只读；locked 额外显示锁形 */
  onClick?: () => void;
  locked?: boolean;
  muted?: boolean;
  /** 自定义交互元素（如格式菜单的触发器），替代默认按钮 */
  render?: (button: ReactNode) => ReactNode;
}

const SEGMENT =
  "text-ink-1 inline-flex max-w-[320px] items-center gap-[5px] rounded-[7px] px-2 py-px font-semibold";

function Segment({ segment }: { segment: RouteSegment }) {
  const { t } = useImportText();
  const body = (
    <>
      <span className="text-ink-3 shrink-0 font-normal">{segment.label}</span>
      <span className={cn("truncate", segment.muted && "text-ink-3 font-normal")}>
        {segment.value}
      </span>
    </>
  );
  if (segment.locked)
    return (
      <span
        className={SEGMENT}
        title={t("dest.lockedHint")}
        aria-label={t("route.locked", { label: segment.label, value: segment.value })}
      >
        {body}
        <Lock className="text-ink-3 size-3 shrink-0" strokeWidth={1.75} />
      </span>
    );
  if (!segment.onClick && !segment.render) return <span className={SEGMENT}>{body}</span>;
  const button = (
    <button
      type="button"
      onClick={segment.onClick}
      aria-label={t("route.change", { label: segment.label, value: segment.value })}
      className={cn(
        SEGMENT,
        "hover:bg-hover outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
      )}
    >
      {body}
      <ChevronDown className="text-ink-3 size-3 shrink-0" strokeWidth={2} />
    </button>
  );
  return <>{segment.render ? segment.render(button) : button}</>;
}

export function RouteLine({
  source,
  format,
  destination,
}: {
  source?: RouteSegment;
  format?: RouteSegment;
  destination?: RouteSegment;
}) {
  if (!source && !destination) return <div className="h-2" />;
  return (
    <div className="text-ink-2 text-tau-body flex flex-wrap items-center gap-x-1.5 gap-y-1 px-[22px] pt-2 pb-3">
      {source && <Segment segment={source} />}
      {format && <Segment segment={format} />}
      {source && destination && (
        <span aria-hidden className="text-ink-3">
          →
        </span>
      )}
      {destination && <Segment segment={destination} />}
    </div>
  );
}
