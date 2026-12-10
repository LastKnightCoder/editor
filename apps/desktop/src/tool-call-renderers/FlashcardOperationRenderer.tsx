import { ToolCallRow } from "@tau/chat-ui";
import { flashcardToolTitle } from "@/features/flashcards/i18n";
import { ArrowUpRight } from "lucide-react";
import { ToolBadge, ToolCard, ToolCardBody, ToolCardHeader, ToolValuePill } from "@tau/chat-ui";
import type { ToolCallCustomRendererProps } from "./types";
import { FLASHCARD_OPERATION_RENDERER_KEY } from "@/mcp/providers/flashcard-tools";
import { openPage } from "@/services/page-navigation";
import { flashcardsTranslator, useFlashcardsI18n } from "@/features/flashcards/i18n";

interface OperationPayload {
  action?: string;
  deckId?: number;
  deckName?: string;
  cardId?: number;
  suspended?: boolean;
  createdCount?: number;
  failedCount?: number;
  items?: Array<{ id: number; type?: string; promptText?: string }>;
  success?: boolean;
}

function extractPayload(
  metadata?: Record<string, unknown>,
  output?: string
): OperationPayload | null {
  const render = metadata?.render as
    | { rendererKey?: string; payload?: OperationPayload }
    | undefined;
  if (render?.rendererKey === FLASHCARD_OPERATION_RENDERER_KEY && render.payload) {
    return render.payload;
  }
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || typeof parsed.action !== "string") return null;
    const items: OperationPayload["items"] = [];
    if (Array.isArray(parsed.created)) {
      for (const c of parsed.created as Array<{
        id?: number;
        type?: string;
        promptText?: string;
      }>) {
        if (typeof c.id === "number") {
          items.push({ id: c.id, type: c.type, promptText: c.promptText });
        }
      }
    } else if (parsed.card && typeof parsed.card === "object") {
      const c = parsed.card as { id?: number; type?: string; promptText?: string };
      if (typeof c.id === "number") {
        items.push({ id: c.id, type: c.type, promptText: c.promptText });
      }
    }
    return {
      action: parsed.action,
      deckId:
        typeof parsed.deckId === "number"
          ? parsed.deckId
          : (parsed.deck as { id?: number } | undefined)?.id,
      deckName:
        typeof parsed.deckName === "string"
          ? parsed.deckName
          : (parsed.deck as { name?: string } | undefined)?.name,
      cardId: typeof parsed.cardId === "number" ? parsed.cardId : undefined,
      createdCount: typeof parsed.createdCount === "number" ? parsed.createdCount : undefined,
      failedCount: typeof parsed.failedCount === "number" ? parsed.failedCount : undefined,
      items,
      success: parsed.success !== false,
    };
  } catch {
    return null;
  }
}

function getActionHeading(payload: OperationPayload): string {
  switch (payload.action) {
    case "create_cards":
      return flashcardsTranslator.t("tools.opCreateCards", {
        count: payload.createdCount ?? payload.items?.length ?? 0,
      });
    case "update_card":
      return flashcardsTranslator.t("tools.opUpdateCard");
    case "set_suspended":
      return payload.suspended
        ? flashcardsTranslator.t("tools.opSuspendCard")
        : flashcardsTranslator.t("tools.opResumeCard");
    case "delete_card":
      return flashcardsTranslator.t("tools.opDeleteCard");
    case "create_deck":
      return flashcardsTranslator.t("tools.opCreateDeck");
    case "update_deck":
      return flashcardsTranslator.t("tools.opUpdateDeck");
    case "delete_deck":
      return flashcardsTranslator.t("tools.opDeleteDeck");
    default:
      return flashcardsTranslator.t("tools.opDone");
  }
}

/**
 * flashcard_manage 写操作卡片（对齐 TodoOperationRenderer 视觉：
 * 人类可读动作标题 + 卡组徽章 + 卡片摘要胶囊 + 跳转卡组，不展示内部工具名）。
 */
const FlashcardOperationRenderer = ({ execution, isDark }: ToolCallCustomRendererProps) => {
  useFlashcardsI18n();
  const payload =
    execution.status === "success" ? extractPayload(execution.metadata, execution.output) : null;
  if (!payload || !payload.action)
    return <ToolCallRow execution={execution} title={flashcardToolTitle(execution.toolName)} />;

  const heading = getActionHeading(payload);
  const items = payload.items ?? [];
  const canOpenDeck = typeof payload.deckId === "number" && payload.action !== "delete_deck";
  const hasBody = items.length > 0;

  return (
    <ToolCard isDark={isDark}>
      <ToolCardHeader isDark={isDark}>
        <div className={`flex items-center gap-2 ${hasBody ? "" : "pb-2"}`}>
          <div
            className={`text-tau-body font-medium ${payload.success === false ? "text-danger" : "text-ink-1"}`}
          >
            {heading}
          </div>
          {payload.deckName && <ToolBadge isDark={isDark}>{payload.deckName}</ToolBadge>}
          {canOpenDeck && (
            <button
              type="button"
              onClick={() => openPage("review", { deckId: payload.deckId })}
              className="text-accent-text ml-auto inline-flex cursor-pointer items-center gap-0.5 text-[11.5px] font-medium hover:underline"
            >
              <span>{flashcardsTranslator.t("tools.viewDeck")}</span>
              <ArrowUpRight className="size-3" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </ToolCardHeader>
      {hasBody && (
        <ToolCardBody>
          <div className="space-y-1.5">
            {items.slice(0, 6).map(item => (
              <ToolValuePill key={item.id} isDark={isDark}>
                <span className="truncate">{item.promptText || `#${item.id}`}</span>
              </ToolValuePill>
            ))}
          </div>
        </ToolCardBody>
      )}
    </ToolCard>
  );
};

export default FlashcardOperationRenderer;
