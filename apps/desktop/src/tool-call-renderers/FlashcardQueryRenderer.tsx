import { ToolCallRow } from "@tau/chat-ui";
import { flashcardToolTitle } from "@/features/flashcards/i18n";
import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import type { ToolCallCustomRendererProps } from "./types";
import { flashcardsTranslator, useFlashcardsI18n } from "@/features/flashcards/i18n";

export interface ParsedFlashcardQuery {
  summary: string;
  items: Array<{ label: string; meta?: string }>;
}

interface DiagnosisRetentionWindow {
  total?: { rate?: number | null };
}

interface DiagnosisPayloadShape {
  retention?: {
    "30d"?: DiagnosisRetentionWindow;
    "7d"?: DiagnosisRetentionWindow;
    all?: DiagnosisRetentionWindow;
  };
  retentionRate?: number | null;
  leeches?: Array<{
    id?: number;
    cardId?: number;
    promptPreview?: string;
    promptText?: string;
    lapses?: number;
    deckName?: string;
  }>;
  recentWrongCards?: Array<{
    id?: number;
    promptPreview?: string;
    wrongCount?: number;
    lapses?: number;
  }>;
}

export function parseFlashcardQueryOutput(raw?: string): ParsedFlashcardQuery | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.success !== true) return null;

    if (parsed.diagnosis && typeof parsed.diagnosis === "object") {
      const diag = parsed.diagnosis as DiagnosisPayloadShape;
      const leeches = Array.isArray(diag.leeches) ? diag.leeches : [];
      const recentWrong = Array.isArray(diag.recentWrongCards) ? diag.recentWrongCards : [];
      const rawRate =
        diag.retention?.["30d"]?.total?.rate ??
        diag.retention?.all?.total?.rate ??
        diag.retention?.["7d"]?.total?.rate;
      let pct = "—";
      if (typeof rawRate === "number" && Number.isFinite(rawRate)) {
        pct = `${Math.round(rawRate)}%`;
      } else if (typeof diag.retentionRate === "number" && Number.isFinite(diag.retentionRate)) {
        const normalized = diag.retentionRate <= 1 ? diag.retentionRate * 100 : diag.retentionRate;
        pct = `${Math.round(normalized)}%`;
      }
      const items =
        leeches.length > 0
          ? leeches.slice(0, 6).map(item => ({
              label: item.promptPreview || item.promptText || `#${item.id ?? item.cardId ?? ""}`,
              meta: typeof item.lapses === "number" ? `${item.lapses}×` : undefined,
            }))
          : recentWrong.slice(0, 6).map(item => ({
              label: item.promptPreview || `#${item.id ?? ""}`,
              meta: typeof item.wrongCount === "number" ? `${item.wrongCount}×` : undefined,
            }));
      return {
        summary: flashcardsTranslator.t("tools.queryDiagnosisSummary", {
          retention: pct,
          leeches: leeches.length,
        }),
        items,
      };
    }

    if (Array.isArray(parsed.decks)) {
      return {
        summary: flashcardsTranslator.t("tools.queryDecksSummary", {
          count: parsed.decks.length,
          due: typeof parsed.totalDue === "number" ? parsed.totalDue : 0,
        }),
        items: [],
      };
    }

    if (Array.isArray(parsed.cards)) {
      return {
        summary: flashcardsTranslator.t("tools.queryCardsSummary", {
          count: parsed.cards.length,
        }),
        items: (parsed.cards as Array<{ id?: number; promptText?: string }>)
          .slice(0, 6)
          .map(card => ({
            label: card.promptText || `#${card.id ?? ""}`,
          })),
      };
    }

    if (parsed.stats && typeof parsed.stats === "object") {
      const total = (parsed.stats as { total?: number }).total ?? 0;
      return {
        summary: flashcardsTranslator.t("tools.queryStatsSummary", {
          days: typeof parsed.sinceDays === "number" ? parsed.sinceDays : 7,
          total,
        }),
        items: [],
      };
    }

    return null;
  } catch {
    return null;
  }
}

/** flashcard_query 只读工具的轻量淡墨折叠行（同 VLQueryToolRenderer，无厚重卡片与英文工具名） */
const FlashcardQueryRenderer = ({ execution }: ToolCallCustomRendererProps) => {
  useFlashcardsI18n();
  const [expanded, setExpanded] = useState(false);

  const parsed = useMemo(
    () => (execution.status === "success" ? parseFlashcardQueryOutput(execution.output) : null),
    [execution.status, execution.output]
  );

  if (!parsed)
    return <ToolCallRow execution={execution} title={flashcardToolTitle(execution.toolName)} />;

  const hasItems = parsed.items.length > 0;

  return (
    <div className="my-1 flex flex-col gap-1">
      <button
        type="button"
        disabled={!hasItems}
        onClick={() => hasItems && setExpanded(prev => !prev)}
        className="text-tau-micro text-ink-3 hover:text-ink-2 inline-flex cursor-pointer items-center gap-1.5 self-start py-0.5 transition-colors disabled:cursor-default"
      >
        <Search className="size-3 shrink-0" strokeWidth={1.75} />
        <span>{parsed.summary}</span>
        {hasItems &&
          (expanded ? (
            <ChevronDown className="size-3 shrink-0" strokeWidth={1.75} />
          ) : (
            <ChevronRight className="size-3 shrink-0" strokeWidth={1.75} />
          ))}
      </button>

      {expanded && hasItems && (
        <div className="border-line-2 bg-hover/40 flex flex-col gap-0.5 rounded-[8px] border p-1.5">
          {parsed.items.map((item, idx) => (
            <div
              key={`${idx}-${item.label}`}
              className="text-tau-micro text-ink-2 flex items-baseline justify-between gap-2 px-2 py-0.5"
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.meta && (
                <span className="text-danger shrink-0 font-medium tabular-nums">{item.meta}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default FlashcardQueryRenderer;
