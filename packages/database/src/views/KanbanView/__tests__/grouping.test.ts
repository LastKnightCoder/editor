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
  it("全部记录已有选项时仍提供未分类落点，隐藏空列时可将其隐藏", () => {
    const tags: ColumnDef = {
      id: "tags",
      title: "标签",
      type: "multiSelect",
      config: { options: [{ id: "a", name: "A" }] },
    };
    const cols = [...columns, tags];
    const context = {
      rows: [{ id: "r", tags: ["a"] }],
      columns: cols,
      columnMap: new Map(cols.map(column => [column.id, column])),
      plugins,
      options: { groupColumnId: "tags" },
    };
    const groups = groupKanbanRows(context);
    const emptyTarget = groups.find(group => group.value === null);
    expect(emptyTarget).toMatchObject({ rows: [], empty: true });
    expect(
      resolveKanbanDropValue(
        tags,
        emptyTarget?.value,
        context.rows[0],
        plugins,
        "smart",
        undefined,
        "a"
      )
    ).toEqual([]);
    expect(
      groupKanbanRows({ ...context, options: { ...context.options, hideEmptyColumns: true } }).map(
        group => group.value
      )
    ).toEqual(["a"]);
    expect(groupKanbanRows({ ...context, rows: [] }).some(group => group.value === null)).toBe(
      true
    );
  });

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

  it("支持按多选列（multiSelect）多列展开分桶、跨列替换与清空，以及泳道去重计数", () => {
    const tagsColumn: ColumnDef = {
      id: "tags",
      title: "标签",
      type: "multiSelect",
      config: {
        options: [
          { id: "fe", name: "前端", color: "blue" },
          { id: "be", name: "后端", color: "green" },
          { id: "urgent", name: "紧急", color: "red" },
        ],
      },
    };
    const cols = [...columns, tagsColumn];
    const colMap = new Map(cols.map(c => [c.id, c]));
    const multiRows: RowData[] = [
      { id: "m1", title: "需求一", status: "todo", tags: ["fe", "urgent"] },
      { id: "m2", title: "需求二", status: "done", tags: ["be", "urgent", "stale-opt"] },
      { id: "m3", title: "需求三", status: "todo", tags: [] },
    ];

    expect(isKanbanGroupableColumn(tagsColumn, plugins)).toBe(true);
    expect(isKanbanGroupReadonly(tagsColumn, plugins)).toBe(false);

    // 1. 多列展开 + 过滤失效选项 + 尊重自定义列序
    const groups = groupKanbanRows({
      rows: multiRows,
      columns: cols,
      columnMap: colMap,
      options: { groupColumnId: "tags", columnOrder: ["urgent", "fe", "be"] },
      plugins,
    });
    expect(groups.map(g => [g.key, g.rows.map(r => r.id)])).toEqual([
      ["__uncategorized__", ["m3"]],
      ["urgent", ["m1", "m2"]],
      ["fe", ["m1"]],
      ["be", ["m2"]],
    ]);

    // 2. 跨列拖拽：替换来源标签保留其余、拖入已有标签去重、拖入未分类清空全部、新建自动附带
    expect(
      resolveKanbanDropValue(tagsColumn, "be", multiRows[0], plugins, "smart", undefined, "fe")
    ).toEqual(["be", "urgent"]);
    expect(
      resolveKanbanDropValue(tagsColumn, "urgent", multiRows[0], plugins, "smart", undefined, "fe")
    ).toEqual(["urgent"]);
    expect(
      resolveKanbanDropValue(tagsColumn, null, multiRows[0], plugins, "smart", undefined, "fe")
    ).toEqual([]);
    expect(
      resolveKanbanDropValue(tagsColumn, "fe", multiRows[2], plugins, "smart", undefined, null)
    ).toEqual(["fe"]);
    expect(resolveKanbanDropValue(tagsColumn, "fe", null, plugins)).toEqual(["fe"]);
    expect(resolveKanbanDropValue(tagsColumn, null, null, plugins)).toEqual([]);

    // 3. 多选分列叠加单选泳道时，泳道 totalCount 按唯一行去重计数，不因同卡跨列翻倍
    const lanes = buildKanbanSwimlanes(groups, columns[1], cols, plugins);
    expect(lanes.map(l => [l.key, l.totalCount])).toEqual([
      ["todo", 2],
      ["done", 1],
    ]);

    // 4. 单选分列叠加多选泳道时，同一条记录落入对应的多个泳道
    const statusGroups = groupKanbanRows({
      rows: multiRows,
      columns: cols,
      columnMap: colMap,
      options: { groupColumnId: "status" },
      plugins,
    });
    const tagLanes = buildKanbanSwimlanes(statusGroups, tagsColumn, cols, plugins);
    expect(tagLanes.map(l => [l.key, l.totalCount])).toEqual([
      ["__uncategorized__", 1],
      ["fe", 1],
      ["be", 1],
      ["urgent", 2],
    ]);
  });
});
