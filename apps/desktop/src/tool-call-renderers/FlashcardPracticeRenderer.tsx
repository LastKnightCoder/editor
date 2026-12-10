import { ToolCallRow } from "@tau/chat-ui";
import { flashcardToolTitle } from "@/features/flashcards/i18n";
import { Flame, Play } from "lucide-react";
import { Button, toast } from "@tau/ui";
import { ToolCard } from "@tau/chat-ui";
import type { ToolCallCustomRendererProps } from "./types";
import { FLASHCARD_PRACTICE_RENDERER_KEY } from "@/mcp/providers/flashcard-tools";
import { requestFlashcardPractice } from "@/services/flashcard-practice-bridge";
import { flashcardsTranslator, useFlashcardsI18n } from "@/features/flashcards/i18n";
import useSettingStore from "@/stores/useSettingStore";

interface PracticePayload {
  title: string;
  cardIds: number[];
  count: number;
  reason?: string;
  databaseName?: string;
}

function extractPayload(
  metadata?: Record<string, unknown>,
  output?: string
): PracticePayload | null {
  const render = metadata?.render as
    | { rendererKey?: string; payload?: PracticePayload }
    | undefined;
  if (render?.rendererKey === FLASHCARD_PRACTICE_RENDERER_KEY && render.payload?.cardIds?.length) {
    return render.payload;
  }
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as Partial<PracticePayload> & { success?: boolean };
    if (parsed.success && typeof parsed.title === "string" && Array.isArray(parsed.cardIds)) {
      return {
        title: parsed.title,
        cardIds: parsed.cardIds,
        count: parsed.count ?? parsed.cardIds.length,
        reason: parsed.reason,
      };
    }
  } catch {
    // ignore malformed output
  }
  return null;
}

/**
 * flashcard_prepare_practice 专项练习入口卡片（对齐 VibeLearning ProductCard 视觉：
 * 图标块 + 标题 + 副文案 + 一键开始练习按钮，无英文工具名、无多余色带）。
 */
const FlashcardPracticeRenderer = ({ execution, isDark }: ToolCallCustomRendererProps) => {
  useFlashcardsI18n();
  const activeDb = useSettingStore(state => state.setting.database.active);
  const payload =
    execution.status === "success" ? extractPayload(execution.metadata, execution.output) : null;
  if (!payload)
    return <ToolCallRow execution={execution} title={flashcardToolTitle(execution.toolName)} />;

  const handleStart = () => {
    if (
      payload.databaseName &&
      payload.databaseName.replace(/\.db$/, "") !== activeDb.replace(/\.db$/, "")
    ) {
      toast.warning(flashcardsTranslator.t("ui.theDatabaseChangedReopenTheFlashcardAction"));
      return;
    }
    requestFlashcardPractice({
      title: payload.title,
      cardIds: payload.cardIds,
    });
    toast.info(
      flashcardsTranslator.t("practice.launchedToast", {
        count: payload.count,
      })
    );
  };

  return (
    <ToolCard isDark={isDark}>
      <div className="flex items-center gap-3 px-3.5 py-3">
        <span className="bg-hover text-accent-text grid size-9 shrink-0 place-items-center rounded-[10px]">
          <Flame className="size-4" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-tau-body text-ink-1 truncate font-semibold">{payload.title}</div>
          <div className="text-tau-sm text-ink-3 mt-0.5 truncate">
            {flashcardsTranslator.t("practice.cardMeta", { count: payload.count })}
            {payload.reason ? ` · ${payload.reason}` : ""}
          </div>
        </div>
        <Button variant="primary" size="sm" icon={Play} onClick={handleStart}>
          {flashcardsTranslator.t("practice.start")}
        </Button>
      </div>
    </ToolCard>
  );
};

export default FlashcardPracticeRenderer;
