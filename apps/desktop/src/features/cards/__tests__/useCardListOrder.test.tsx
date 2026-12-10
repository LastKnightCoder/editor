import { act, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { PageProvider } from "@/page/PageProvider";
import { useCardListOrder } from "../useCardListOrder";
import {
  useBatchSelection,
  type BatchSelectionController,
} from "@/features/shared/list/useBatchSelection";
import type { ICard } from "@/types/card";
import type { CardListSort } from "../listModel";
import { definePage } from "@/page/definePage";

definePage({ key: "card-list-order-test", label: "测试", params: {}, component: () => null });

it("搜索结果改用列排序后，Shift 连选沿同一份呈现顺序，换查询恢复相关性排序", async () => {
  const card = (id: number, count: number): ICard => ({
    id,
    count,
    contentId: id,
    content: [],
    tags: [],
    isTop: false,
    linkCount: 0,
    create_time: 1,
    update_time: 1,
  });
  const cards = [card(1, 20), card(2, 10), card(3, 30)];
  let api: {
    order: ReturnType<typeof useCardListOrder>;
    selection: BatchSelectionController<number>;
  } | null = null;
  const current = () => {
    if (!api) throw new Error("列表尚未挂载");
    return api;
  };
  function Probe({ sort, query }: { sort: CardListSort; query: string }) {
    const order = useCardListOrder(cards, sort, query);
    const ids = useMemo(() => order.rows.map(item => item.id), [order.rows]);
    api = { order, selection: useBatchSelection(ids) };
    return null;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = (sort: CardListSort, query: string) =>
    act(async () =>
      root.render(
        <PageProvider initialKey="card-list-order-test">
          <Probe sort={sort} query={query} />
        </PageProvider>
      )
    );
  try {
    await render("created", "查询 A");
    act(() => current().order.overrideSort());
    await render("words", "查询 A");
    expect(current().order.rows.map(item => item.id)).toEqual([3, 1, 2]);
    act(() => current().selection.toggle(3));
    act(() => current().selection.toggle(2, true));
    expect([...current().selection.selected]).toEqual([3, 1, 2]);
    await render("words", "查询 B");
    expect(current().order.rows.map(item => item.id)).toEqual([1, 2, 3]);
  } finally {
    await act(async () => root.unmount());
  }
});
