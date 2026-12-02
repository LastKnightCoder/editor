import { describe, expect, it } from "vitest";
import { createDatabaseStore } from "../../DatabaseStore";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../types";
import { emptyCellChanges } from "../cellChanges";
import { cloneRowsForDuplicate } from "../duplicate";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as unknown as CellPlugin<unknown>[]);
// 注册一个声明 contentRefs 的富文本测试插件以验证富文本单元格边界
plugins.registerPlugin({
  type: "rich-text",
  name: "富文本",
  editable: true,
  Renderer: () => null,
  model: {
    type: "rich-text",
    toText: () => "",
    contentRefs: value =>
      Array.isArray(value)
        ? value
            .map(item =>
              item && typeof item === "object" ? (item as { contentId?: number }).contentId : null
            )
            .filter((id): id is number => typeof id === "number" && id > 0)
        : [],
  },
});

const columns: ColumnDef[] = [
  { id: "title", title: "书名", type: "text", isPrimary: true },
  { id: "tags", title: "标签", type: "multiSelect" },
  { id: "calc", title: "公式", type: "formula", config: { formula: "" } },
  { id: "rt", title: "笔记", type: "rich-text" },
];

const sourceRow: RowData = {
  id: "r1",
  title: "挪威的森林",
  tags: ["t1", "t2"],
  calc: 99,
  rt: [{ id: "item-1", title: "摘录", contentId: 42 }],
};

describe("duplicate core", () => {
  it("深拷贝普通字段、跳过派生列，并合并宿主克隆出的私有字段补丁", () => {
    let seq = 0;
    const [copy] = cloneRowsForDuplicate(
      [sourceRow],
      columns,
      plugins,
      [{ id: "ignored", rt: [{ id: "item-2", title: "摘录", contentId: 142 }], bodyRef: 117 }],
      () => `id-${++seq}`
    );

    expect(copy.id).toBe("id-1");
    expect(copy.title).toBe("挪威的森林");
    expect(copy.tags).toEqual(["t1", "t2"]);
    expect(copy.tags).not.toBe(sourceRow.tags);
    expect("calc" in copy).toBe(false);
    expect(copy.rt).toEqual([{ id: "item-2", title: "摘录", contentId: 142 }]);
    expect(copy.bodyRef).toBe(117);
  });

  it("无宿主补丁时清空含 contentRefs 的单元格，避免共享引用", () => {
    const [copy] = cloneRowsForDuplicate([sourceRow], columns, plugins, undefined, () => "copy-1");
    expect(copy.rt).toBeNull();
  });

  it("缺失字段插件时不把无法识别的正文引用复制到新行", () => {
    const withoutExtension = new PluginManager();
    withoutExtension.registerPlugins(builtInPlugins as unknown as CellPlugin<unknown>[]);
    const [copy] = cloneRowsForDuplicate([sourceRow], columns, withoutExtension);
    expect(copy.rt).toBeNull();
    expect(sourceRow.rt).toEqual([{ id: "item-1", title: "摘录", contentId: 42 }]);
  });
});

describe("DatabaseStore batch state contracts", () => {
  it("applyCellChanges 支持紧贴指定行后插入并一步撤销复原", () => {
    const store = createDatabaseStore(
      [{ id: "title", title: "书名", type: "text", isPrimary: true }],
      [
        { id: "r1", title: "一" },
        { id: "r2", title: "二" },
        { id: "r3", title: "三" },
      ],
      undefined,
      undefined,
      undefined,
      plugins
    );

    const changes = emptyCellChanges();
    changes.insertRows.push({ id: "r1_copy", title: "一" });
    store.getState().applyCellChanges(changes, { insertAfterRowId: "r1" });

    expect(store.getState().projection.rowIds).toEqual(["r1", "r1_copy", "r2", "r3"]);
    store.getState().undo();
    expect(store.getState().projection.rowIds).toEqual(["r1", "r2", "r3"]);
  });

  it("replaceHistory 替换栈顶撤销快照而不增加撤销步数", () => {
    const store = createDatabaseStore(
      [{ id: "pages", title: "页数", type: "number" }],
      [
        { id: "r1", pages: 100 },
        { id: "r2", pages: null },
        { id: "r3", pages: null },
      ],
      undefined,
      undefined,
      undefined,
      plugins
    );

    const first = emptyCellChanges();
    first.patches.push(
      { rowId: "r2", columnId: "pages", value: 100 },
      { rowId: "r3", columnId: "pages", value: 100 }
    );
    store.getState().applyCellChanges(first);
    const indexAfterFill = store.getState().historyIndex;
    const revisionAfterFill = store.getState().historyRevision;

    const switched = emptyCellChanges();
    switched.patches.push(
      { rowId: "r2", columnId: "pages", value: 101 },
      { rowId: "r3", columnId: "pages", value: 102 }
    );
    store.getState().applyCellChanges(switched, { replaceHistory: revisionAfterFill });

    expect(store.getState().historyIndex).toBe(indexAfterFill);
    expect(store.getState().rows.map(r => r.pages)).toEqual([100, 101, 102]);
    store.getState().undo();
    expect(store.getState().rows.map(r => r.pages)).toEqual([100, null, null]);
    store.getState().redo();
    expect(store.getState().rows.map(r => r.pages)).toEqual([100, 101, 102]);
  });

  it("历史栈满后其他编辑使填充失效，过期模式不能覆盖另一项撤销记录", () => {
    const store = createDatabaseStore(
      [{ id: "n", title: "数字", type: "number" }],
      [
        { id: "a", n: 1 },
        { id: "b", n: null },
      ],
      undefined,
      undefined,
      undefined,
      plugins
    );
    for (let value = 0; value < 60; value++) store.getState().updateCellValue("a", "n", value);
    const fill = emptyCellChanges();
    fill.patches.push({ rowId: "b", columnId: "n", value: 59 });
    store.getState().applyCellChanges(fill);
    const revision = store.getState().historyRevision;
    store.getState().setLastFill({
      source: { rowIds: ["a"], columnIds: ["n"] },
      target: { direction: "down", range: { rowIds: ["b"], columnIds: ["n"] } },
      sourceSnapshot: new Map([["a:n", 59]]),
      mode: "copy",
      modes: ["copy", "series"],
      historyRevision: revision,
    });
    store.getState().editColumn("n", { title: "重命名" });
    expect(store.getState().lastFill).toBeNull();
    const stale = emptyCellChanges();
    stale.patches.push({ rowId: "b", columnId: "n", value: 60 });
    store.getState().applyCellChanges(stale, { replaceHistory: revision });
    expect(store.getState().rows[1].n).toBe(59);
    store.getState().undo();
    expect(store.getState().columns[0].title).toBe("数字");
    expect(store.getState().rows[1].n).toBe(59);
    store.getState().undo();
    expect(store.getState().rows[1].n).toBeNull();
    store.getState().redo();
    store.getState().redo();
    expect(store.getState().rows[1].n).toBe(59);
    expect(store.getState().columns[0].title).toBe("重命名");
  });

  it.each(["edit", "undo", "external", "view"])("%s 后复制反馈不能再撤销旧操作", action => {
    const store = createDatabaseStore(
      [{ id: "title", title: "标题", type: "text" }],
      [{ id: "a", title: "源" }],
      undefined,
      undefined,
      undefined,
      plugins
    );
    const changes = emptyCellChanges();
    changes.insertRows.push({ id: "copy", title: "源" });
    store.getState().applyCellChanges(changes);
    store.getState().setBatchFeedback({ kind: "duplicated", count: 1, nonce: 1 });
    if (action === "edit") store.getState().updateCellValue("copy", "title", "改值");
    if (action === "undo") store.getState().undo();
    if (action === "external")
      store
        .getState()
        .dispatch(
          { type: "rows.apply", changes: { upsert: [{ id: "a", title: "远端" }], remove: [] } },
          "external"
        );
    if (action === "view")
      store.getState().setSorts([{ id: "sort", fieldId: "title", direction: "asc", priority: 0 }]);
    expect(store.getState().batchFeedback).toBeNull();
  });

  it("勾选行与单元格选区严格互斥", () => {
    const store = createDatabaseStore(
      [{ id: "title", title: "书名", type: "text" }],
      [
        { id: "r1", title: "一" },
        { id: "r2", title: "二" },
        { id: "r3", title: "三" },
      ],
      undefined,
      undefined,
      undefined,
      plugins
    );

    store.getState().selectCell("r1", "title");
    expect(store.getState().selectedCell).toEqual({ rowId: "r1", columnId: "title" });

    store.getState().toggleRowChecked("r1");
    expect(store.getState().checkedRowIds).toEqual(["r1"]);
    expect(store.getState().selectedCell).toBeNull();

    // Shift 连选 r1..r3
    store.getState().toggleRowChecked("r3", true);
    expect(store.getState().checkedRowIds).toEqual(["r1", "r2", "r3"]);

    // 点选单元格时自动清空勾选
    store.getState().selectCell("r2", "title");
    expect(store.getState().checkedRowIds).toEqual([]);
    expect(store.getState().selectedCell).toEqual({ rowId: "r2", columnId: "title" });
  });
});
