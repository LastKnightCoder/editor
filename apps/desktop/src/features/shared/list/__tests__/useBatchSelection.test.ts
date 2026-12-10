import { describe, expect, it } from "vitest";
import { pruneSelection, toggleSelectionGroup, toggleSelectionRange } from "../useBatchSelection";

describe("useBatchSelection pure helpers", () => {
  it("Shift 连选按当前可见顺序双向覆盖区间，且保留原锚点", () => {
    const visible = [10, 20, 30, 40, 50];
    const first = toggleSelectionRange(new Set<number>(), visible, 20, null, false);
    expect([...first.selected]).toEqual([20]);
    expect(first.anchor).toBe(20);

    // 向下区间连选 20 -> 40
    const down = toggleSelectionRange(first.selected, visible, 40, first.anchor, true);
    expect([...down.selected]).toEqual([20, 30, 40]);
    expect(down.anchor).toBe(20);

    // 向上区间连选 20 -> 10
    const up = toggleSelectionRange(down.selected, visible, 10, down.anchor, true);
    expect([...up.selected].sort((a, b) => a - b)).toEqual([10, 20, 30, 40]);
  });

  it("筛选缩窄可见集合时剔除不可见勾选，集合无变化时返回原引用", () => {
    const selected = new Set([1, 2, 3]);
    expect(pruneSelection(selected, [1, 2, 3, 4])).toBe(selected);

    const pruned = pruneSelection(selected, [2, 4]);
    expect([...pruned]).toEqual([2]);
  });

  it("分组切换在组内部分勾选时补齐整组，已全选时取消整组且不影响其他组", () => {
    const initial = new Set([1, 99]);
    const filled = toggleSelectionGroup(initial, [1, 2, 3]);
    expect([...filled].sort((a, b) => a - b)).toEqual([1, 2, 3, 99]);

    const cleared = toggleSelectionGroup(filled, [1, 2, 3]);
    expect([...cleared]).toEqual([99]);
  });
});
