import { useInsightActionsI18n } from "@/services/insight-actions.i18n";
import { insightActionText as actionText } from "@/services/insight-actions.i18n";
/**
 * 单篇内容洞见「去补写」的常驻不透明参考条：
 * 保持在正文上方跟随展示，用户自由在正文里打字时不会消失；
 * 只有检测到真实正文变动后才点亮「完成补写」，直接收起保持待处理，避免空提交误消费洞见。
 */

import { Check, LocateFixed, Sparkles, X } from "lucide-react";
import { Button, IconButton } from "@tau/ui";
import type { InsightMark } from "@/types/content-insights";

export interface GapWritingStripProps {
  mark: InsightMark;
  /** 用户是否已对正文做出了真实改动 */
  hasEdited: boolean;
  onLocate(): void;
  onDiscuss(): void;
  onComplete(): void;
  onDefer(): void;
  onClose(): void;
}

export function GapWritingStrip({
  mark,
  hasEdited,
  onLocate,
  onDiscuss,
  onComplete,
  onDefer,
  onClose,
}: GapWritingStripProps) {
  useInsightActionsI18n();
  return (
    <div
      data-gap-writing-strip
      className="bg-page border-ok sticky top-2 z-20 mb-4 flex flex-col gap-2 rounded-r-[6px] border-l-[3px] px-3.5 py-2.5 shadow-sm"
    >
      <div className="flex items-center gap-2">
        <span className="bg-ok-soft text-ok rounded px-1.5 py-0.5 text-[11px] font-semibold">
          {actionText("gapReference")}
        </span>
        <span className="text-ink-1 min-w-0 flex-1 truncate text-[13px] font-semibold">
          {mark.text || mark.why}
        </span>
        <span className="text-ink-3 hidden text-[11px] sm:inline">
          {hasEdited ? actionText("inputDetected") : actionText("gapHint")}
        </span>
        <IconButton
          className="size-6"
          aria-label={actionText("closeGap")}
          title={actionText("closeGapHint")}
          onClick={onClose}
        >
          <X size={14} strokeWidth={1.75} />
        </IconButton>
      </div>

      {mark.why && mark.why !== mark.text && (
        <p className="text-ink-2 text-[12px] leading-[1.6]">{mark.why}</p>
      )}

      {Boolean(mark.angles?.length) && (
        <ul className="text-ink-2 list-disc space-y-0.5 pl-4 text-[12px] leading-[1.55]">
          {mark.angles?.map((angle, index) => (
            <li key={index}>{angle}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <Button
          size="sm"
          variant="primary"
          icon={Check}
          disabled={!hasEdited}
          title={hasEdited ? actionText("completeGapHint") : actionText("writeBeforeComplete")}
          onClick={onComplete}
        >
          {actionText("completeGap")}
        </Button>
        <Button size="sm" variant="ghost" icon={LocateFixed} onClick={onLocate}>
          {actionText("locateGap")}
        </Button>
        <Button size="sm" variant="ghost" icon={Sparkles} onClick={onDiscuss}>
          {actionText("aiOpening")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDefer}>
          {actionText("addTodo")}
        </Button>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" onClick={onClose}>
          {actionText("collapse")}
        </Button>
      </div>
    </div>
  );
}
