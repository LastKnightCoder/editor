import { useMemo, useState } from "react";
import type { ICard } from "@/types";
import { sortCardList, type CardListSort } from "./listModel";

export function useCardListOrder(cards: ICard[], sort: CardListSort, query: string) {
  const [ordering, setOrdering] = useState({ query, overridden: false });
  if (ordering.query !== query) setOrdering({ query, overridden: false });
  const relevanceOrder = Boolean(query) && !ordering.overridden;
  const rows = useMemo(
    () => (relevanceOrder ? cards : sortCardList(cards, sort)),
    [cards, sort, relevanceOrder]
  );
  return { rows, relevanceOrder, overrideSort: () => setOrdering({ query, overridden: true }) };
}
