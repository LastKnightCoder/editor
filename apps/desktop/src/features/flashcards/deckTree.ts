import { buildDeckTree, getDeckAncestors } from "@tau/shared/flashcard-schedule";
import type { FlashcardDeck } from "@/types";

export function deckPathLabel(deckId: number, decks: readonly FlashcardDeck[]): string {
  const chain = getDeckAncestors(decks, deckId);
  return chain.map(d => d.name).join(" / ");
}

export interface FlatDeckOption {
  deck: FlashcardDeck;
  /** 0 = 顶层，1 = 二级，2 = 三级 */
  depth: number;
  path: string;
}

/** 按树形顺序展平卡组，便于 @tau/ui Select、移动菜单与自定义学习范围选择器共用 */
export function flattenDeckTree(decks: readonly FlashcardDeck[]): FlatDeckOption[] {
  const nodes = buildDeckTree(decks);
  return nodes.map(node => ({
    deck: node.deck,
    depth: node.depth,
    path: deckPathLabel(node.deck.id, decks),
  }));
}
