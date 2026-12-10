import { create } from "zustand";
import { openPage } from "@/services/page-navigation";

export interface FlashcardPracticeRequest {
  id: number;
  title: string;
  cardIds: number[];
  deckId?: number | null;
}

const useFlashcardPracticeBridge = create<{
  pending: FlashcardPracticeRequest | null;
}>(() => ({ pending: null }));

let nextPracticeRequestId = 0;

/**
 * 从 AI 对话卡片或其他模块一键启动闪卡专项练习（practiceOnly，不改 FSRS 排期）。
 * FlashcardsView 挂载或处于保活栈顶时立即消费该请求并进入练习会话。
 */
export function requestFlashcardPractice(input: {
  title: string;
  cardIds: number[];
  deckId?: number | null;
}): void {
  const validIds = [...new Set(input.cardIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (validIds.length === 0) return;
  useFlashcardPracticeBridge.setState({
    pending: {
      id: ++nextPracticeRequestId,
      title: input.title.trim() || "专项练习",
      cardIds: validIds,
      deckId: input.deckId ?? null,
    },
  });
  openPage("review", input.deckId ? { deckId: input.deckId } : {});
}

export function usePendingFlashcardPractice(): FlashcardPracticeRequest | null {
  return useFlashcardPracticeBridge(state => state.pending);
}

export function consumeFlashcardPractice(requestId: number): void {
  useFlashcardPracticeBridge.setState(state =>
    state.pending?.id === requestId ? { pending: null } : state
  );
}
