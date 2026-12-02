import { describe, expect, it } from "vitest";
import { createDatabaseStore } from "../../DatabaseStore";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../types";
import type { RowGroup } from "../../views/types";
import {
  TABLE_GROUP_HEADER_HEIGHT,
  TABLE_GROUP_SPACER_HEIGHT,
  TABLE_ROW_HEIGHT,
  buildTableVirtualItems,
  canAddRowInGroup,
  groupInitialCellValue,
  nextUniqueColumnTitle,
} from "../tableGroups";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as unknown as CellPlugin<unknown>[]);

const localDate = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();

const statusCol: ColumnDef = {
  id: "status",
  title: "状态",
  type: "select",
  config: { options: [{ id: "done", name: "读完", color: "green" }] },
};
const dateCol: ColumnDef = { id: "date", title: "读完日期", type: "date" };
const formulaCol: ColumnDef = {
  id: "calc",
  title: "公式",
  type: "formula",
  config: { formula: "" },
};

describe("buildTableVirtualItems", () => {
  const groups: RowGroup[] = [
    {
      key: "done",
      label: "done",
      column: statusCol,
      rows: [
        { id: "r1", status: "done" },
        { id: "r2", status: "done" },
      ],
    },
    { key: "doing", label: "doing", column: statusCol, rows: [{ id: "r3", status: "doing" }] },
    { key: "want", label: "want", column: statusCol, rows: [{ id: "r4", status: "want" }] },
  ];

  it("展开组后下一组表头带 16px 上留白，连续折叠组紧凑 40px 并省略全部行", () => {
    const items = buildTableVirtualItems(groups, true, new Set(["doing", "want"]));

    expect(
      items.map(item =>
        item.type === "group-header"
          ? `H:${item.group.key}:${item.height}`
          : `R:${item.row.id}:${item.rowIndex}`
      )
    ).toEqual([
      `H:done:${TABLE_GROUP_HEADER_HEIGHT}`,
      "R:r1:1",
      "R:r2:2",
      `H:doing:${TABLE_GROUP_HEADER_HEIGHT + TABLE_GROUP_SPACER_HEIGHT}`,
      `H:want:${TABLE_GROUP_HEADER_HEIGHT}`,
    ]);
    expect(items.filter(item => item.type === "row")).toHaveLength(2);
    expect(items.every(item => item.type !== "row" || item.height === TABLE_ROW_HEIGHT)).toBe(true);
  });

  it("非分组视图仅输出普通行", () => {
    const flat: RowGroup[] = [
      { key: "__all__", label: "全部", column: null, rows: [{ id: "r1" }, { id: "r2" }] },
    ];
    const items = buildTableVirtualItems(flat, false, new Set(["__all__"]));
    expect(items.map(i => (i.type === "row" ? i.row.id : i.key))).toEqual(["r1", "r2"]);
  });
});

describe("groupInitialCellValue & column title helpers", () => {
  it.each([
    ["day", 18],
    ["week", 16],
    ["month", 1],
  ] as const)("范围日期按结束时间的 %s 组新增后仍属于原组", (granularity, expectedDay) => {
    const column: ColumnDef = { ...dateCol, config: { isRange: true, groupField: "end" } };
    const row = {
      id: "source",
      date: { start: localDate(2026, 2, 10), end: localDate(2026, 3, 18) },
    };
    const datePlugin = plugins.getPlugin("date");
    if (!datePlugin?.getGroupKey) throw new Error("缺少日期分组策略");
    const key = datePlugin.getGroupKey(row, column, granularity);
    const value = groupInitialCellValue(
      column,
      { key, label: key, column, rows: [row] },
      granularity,
      plugins
    );
    expect(datePlugin.getGroupKey({ id: "new", date: value ?? null }, column, granularity)).toBe(
      key
    );
    expect(value).toEqual({
      start: localDate(2026, 3, expectedDay),
      end: localDate(2026, 3, expectedDay),
    });
  });

  it("多选组默认值与源行隔离，派生和只读字段没有写入值", () => {
    const column: ColumnDef = { id: "tags", title: "标签", type: "multiSelect" };
    const source = ["a", "b"];
    const group: RowGroup = {
      key: "tags",
      label: "标签",
      column,
      rows: [{ id: "r", tags: source }],
    };
    const initial = groupInitialCellValue(column, group, "month", plugins);
    if (!Array.isArray(initial)) throw new Error("多选默认值必须是数组");
    initial.push("c");
    expect(source).toEqual(["a", "b"]);
    expect(
      groupInitialCellValue({ ...column, readonly: true }, group, "month", plugins)
    ).toBeUndefined();
    expect(groupInitialCellValue(formulaCol, group, "month", plugins)).toBeUndefined();
  });
  it("日期分组按粒度归一化到当天 / 周一 / 月初，空组返回 null", () => {
    // 2026-03-18 是周三，所在周周一为 2026-03-16
    const group: RowGroup = {
      key: "2026-03",
      label: "2026-03",
      column: dateCol,
      rows: [{ id: "r1", date: { start: localDate(2026, 3, 18), end: localDate(2026, 3, 18) } }],
    };

    expect(groupInitialCellValue(dateCol, group, "month", plugins)).toEqual({
      start: localDate(2026, 3, 1),
      end: localDate(2026, 3, 1),
    });
    expect(groupInitialCellValue(dateCol, group, "week", plugins)).toEqual({
      start: localDate(2026, 3, 16),
      end: localDate(2026, 3, 16),
    });
    expect(groupInitialCellValue(dateCol, group, "day", plugins)).toEqual({
      start: localDate(2026, 3, 18),
      end: localDate(2026, 3, 18),
    });

    const emptyGroup: RowGroup = {
      key: "null",
      label: "",
      empty: true,
      column: dateCol,
      rows: [{ id: "r2", date: null }],
    };
    expect(groupInitialCellValue(dateCol, emptyGroup, "month", plugins)).toBeNull();
  });

  it("公式/只读分组不允许组内添加行", () => {
    expect(canAddRowInGroup(formulaCol, plugins)).toBe(false);
    expect(canAddRowInGroup({ ...statusCol, readonly: true }, plugins)).toBe(false);
    expect(canAddRowInGroup(statusCol, plugins)).toBe(true);
  });

  it("内联建列自动生成不重名默认标题", () => {
    const existing = [{ title: "数字" }, { title: "数字 2" }];
    expect(nextUniqueColumnTitle("日期", existing)).toBe("日期");
    expect(nextUniqueColumnTitle("数字", existing)).toBe("数字 3");
  });
});

describe("DatabaseStore positional insert contracts", () => {
  it("addRow 支持在指定行上方或下方精确插入并一步撤销", () => {
    const store = createDatabaseStore(
      [{ id: "title", title: "书名", type: "text", isPrimary: true }],
      [
        { id: "r1", title: "一" },
        { id: "r2", title: "二" },
      ],
      undefined,
      undefined,
      undefined,
      plugins
    );

    const aboveId = store.getState().addRow({ title: "上方" }, { beforeRowId: "r2" });
    expect(store.getState().projection.rowIds).toEqual(["r1", aboveId, "r2"]);

    const belowId = store.getState().addRow({ title: "下方" }, { afterRowId: "r2" });
    expect(store.getState().projection.rowIds).toEqual(["r1", aboveId, "r2", belowId]);

    store.getState().undo();
    expect(store.getState().projection.rowIds).toEqual(["r1", aboveId, "r2"]);
  });

  it("addColumn 支持在指定列左侧或右侧精确插入并一步撤销", () => {
    const store = createDatabaseStore(
      [
        { id: "c1", title: "书名", type: "text", isPrimary: true },
        { id: "c2", title: "状态", type: "select" },
      ],
      [{ id: "r1", c1: "三体", c2: null } as RowData],
      undefined,
      undefined,
      undefined,
      plugins
    );

    const leftId = store
      .getState()
      .addColumn({ title: "左列", type: "number" }, { beforeColumnId: "c2" });
    expect(store.getState().projection.columnIds).toEqual(["c1", leftId, "c2"]);

    const rightId = store
      .getState()
      .addColumn({ title: "右列", type: "checkbox" }, { afterColumnId: "c2" });
    expect(store.getState().projection.columnIds).toEqual(["c1", leftId, "c2", rightId]);

    store.getState().undo();
    expect(store.getState().projection.columnIds).toEqual(["c1", leftId, "c2"]);
  });
});
