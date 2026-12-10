import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Flashcard, FlashcardDeck } from "@/types";
import type { GeneratedFlashcard } from "../hooks/useFlashcardGeneration";
const ipc = vi.hoisted(() => ({
  decks: vi.fn(),
  cards: vi.fn(),
  semantic: vi.fn(async () => ({})),
}));
vi.mock("@/commands/flashcard", () => ({
  listFlashcardDecks: ipc.decks,
  listFlashcards: ipc.cards,
  computeFlashcardSemanticDedup: ipc.semantic,
}));
import { useFlashcardAiDedup } from "../hooks/useFlashcardAiDedup";

it("真实摘要卡参与去重，切换卡组时不沿用旧组匹配", async () => {
  const deck = (id: number): FlashcardDeck => ({
    id,
    name: `组 ${id}`,
    description: "",
    coverColor: "",
    emoji: "",
    sortOrder: 0,
    meta: null,
    createTime: 0,
    updateTime: 0,
  });
  ipc.decks.mockResolvedValue([deck(1), deck(2)]);
  const summary: Flashcard = {
    id: 9,
    deckId: 1,
    type: "qa",
    prompt: [],
    detail: [],
    data: {},
    isSummary: true,
    promptPreview: "什么是 TLB？",
    answerPreview: "快表",
    tags: [],
    difficulty: "standard",
    status: "new",
    dueTime: 0,
    lastReviewTime: null,
    reviewCount: 0,
    memoryStability: null,
    memoryDifficulty: null,
    references: [],
    createTime: 0,
    updateTime: 0,
  };
  ipc.cards.mockResolvedValue([summary]);
  const generatedCards: GeneratedFlashcard[] = [
    {
      id: "candidate",
      type: "qa",
      prompt: [{ type: "paragraph", children: [{ type: "formatted", text: "什么是 TLB？" }] }],
      detail: [],
      data: { answer: "快表" },
      difficulty: "standard",
      tags: [],
      selected: true,
    },
  ];
  let selectedDeck = deck(1);
  let current: ReturnType<typeof useFlashcardAiDedup> | undefined;
  function Probe() {
    current = useFlashcardAiDedup({
      open: true,
      database: "A",
      selectedDeck,
      generatedCards,
      isGenerating: false,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Probe />));
    await vi.waitFor(() => expect(current?.dedupMatches.candidate?.verdict).toBe("duplicate"));
    let release: (cards: Flashcard[]) => void = () => undefined;
    ipc.cards.mockImplementation(
      () =>
        new Promise<Flashcard[]>(resolve => {
          release = resolve;
        })
    );
    selectedDeck = deck(2);
    await act(async () => root.render(<Probe />));
    expect(current?.dedupMatches.candidate?.matchedCard).toBeUndefined();
    expect(current?.dedupReady).toBe(false);
    await act(async () => release([]));
    expect(current?.dedupReady).toBe(true);
    expect(current?.resolutions.candidate).toBe("add");
  } finally {
    await act(async () => root.unmount());
  }
});
