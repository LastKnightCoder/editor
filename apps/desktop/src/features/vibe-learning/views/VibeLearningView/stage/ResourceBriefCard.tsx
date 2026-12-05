import { notebookNumber, notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import { ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { useLocalStorageState } from "ahooks";
import type { VLResourceCardSummary } from "@/types/vibe-learning";
import { formatVLCitationTime } from "@/utils/vlCitation";

const t = notebookTranslator.t;

function formatBriefScale(params: { totalChars?: number; durationSec?: number }): string | null {
  const parts: string[] = [];
  if (typeof params.durationSec === "number" && params.durationSec > 0) {
    parts.push(formatVLCitationTime(params.durationSec * 1000));
  }
  if (typeof params.totalChars === "number" && params.totalChars > 0) {
    const label =
      params.totalChars >= 1000
        ? t("brief.charsK", { count: (params.totalChars / 1000).toFixed(1) })
        : t("brief.chars", { count: notebookNumber(params.totalChars) });
    parts.push(label);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

interface ResourceBriefCardProps {
  card?: VLResourceCardSummary;
  /** 资料已完成索引且拥有可读文本，但尚无名片时允许展示补齐入口 */
  canGenerateCard?: boolean;
  durationSec?: number;
  onGenerateCard?: () => void;
}

export function ResourceBriefCard({
  card,
  canGenerateCard = false,
  durationSec,
  onGenerateCard,
}: ResourceBriefCardProps) {
  useNotebookI18n();
  const [expanded, setExpanded] = useLocalStorageState("vibe-learning-brief-expanded", {
    defaultValue: true,
  });

  const summary = card?.summary?.trim();
  const keywords = (card?.keywords ?? []).filter(k => k.trim().length > 0).slice(0, 6);
  const scaleText = formatBriefScale({ totalChars: card?.totalChars, durationSec });

  if (!summary && keywords.length === 0) {
    if (!canGenerateCard || !onGenerateCard) return null;
    return (
      <div className="mx-auto w-full max-w-[760px] shrink-0 px-10 pt-2">
        <div className="border-line-2 bg-hover/35 text-tau-micro text-ink-3 flex items-center justify-between gap-2 rounded-[8px] border px-3 py-1.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <Sparkles className="text-ink-3 size-3 shrink-0" strokeWidth={1.75} />
            <span className="truncate">{t("brief.missingHint")}</span>
          </span>
          <button
            type="button"
            onClick={onGenerateCard}
            className="text-accent-text hover:bg-accent-soft shrink-0 cursor-pointer rounded-[5px] px-1.5 py-0.5 font-medium transition-colors"
          >
            {t("brief.generateAction")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[760px] shrink-0 px-10 pt-2 pb-1">
      <div className="border-line-1 bg-hover/40 rounded-tau-md border px-3.5 py-2.5">
        <button
          type="button"
          aria-expanded={Boolean(expanded)}
          onClick={() => setExpanded(prev => !prev)}
          className="rounded-tau-sm flex w-full cursor-pointer items-center gap-2 text-left outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
        >
          <Sparkles className="text-accent-text size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="text-tau-micro text-ink-2 shrink-0 font-semibold">
            {t("brief.title")}
          </span>
          {!expanded && summary && (
            <span className="text-tau-micro text-ink-2 min-w-0 flex-1 truncate">{summary}</span>
          )}
          {expanded && <span className="flex-1" />}
          {scaleText && (
            <span className="text-tau-tiny text-ink-3 shrink-0 tabular-nums">{scaleText}</span>
          )}
          <span className="text-ink-3 hover:text-ink-1 grid size-5 shrink-0 place-items-center rounded transition-colors">
            {expanded ? (
              <ChevronUp className="size-3.5" strokeWidth={1.75} />
            ) : (
              <ChevronDown className="size-3.5" strokeWidth={1.75} />
            )}
          </span>
        </button>

        {expanded && (
          <div className="mt-2 flex flex-col gap-2">
            {summary && (
              <p className="text-tau-meta text-ink-1 m-0 leading-relaxed [overflow-wrap:anywhere]">
                {summary}
              </p>
            )}
            {keywords.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {keywords.map(keyword => (
                  <span
                    key={keyword}
                    className="bg-accent-soft/65 text-accent-text max-w-full rounded-full px-2 py-0.5 text-[11px] leading-tight font-medium [overflow-wrap:anywhere]"
                  >
                    {keyword}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
