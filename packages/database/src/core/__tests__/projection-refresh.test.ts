import { describe, expect, it } from "vitest";
import { createDatabaseStore } from "../../DatabaseStore";
import PluginManager from "../../PluginManager";
import { builtInViewRegistry } from "../../views/builtInViewRegistry";
import type { CellPlugin } from "../../types";

describe("projection.refresh 命令契约", () => {
  it("外部标题缓存更新后刷新排序投影，且不破坏撤销栈", () => {
    const titles = new Map<string, string>([
      ["k1", "乙"],
      ["k2", "甲"],
    ]);
    const dynamicPlugin: CellPlugin<unknown> = {
      type: "dyn",
      name: "动态",
      Renderer: () => null,
      sort: ({ rowA, rowB, column, direction }) => {
        const a = titles.get(String(rowA[column.id])) ?? "";
        const b = titles.get(String(rowB[column.id])) ?? "";
        return a.localeCompare(b, "zh-CN") * (direction === "asc" ? 1 : -1);
      },
    };
    const plugins = new PluginManager();
    plugins.registerPlugin(dynamicPlugin);
    const sorts = [{ id: "s1", fieldId: "c1", direction: "asc" as const, priority: 0 }];
    const viewConfig = { columnOrder: ["c1"], rowOrder: ["r1", "r2"], sorts };
    const store = createDatabaseStore(
      [{ id: "c1", title: "引用", type: "dyn", isPrimary: true }],
      [
        { id: "r1", c1: "k1" },
        { id: "r2", c1: "k2" },
      ],
      viewConfig,
      [{ id: 1, name: "表格", type: "table", order: 0, config: viewConfig }],
      1,
      plugins,
      builtInViewRegistry
    );

    // 初始顺序：甲(r2) 在 乙(r1) 之前
    expect(store.getState().projection.rowIds).toEqual(["r2", "r1"]);

    // 做一次用户编辑以产生可撤销历史
    store.getState().addRow({ id: "r3", c1: "k1" });
    expect(store.getState().historyIndex).toBe(1);

    // 外部标题变化：k1 改为 "阿"（排在 "甲" 前面）
    titles.set("k1", "阿");
    store.getState().dispatch({ type: "projection.refresh" }, "external");

    expect(store.getState().projection.rowIds).toEqual(["r1", "r3", "r2"]);
    // 刷新投影不得清空既有撤销栈
    expect(store.getState().historyIndex).toBe(1);
    store.getState().undo();
    expect(store.getState().projection.rowIds).toEqual(["r1", "r2"]);
  });
});
