import { describe, expect, it } from "vitest";
import { createDatabaseStore } from "../../DatabaseStore";
import PluginManager from "../../PluginManager";
import { builtInViewRegistry } from "../../views/builtInViewRegistry";
import type { CellPlugin, ColumnDef, FilterGroup, RowData, TableViewConfig } from "../../types";
import { rangeBetween } from "../selection";
import { resolveAutoFillDown, resolveFillTarget } from "../fill";
import { groupInitialCellValue } from "../tableGroups";
import { copyData, exportData } from "../../components/DataTransfer/exportRows";
import { neighborRowIds } from "../../components/RowDetailModal/utils";

function fixture() {
  const plugins = new PluginManager();
  plugins.registerPlugin({
    type: "value",
    name: "值",
    Renderer: () => null,
    Icon: () => null,
    getGroupKey: (row, column) => String(row[column.id]),
    sort: ({ a, b, direction }) => (Number(a) - Number(b)) * (direction === "asc" ? 1 : -1),
    filters: [
      { operator: "is", label: "等于", filter: (value, row, column) => row[column.id] === value },
    ],
  } as CellPlugin<unknown>);
  // 看板分组按 singleOption 字段能力判定，注册一个只声明能力的单选插件
  plugins.registerPlugin({
    type: "select",
    name: "单选",
    Renderer: () => null,
    capabilities: { singleOption: true },
  } as CellPlugin<unknown>);
  const columns: ColumnDef[] = [
    { id: "name", type: "value", title: "名称" },
    { id: "hidden", type: "value", title: "隐藏", hidden: true },
    { id: "score", type: "value", title: "分数" },
    { id: "group", type: "value", title: "分组" },
  ];
  const rows: RowData[] = [
    { id: "a", name: "apple", score: 3, group: "Y" },
    { id: "b", name: "berry", score: 2, group: "X" },
    { id: "c", name: "apricot", score: 1, group: "Y" },
    { id: "d", name: "dates", score: 2, group: "X" },
  ];
  const config: TableViewConfig = {
    columnOrder: columns.map(column => column.id),
    rowOrder: rows.map(row => row.id),
    sorts: [],
    filters: null,
    groupBy: null,
  };
  return {
    store: createDatabaseStore(columns, rows, config, [], undefined, plugins, builtInViewRegistry),
    plugins,
    rows,
  };
}

const filter = (fieldId: string, value: string): FilterGroup => ({
  id: fieldId,
  type: "group",
  logic: "and",
  children: [{ id: fieldId, type: "condition", fieldId, operator: "is", value }],
});

function multiSelectFixture(rowOrder?: string[]) {
  const { store, plugins } = fixture();
  plugins.registerPlugin({
    type: "multiSelect",
    name: "多选",
    Renderer: () => null,
    capabilities: { multiOption: true },
  } as CellPlugin<unknown>);
  store.getState().editColumn("group", {
    type: "multiSelect",
    config: {
      options: [
        { id: "X", name: "X" },
        { id: "Y", name: "Y" },
      ],
    },
  });
  store.getState().dispatch(
    {
      type: "rows.receive",
      rows: [
        { id: "a", name: "apple", group: ["Y"] },
        { id: "b", name: "berry", group: ["X", "Y"] },
        { id: "c", name: "cherry", group: ["Y"] },
      ],
    },
    "external"
  );
  store.getState().dispatch(
    {
      type: "view.receive",
      activate: true,
      view: {
        id: 1,
        name: "看板",
        type: "kanban",
        order: 0,
        config: {
          ...store.getState().viewConfig,
          ...(rowOrder ? { rowOrder } : {}),
          viewOptions: { kanban: { groupColumnId: "group" } },
        },
      },
    },
    "external"
  );
  return { store, plugins };
}

describe("统一查询投影", () => {
  it("多选看板只在分组中展开分身，导出、选择和详情导航每条记录只消费一次", () => {
    const { store, plugins } = multiSelectFixture();
    const { projection } = store.getState();
    expect(projection.groups.find(group => group.key === "Y")?.rows.map(row => row.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(projection.rowIds).toEqual(["b", "a", "c"]);
    expect(projection.rows.map(row => row.id)).toEqual(["b", "a", "c"]);
    expect(exportData(store, plugins, "view", true).rows.map(row => row[0])).toEqual([
      "berry",
      "apple",
      "cherry",
    ]);
    expect(copyData(store, plugins, "view", true).rowCount).toBe(3);
    expect(neighborRowIds(projection.rowIds, "b").next).toBe("a");
    expect(neighborRowIds(projection.rowIds, "a").next).toBe("c");
    expect(neighborRowIds(projection.rowIds, "c").next).toBeNull();
    store.getState().toggleAllRowsChecked();
    expect(store.getState().checkedRowIds).toEqual(["b", "a", "c"]);
    store.getState().setQuery({ filters: filter("name", "apple") });
    expect(store.getState().projection.allRows.map(row => row.id)).toEqual(["a"]);
  });

  it("多选分身首次出现在哪一列不影响同列上下重排的方向", () => {
    const { store } = multiSelectFixture();
    const groupRows = () =>
      store
        .getState()
        .projection.groups.find(group => group.key === "Y")
        ?.rows.map(row => row.id);
    store.getState().moveRow("a", "b");
    expect(groupRows()).toEqual(["b", "a", "c"]);
    store.getState().moveRow("a", "b");
    expect(groupRows()).toEqual(["a", "b", "c"]);
    store.getState().setViewOptions("kanban", {
      groupColumnId: "group",
      columnOrder: ["Y", "X"],
    });
    store.getState().moveRow("a", "b");
    expect(groupRows()).toEqual(["b", "a", "c"]);
  });

  it.each([
    {
      label: "向下移动",
      rowOrder: ["a", "b", "a"],
      before: ["a", "b", "c"],
      after: ["b", "a", "c"],
    },
    {
      label: "向上移动并保留未配置的行",
      rowOrder: ["missing", "b", "a", "b"],
      before: ["b", "a", "c"],
      after: ["a", "b", "c"],
    },
  ])("重复行序按首次出现排位，首轮拖动与投影方向一致（$label）", ({ rowOrder, before, after }) => {
    const { store } = multiSelectFixture(rowOrder);
    const groupRows = () =>
      store
        .getState()
        .projection.groups.find(group => group.key === "Y")
        ?.rows.map(row => row.id);
    expect(groupRows()).toEqual(before);
    store.getState().moveRow("a", "b");
    expect(groupRows()).toEqual(after);
    expect(store.getState().viewConfig.rowOrder).toEqual(after);
    store.getState().moveRow("a", "b");
    expect(groupRows()).toEqual(before);
  });

  it("折叠组只退出交互行序，汇总和导出仍保留完整筛选结果", () => {
    const { store, plugins } = fixture();
    store.getState().setGroupBy({ id: "g", fieldId: "group" });
    const x = store.getState().projection.groups.find(group => group.label === "X");
    if (!x) throw new Error("缺少 X 组");
    store.getState().setCheckedRowIds(["a", "b"]);
    store.getState().setViewOptions("table", { collapsedGroups: [x.key] });
    expect(store.getState().checkedRowIds).toEqual(["a"]);
    expect(store.getState().projection.allRows.map(row => row.id)).toEqual(["b", "d", "a", "c"]);
    expect(store.getState().projection.rowIds).toEqual(["a", "c"]);
    const projection = store.getState().projection;
    const source = { rowIds: ["a"], columnIds: ["score"] };
    expect(
      rangeBetween(projection, { rowId: "a", columnId: "score" }, { rowId: "c", columnId: "score" })
    ).toEqual({ rowIds: ["a", "c"], columnIds: ["score"] });
    expect(
      resolveFillTarget(projection, source, { rowId: "c", columnId: "score" })?.range.rowIds
    ).toEqual(["c"]);
    expect(resolveAutoFillDown(projection, source, projection.groups)?.range.rowIds).toEqual(["c"]);
    store.getState().selectCell("a", "score");
    store.getState().moveCellSelection("down");
    expect(store.getState().selectedCell?.rowId).toBe("c");
    store.getState().toggleAllRowsChecked();
    expect(store.getState().checkedRowIds).toEqual(["a", "c"]);
    expect(exportData(store, plugins, "view", true).rows).toHaveLength(4);
    store.getState().requestCellReveal({ rowId: "b", columnId: "score" });
    expect(store.getState().projection.rowIds).toEqual(["b", "d", "a", "c"]);
    expect(store.getState().cellRevealRequest).toMatchObject({ rowId: "b", columnId: "score" });
    expect(store.getState().detailRequest).toBeNull();
  });

  it("折叠选区端点后清除失效状态，组身份不跨字段或视图复用，删除组清理折叠键", () => {
    const { store } = fixture();
    store.getState().setGroupBy({ id: "g", fieldId: "group" });
    const x = store.getState().projection.groups.find(group => group.label === "X");
    if (!x) throw new Error("缺少 X 组");
    store.getState().selectCell("b", "score");
    store.getState().startEditing("b", "score");
    store.getState().setViewOptions("table", { collapsedGroups: [x.key], keep: "other-option" });
    expect(store.getState().selectedCell).toBeNull();
    expect(store.getState().editingCell).toBeNull();
    store.getState().setFilters(filter("group", "Y"));
    expect(store.getState().viewConfig.viewOptions?.table).toMatchObject({
      collapsedGroups: [x.key],
    });
    store.getState().setFilters(null);
    const config = store.getState().viewConfig;
    store.getState().dispatch(
      {
        type: "view.receive",
        view: { id: 8, name: "Gallery", type: "gallery", order: 0, config },
        activate: true,
      },
      "external"
    );
    expect(store.getState().projection.rowIds).toContain("b");
    store.getState().dispatch(
      {
        type: "view.receive",
        view: { id: 9, name: "Table", type: "table", order: 1, config },
        activate: true,
      },
      "external"
    );
    expect(store.getState().projection.rowIds).not.toContain("b");
    store.getState().deleteRows(["b", "d"]);
    expect(store.getState().viewConfig.viewOptions?.table).toMatchObject({
      collapsedGroups: [],
      keep: "other-option",
    });
    store.getState().undo();
    store.getState().setViewOptions("table", { collapsedGroups: [x.key] });
    store.getState().setGroupBy({ id: "g2", fieldId: "name" });
    expect(store.getState().projection.rowIds).toContain("b");
    expect(store.getState().viewConfig.viewOptions?.table).toMatchObject({ collapsedGroups: [] });
  });

  it("真实空值与空值同名文本分别分组，新增默认值保留文本", () => {
    const { store } = fixture();
    const column = store.getState().columns.find(item => item.id === "group");
    if (!column) throw new Error("缺少分组字段");
    store.getState().dispatch(
      {
        type: "dataset.receive",
        columns: store.getState().columns,
        rows: [
          { id: "empty", group: null },
          { id: "literal-null", group: "null" },
          { id: "literal-undefined", group: "undefined" },
          { id: "literal-label", group: "未分组" },
        ],
      },
      "external"
    );
    store.getState().setGroupBy({ id: "g", fieldId: "group" });
    const groups = store.getState().projection.groups;
    expect(
      Object.fromEntries(groups.map(group => [group.rows[0].id, group.rows.map(row => row.id)]))
    ).toEqual({
      "literal-null": ["literal-null"],
      "literal-undefined": ["literal-undefined"],
      "literal-label": ["literal-label"],
      empty: ["empty"],
    });
    expect(groups.at(-1)?.empty).toBe(true);
    const literal = groups.find(group => group.rows[0].id === "literal-null");
    if (!literal) throw new Error("缺少文本 null 组");
    expect(groupInitialCellValue(column, literal)).toBe("null");
  });
  it("隐藏列不改变拖拽目标身份，列重排后键盘使用新的可见列序", () => {
    const { store } = fixture();
    store.getState().moveColumn("name", "score");
    expect(store.getState().viewConfig.columnOrder).toEqual(["hidden", "score", "name", "group"]);
    expect(store.getState().projection.columnIds).toEqual(["score", "name", "group"]);
    store.getState().selectCell("a", "score");
    store.getState().moveCellSelection("right");
    expect(store.getState().selectedCell).toEqual({ rowId: "a", columnId: "name" });
  });
  it("视图切换原子更新配置和投影，重命名和重排不恢复过期配置", () => {
    const { store } = fixture();
    const config = store.getState().viewConfig;
    const view = (id: number, rowOrder: string[]) => ({
      id,
      name: String(id),
      type: "table" as const,
      order: id,
      config: { ...config, rowOrder },
    });
    store
      .getState()
      .dispatch(
        { type: "view.receive", view: view(1, ["a", "b", "c", "d"]), activate: true },
        "external"
      );
    store
      .getState()
      .dispatch({ type: "view.receive", view: view(2, ["d", "c", "b", "a"]) }, "external");
    store.getState().setFilters(filter("group", "Y"));
    store.getState().selectCell("a", "name");
    store.getState().setActiveViewId(2);
    expect(store.getState().projection.rowIds).toEqual(["d", "c", "b", "a"]);
    expect(store.getState().selectedCell).toBeNull();
    store.getState().setActiveViewId(1);
    expect(store.getState().projection.rowIds).toEqual(["a", "c"]);
    const current = store.getState().views.find(view => view.id === 1)!;
    store
      .getState()
      .dispatch({ type: "view.receive", view: { ...current, name: "新名字" } }, "external");
    store.getState().dispatch({ type: "views.reorder", ids: [2, 1] });
    expect(store.getState().projection.rowIds).toEqual(["a", "c"]);
    store.getState().dispatch({ type: "view.remove", id: 1 }, "external");
    expect(store.getState().activeViewId).toBe(2);
    expect(store.getState().projection.rowIds).toEqual(["d", "c", "b", "a"]);
  });

  it("看板列顺序与组内行序由核心统一投影，重排仍按记录 ID", () => {
    const { store } = fixture();
    store.getState().editColumn("group", {
      type: "select",
      config: {
        options: [
          { id: "X", name: "X" },
          { id: "Y", name: "Y" },
          { id: "Z", name: "Z" },
        ],
      },
    });
    const view = {
      id: 1,
      name: "看板",
      type: "kanban" as const,
      order: 0,
      config: {
        ...store.getState().viewConfig,
        viewOptions: { kanban: { groupColumnId: "group", columnOrder: ["Y", "X", "Z"] } },
      },
    };
    store.getState().dispatch({ type: "view.receive", view, activate: true }, "external");
    expect(store.getState().projection.rowIds).toEqual(["a", "c", "b", "d"]);
    expect(store.getState().projection.groups.map(group => group.label)).toEqual(["Y", "X", "Z"]);
    store.getState().setQuery({ searchResults: ["d", "c", "b", "a"], grouping: "none" });
    expect(store.getState().projection.rowIds).toEqual(["c", "a", "d", "b"]);
    store.getState().selectCell("a", "name");
    store.getState().moveCellSelection("down");
    expect(store.getState().selectedCell?.rowId).toBe("d");
    store.getState().setQuery({ searchResults: null });
    store.getState().moveRow("a", "c");
    expect(store.getState().projection.rowIds).toEqual(["c", "a", "b", "d"]);
  });

  it("日历视图禁用通用分组：groupBy 已设置也不产出分组，切回表格恢复", () => {
    const { store } = fixture();
    store.getState().setGroupBy({ id: "grouping", fieldId: "group" });
    expect(store.getState().projection.grouped).toBe(true);

    const view = {
      id: 1,
      name: "日历",
      type: "calendar" as const,
      order: 0,
      config: store.getState().viewConfig,
    };
    store.getState().dispatch({ type: "view.receive", view, activate: true }, "external");
    expect(store.getState().projection.grouped).toBe(false);
    expect(store.getState().projection.groups).toHaveLength(1);
    expect(store.getState().projection.groups[0].key).toBe("__all__");

    store.getState().dispatch(
      {
        type: "view.receive",
        view: { ...view, id: 2, name: "表格", type: "table" as const },
        activate: true,
      },
      "external"
    );
    expect(store.getState().projection.grouped).toBe(true);
    expect(store.getState().projection.groups.map(group => group.label)).toEqual(["X", "Y"]);
  });

  it("过滤、文本搜索、排序、隐藏列与键盘消费同一结果", () => {
    const { store } = fixture();
    store.getState().setFilters(filter("group", "Y"));
    store.getState().setQuery({ text: "ap" });
    expect(store.getState().projection.canReorder).toBe(false);
    store
      .getState()
      .setSorts([{ id: "score-sort", fieldId: "score", direction: "asc", priority: 0 }]);
    expect(store.getState().projection.rowIds).toEqual(["c", "a"]);
    store.getState().selectCell("c", "name");
    store.getState().moveCellSelection("down");
    expect(store.getState().selectedCell).toEqual({ rowId: "a", columnId: "name" });
    store.getState().moveCellSelection("right");
    expect(store.getState().selectedCell).toEqual({ rowId: "a", columnId: "score" });
    store.getState().setQuery({ filters: filter("name", "apricot") });
    expect(store.getState().projection.rowIds).toEqual(["c"]);
    expect(store.getState().selectedCell).toBeNull();
  });

  it("相关性和分组策略独立，清空会话查询恢复保存的视图", () => {
    const { store } = fixture();
    store.getState().setGroupBy({ id: "grouping", fieldId: "group" });
    store
      .getState()
      .setSorts([{ id: "score-sort", fieldId: "score", direction: "asc", priority: 0 }]);
    const saved = store.getState().viewConfig;
    expect(store.getState().projection.rowIds).toEqual(["b", "d", "c", "a"]);
    store.getState().setQuery({ searchResults: ["a", "d", "b", "c"], grouping: "none" });
    expect(store.getState().projection.rowIds).toEqual(["a", "d", "b", "c"]);
    expect(store.getState().projection.canReorder).toBe(false);
    store.getState().setQuery({ grouping: "view" });
    expect(store.getState().projection.rowIds).toEqual(["d", "b", "a", "c"]);
    store.getState().selectCell("b", "name");
    store.getState().moveCellSelection("down");
    expect(store.getState().selectedCell?.rowId).toBe("a");
    store.getState().setQuery({ searchResults: null });
    expect(store.getState().viewConfig).toBe(saved);
    expect(store.getState().projection.rowIds).toEqual(["b", "d", "c", "a"]);
  });

  it("过滤后按 ID 拖拽不会错改隐藏行，排序和相关性模式拒绝手动重排", () => {
    const { store } = fixture();
    store.getState().setQuery({ filters: filter("group", "Y") });
    store.getState().moveRow("a", "c");
    expect(store.getState().projection.rowIds).toEqual(["c", "a"]);
    expect(store.getState().viewConfig.rowOrder).toEqual(["b", "c", "a", "d"]);
    store.getState().moveRow("b", "a");
    expect(store.getState().viewConfig.rowOrder).toEqual(["b", "c", "a", "d"]);
    store.getState().setQuery({ searchResults: ["a", "c"] });
    store.getState().moveRow("a", "c");
    expect(store.getState().projection.rowIds).toEqual(["a", "c"]);
    expect(store.getState().viewConfig.rowOrder).toEqual(["b", "c", "a", "d"]);
  });

  it("纯选择不重复查询，变更命令携带来源与字段差量", () => {
    const { store, rows } = fixture();
    const projection = store.getState().projection;
    store.getState().selectCell("a", "name");
    expect(store.getState().projection).toBe(projection);
    store.getState().updateCellValue("a", "name", "本地草稿");
    expect(store.getState().lastChange).toMatchObject({
      source: "user",
      rows: { upsert: [{ id: "a", name: "本地草稿" }], remove: [] },
    });
    store.getState().dispatch(
      {
        type: "rows.receive",
        rows: rows.map(row => (row.id === "a" ? { ...row, score: 9 } : row)),
      },
      "external"
    );
    expect(store.getState().rows[0]).toMatchObject({ name: "本地草稿", score: 9 });
    expect(store.getState().lastChange).toMatchObject({
      source: "external",
      rows: { upsert: [{ id: "a", score: 9 }], remove: [] },
    });
  });
});

it("定位视图外的问题格打开行详情，可见格交给虚拟列表且不改变视图范围", () => {
  const { store } = fixture();
  store.getState().setFilters(filter("group", "X"));
  const view = store.getState().viewConfig;
  const query = store.getState().query;
  store.getState().requestCellReveal({ rowId: "a", columnId: "score" });
  expect(store.getState().detailRequest).toMatchObject({ rowId: "a" });
  expect(store.getState().projection.rowIds).toEqual(["b", "d"]);
  store.getState().requestCellReveal({ rowId: "b", columnId: "score" });
  expect(store.getState().cellRevealRequest).toMatchObject({ rowId: "b", columnId: "score" });
  expect(store.getState().selectedCell).toEqual({ rowId: "b", columnId: "score" });
  expect(store.getState().projection.rowIds).toEqual(["b", "d"]);
  expect(store.getState().viewConfig).toEqual(view);
  expect(store.getState().query).toEqual(query);
});

it("按视图显隐列保护主列、收敛选区并在删列与重排时保持一致", () => {
  const { store } = fixture();
  store.getState().editColumn("name", { isPrimary: true });

  // 尝试隐藏主列被忽略，隐藏普通列生效且清除落在该列上的选区
  store.getState().selectCell("a", "score");
  store.getState().toggleColumnHidden("name");
  expect(store.getState().projection.columnIds).toContain("name");
  expect(store.getState().viewConfig.hiddenColumnIds).toBeUndefined();

  store.getState().toggleColumnHidden("score");
  expect(store.getState().viewConfig.hiddenColumnIds).toEqual(["score"]);
  expect(store.getState().projection.columnIds).toEqual(["name", "group"]);
  expect(store.getState().selectedCell).toBeNull();

  // 全部隐藏仅保留主列；删除隐藏列不影响当前显示列
  store.getState().setHiddenColumnIds(["name", "score", "group", "missing"]);
  expect(store.getState().viewConfig.hiddenColumnIds).toEqual(["score", "group"]);
  expect(store.getState().projection.columnIds).toEqual(["name"]);

  store.getState().deleteColumn("score");
  expect(store.getState().projection.columnIds).toEqual(["name"]);

  // 恢复显示后精准重排（允许主列参与排序）
  store.getState().setHiddenColumnIds([]);
  expect(store.getState().projection.columnIds).toEqual(["name", "group"]);
  store.getState().reorderColumn("group", "name", "before");
  expect(store.getState().projection.columnIds).toEqual(["group", "name"]);
  store.getState().reorderColumn("group", "name", "after");
  expect(store.getState().projection.columnIds).toEqual(["name", "group"]);
});
