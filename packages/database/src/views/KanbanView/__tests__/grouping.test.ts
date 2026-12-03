import { describe, expect, it } from "vitest";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../../types";
import type { RelatedTables } from "../../../core/relations";
import {
  buildKanbanSwimlanes,
  groupKanbanRows,
  isKanbanGroupableColumn,
  isKanbanGroupReadonly,
  resolveKanbanDropValue,
} from "../grouping";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 0, 0, 0, 0).getTime();

const columns: ColumnDef[] = [
  { id: "title", title: "任务", type: "text", isPrimary: true },
  {
    id: "status",
    title: "状态",
    type: "select",
    config: {
      options: [
        { id: "todo", name: "待开始", color: "gray" },
        { id: "done", name: "已完成", color: "green" },
      ],
    },
  },
  { id: "checked", title: "完成", type: "checkbox" },
  { id: "due", title: "截止日期", type: "date" },
  { id: "proj", title: "所属项目", type: "relation", config: { targetTableId: 9, limit: "one" } },
  {
    id: "priority",
    title: "优先级",
    type: "formula",
    config: {
      expr: {
        kind: "if",
        test: { kind: "column", columnId: "checked" },
        then: { kind: "literal", value: "低" },
        else: { kind: "literal", value: "高" },
      },
      output: "text",
    },
  },
  {
    id: "numFormula",
    title: "纯数字公式",
    type: "formula",
    config: { expr: { kind: "literal", value: 1 }, output: "number" },
  },
];

const columnMap = new Map(columns.map(c => [c.id, c]));

const related: RelatedTables = {
  tables: new Map([
    [
      9,
      {
        id: 9,
        title: "项目库",
        columns: [{ id: "name", title: "名称", type: "text", isPrimary: true }],
        rows: [
          { id: "p1", name: "数据库 2.0" },
          { id: "p2", name: "编辑器体验" },
        ],
      },
    ],
  ]),
  missing: new Set(),
};

const rows: RowData[] = [
  {
    id: "r1",
    title: "时间轴",
    status: "todo",
    checked: false,
    due: { start: day(2026, 12, 1), end: day(2026, 12, 1) },
    proj: ["p1"],
    priority: { value: "高" },
  },
  {
    id: "r2",
    title: "周视图",
    status: "todo",
    checked: false,
    due: { start: day(2026, 12, 5), end: day(2026, 12, 5) },
    proj: ["p1"],
    priority: { value: "高" },
  },
  {
    id: "r3",
    title: "看板分组",
    status: "done",
    checked: true,
    due: { start: day(2026, 12, 10), end: day(2026, 12, 10) },
    proj: [],
    priority: { value: "低" },
  },
  {
    id: "r4",
    title: "待定项",
    status: "done",
    checked: true,
    due: null,
    proj: ["p2"],
    priority: { value: "低" },
  },
];

describe("看板扩展分组与泳道", () => {
  it("识别可分组列（单选/复选框/日期/关联/枚举公式）与只读状态", () => {
    expect(isKanbanGroupableColumn(columns[0], plugins)).toBe(false); // text
    expect(isKanbanGroupableColumn(columns[1], plugins)).toBe(true); // select
    expect(isKanbanGroupableColumn(columns[2], plugins)).toBe(true); // checkbox
    expect(isKanbanGroupableColumn(columns[3], plugins)).toBe(true); // date
    expect(isKanbanGroupableColumn(columns[4], plugins)).toBe(true); // relation
    expect(isKanbanGroupableColumn(columns[5], plugins)).toBe(true); // enum formula
    expect(isKanbanGroupableColumn(columns[6], plugins)).toBe(false); // number formula

    expect(isKanbanGroupReadonly(columns[1], plugins)).toBe(false);
    expect(isKanbanGroupReadonly(columns[5], plugins)).toBe(true);
  });

  it("按复选框、日期智能桶、关联列、公式枚举正确分桶并支持隐藏空列", () => {
    const now = new Date(2026, 11, 3, 10, 0, 0); // 2026-12-03 周四

    const boolGroups = groupKanbanRows(
      { rows, columns, columnMap, options: { groupColumnId: "checked" }, plugins },
      now
    );
    expect(boolGroups.map(g => [g.key, g.rows.length])).toEqual([
      ["false", 2],
      ["true", 2],
    ]);

    const dateGroups = groupKanbanRows(
      {
        rows,
        columns,
        columnMap,
        options: { groupColumnId: "due", dateBucketMode: "smart" },
        plugins,
      },
      now
    );
    expect(dateGroups.map(g => [g.key, g.rows.map(r => r.id)])).toEqual([
      ["overdue", ["r1"]],
      ["week", ["r2"]],
      ["next", ["r3"]],
      ["none", ["r4"]],
    ]);

    const relGroups = groupKanbanRows(
      { rows, columns, columnMap, options: { groupColumnId: "proj" }, plugins, related },
      now
    );
    expect(relGroups.map(g => [g.label, g.rows.map(r => r.id)])).toEqual([
      ["数据库 2.0", ["r1", "r2"]],
      ["编辑器体验", ["r4"]],
      ["未关联", ["r3"]],
    ]);

    const formulaGroups = groupKanbanRows(
      { rows, columns, columnMap, options: { groupColumnId: "priority" }, plugins },
      now
    );
    expect(formulaGroups.map(g => [g.label, g.rows.map(r => r.id)])).toEqual([
      ["低", ["r3", "r4"]],
      ["高", ["r1", "r2"]],
    ]);

    const nonEmptyOnly = groupKanbanRows(
      {
        rows: [rows[0]],
        columns,
        columnMap,
        options: { groupColumnId: "due", dateBucketMode: "smart", hideEmptyColumns: true },
        plugins,
      },
      now
    );
    expect(nonEmptyOnly.map(g => g.key)).toEqual(["overdue"]);
  });

  it("自关联的目标即使被视图筛掉也能接收卡片", () => {
    const candidates = groupKanbanRows({
      rows: [rows[0]],
      sourceRows: rows,
      columns,
      columnMap,
      plugins,
      related: { ...related, selfId: 9 },
      options: { groupColumnId: "proj" },
    });
    expect(candidates.find(group => group.key === "r4")).toMatchObject({
      rows: [],
      label: rows[3].title,
    });
  });

  it("更换首项关联保留其余项，拒绝清空多项关联", () => {
    const column = { ...columns[4], config: { targetTableId: 9, limit: "many" } };
    const row = { id: "r", proj: ["a", "b", "c"] };
    expect(resolveKanbanDropValue(column, "b", row, plugins)).toEqual(["b", "c"]);
    expect(resolveKanbanDropValue(column, "d", row, plugins)).toEqual(["d", "b", "c"]);
    expect(resolveKanbanDropValue(column, null, row, plugins)).toBeUndefined();
  });

  it("智能桶移动预约保留钟点与时长，昨天按本地日历取值", () => {
    const column = { ...columns[3], config: { isRange: true, showTime: true } };
    const now = new Date(2026, 2, 9, 9);
    const row = {
      id: "r",
      due: { start: new Date(2026, 2, 11, 15).getTime(), end: new Date(2026, 2, 11, 17).getTime() },
    };
    expect(resolveKanbanDropValue(column, "overdue", row, plugins, "smart", now)).toEqual({
      start: new Date(2026, 2, 8, 15).getTime(),
      end: new Date(2026, 2, 8, 17).getTime(),
    });
  });

  it("跨列拖拽写回值语义正确，公式分组返回 undefined", () => {
    const now = new Date(2026, 11, 3, 10, 0, 0);
    expect(resolveKanbanDropValue(columns[2], true, rows[0], plugins, "smart", now)).toBe(true);
    expect(resolveKanbanDropValue(columns[4], "p2", rows[0], plugins, "smart", now)).toEqual([
      "p2",
    ]);
    expect(resolveKanbanDropValue(columns[4], null, rows[0], plugins, "smart", now)).toEqual([]);
    expect(resolveKanbanDropValue(columns[3], "week", rows[0], plugins, "smart", now)).toEqual({
      start: day(2026, 12, 3),
      end: day(2026, 12, 3),
    });
    expect(resolveKanbanDropValue(columns[3], "next", rows[0], plugins, "smart", now)).toEqual({
      start: day(2026, 12, 7),
      end: day(2026, 12, 7),
    });
    expect(
      resolveKanbanDropValue(columns[5], "高", rows[0], plugins, "smart", now)
    ).toBeUndefined();
  });

  it("次级泳道按第二列切分各列卡片且计数守恒", () => {
    const statusGroups = groupKanbanRows({
      rows,
      columns,
      columnMap,
      options: { groupColumnId: "status" },
      plugins,
    });
    const lanes = buildKanbanSwimlanes(statusGroups, columns[4], columns, plugins, related);
    expect(lanes.map(l => [l.label, l.totalCount])).toEqual([
      ["数据库 2.0", 2],
      ["编辑器体验", 1],
      ["未关联", 1],
    ]);
    expect(lanes[0].groups.map(g => g.rows.length)).toEqual([2, 0]);
  });
});
