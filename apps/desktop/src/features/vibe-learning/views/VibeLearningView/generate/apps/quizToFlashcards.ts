import { importQuizFlashcards } from "@/commands/flashcard";
import { bindDatabaseCommands } from "@/services/command-context";
import type {
  ImportQuizFlashcardsInput,
  ImportQuizFlashcardsResult,
  FlashcardDeck,
  VLQuizItem,
  VLResource,
} from "@/types";
import type { VLCitationTarget } from "@/utils/vlCitation";

export interface QuizFlashcardContext {
  databaseName?: string;
  projectId?: number;
  resources?: VLResource[];
}

/**
 * 将 Notebook 测验题无损转换为 FSRS 闪卡创建载荷：
 * 保留题型、题干、解析与原文溯源坐标（补齐库名/项目 ID/资料名），并记录源题 ID 供同牌组去重。
 */
export function buildFlashcardInputFromQuizItem(
  item: VLQuizItem,
  context?: QuizFlashcardContext
): ImportQuizFlashcardsInput["cards"][number] {
  const resourceMap = new Map(context?.resources?.map(r => [r.id, r]) ?? []);
  const normalizedDb = context?.databaseName?.replace(/\.db$/, "");

  const citations: VLCitationTarget[] | undefined = item.data.citations?.map(citation => ({
    ...citation,
    databaseName: citation.databaseName || normalizedDb,
    projectId: citation.projectId ?? context?.projectId,
    resourceName: citation.resourceName || resourceMap.get(citation.resourceId)?.name,
  }));

  return {
    type: item.type,
    prompt: item.prompt,
    detail: item.detail,
    data: {
      ...item.data,
      ...(citations ? { citations } : {}),
      sourceQuizItemId: item.id,
    },
    tags: item.tags,
    difficulty: item.difficulty,
  };
}

export function findMatchingDeckByName(
  decks: FlashcardDeck[],
  targetName?: string
): FlashcardDeck | undefined {
  const normalized = targetName?.trim().toLowerCase();
  if (!normalized) return undefined;
  return decks.find(deck => deck.name.trim().toLowerCase() === normalized);
}

export async function importQuizItemsToFlashcardDeck(params: {
  items: VLQuizItem[];
  targetDeck: { kind: "existing"; deck: FlashcardDeck } | { kind: "create"; name: string };
  context?: QuizFlashcardContext;
}): Promise<ImportQuizFlashcardsResult> {
  const { items, targetDeck, context } = params;
  const commands = bindDatabaseCommands(
    { importQuizFlashcards },
    context?.databaseName ? { databaseName: context.databaseName } : undefined
  );
  return commands.importQuizFlashcards({
    targetDeck:
      targetDeck.kind === "existing"
        ? { kind: "existing", deckId: targetDeck.deck.id }
        : targetDeck,
    cards: items.map(item => buildFlashcardInputFromQuizItem(item, context)),
  });
}
