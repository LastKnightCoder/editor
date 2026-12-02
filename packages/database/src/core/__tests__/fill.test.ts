import { describe, expect, it } from "vitest";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../types";
import { emptyRelated } from "../relations";
import { planFill, resolveAutoFillDown, resolveFillTarget, snapshotRangeValues } from "../fill";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as unknown as CellPlugin<unknown>[]);

const localDate = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();

const columns: ColumnDef[] = [
  { id: "title", title: "书名", type: "text", isPrimary: true },
  { id: "pages", title: "页数", type: "number" },
  { id: "date", title: "读完日期", type: "date" },
  { id: "calc", title: "预计小时", type: "formula", config: { formula: "" } },
  { id: "rel", title: "作者", type: "relation", config: { targetTableId: 9, limit: "one" } },
];

const rows: RowData[] = [
  {
    id: "r1",
    title: "一",
    pages: 100,
    date: { start: localDate(2026, 1, 31), end: null },
    rel: ["a1", "a2"],
  },
  { id: "r2", title: "二", pages: 200, date: null, rel: null },
  { id: "r3", title: "三", pages: null, date: null, rel: null },
  { id: "r4", title: "四", pages: null, date: null, rel: null },
  { id: "r5", title: "五", pages: null, date: null, rel: null },
];

const order = {
  rowIds: rows.map(r => r.id),
  columnIds: columns.map(c => c.id),
};

const table = (customRows: RowData[] = rows) => ({
  columns,
  rows: customRows,
  plugins,
  related: emptyRelated,
});

describe("fill target resolution", () => {
  it("指针拖回源选区内时返回 null，不误清空", () => {
    const source = { rowIds: ["r1", "r2"], columnIds: ["pages"] };
    expect(resolveFillTarget(order, source, { rowId: "r1", columnId: "pages" })).toBeNull();
    expect(resolveFillTarget(order, source, { rowId: "r2", columnId: "pages" })).toBeNull();
  });

  it("斜向拖动锁定偏移更大的一轴", () => {
    const source = { rowIds: ["r1"], columnIds: ["title"] };
    const down = resolveFillTarget(order, source, { rowId: "r4", columnId: "pages" });
    expect(down).toEqual({
      direction: "down",
      range: { rowIds: ["r2", "r3", "r4"], columnIds: ["title"] },
    });
    const right = resolveFillTarget(order, source, { rowId: "r2", columnId: "date" });
    expect(right).toEqual({
      direction: "right",
      range: { rowIds: ["r1"], columnIds: ["pages", "date"] },
    });
  });

  it("双击填充柄在分组视图里只填到当前分组末行", () => {
    const source = { rowIds: ["r1"], columnIds: ["pages"] };
    const groups = [{ rows: rows.slice(0, 3) }, { rows: rows.slice(3) }];
    expect(resolveAutoFillDown(order, source, groups)).toEqual({
      direction: "down",
      range: { rowIds: ["r2", "r3"], columnIds: ["pages"] },
    });
  });
});

describe("planFill value generation", () => {
  it("跨单选列按目标选项身份转换，新选项随填充一起提交", () => {
    const selectColumns: ColumnDef[] = [
      {
        id: "a",
        title: "状态",
        type: "select",
        config: { options: [{ id: "done-a", name: "完成", color: "blue" }] },
      },
      {
        id: "b",
        title: "阶段",
        type: "select",
        config: { options: [{ id: "done-b", name: "完成", color: "blue" }] },
      },
      { id: "c", title: "分类", type: "select", config: { options: [] } },
    ];
    for (const direction of ["right", "left"] as const) {
      const plan = planFill(
        {
          columns: selectColumns,
          rows: [{ id: "r", a: "done-a" }],
          plugins,
          related: emptyRelated,
        },
        { rowIds: ["r"], columnIds: ["a"] },
        { direction, range: { rowIds: ["r"], columnIds: ["b", "c"] } }
      );
      expect(plan.changes.patches[0].value).toBe("done-b");
      const configured = plan.changes.columnConfigs.c as {
        options: { id: string; name: string }[];
      };
      const option = configured.options.find(item => item.name === "完成");
      expect(plan.changes.patches[1].value).toBe(option?.id);
      expect(option?.id).not.toBe("done-a");
    }
  });

  it("跨目标表填充关联按标题匹配并遵守单行限制，失败时保留目标原值", () => {
    const relationColumns: ColumnDef[] = [
      { id: "a", title: "原关联", type: "relation", config: { targetTableId: 2, limit: "many" } },
      { id: "b", title: "新关联", type: "relation", config: { targetTableId: 3, limit: "one" } },
    ];
    const targetColumns: ColumnDef[] = [
      { id: "title", title: "标题", type: "text", isPrimary: true },
    ];
    const related = {
      ...emptyRelated,
      tables: new Map([
        [
          2,
          {
            id: 2,
            title: "原表",
            columns: targetColumns,
            rows: [
              { id: "a1", title: "甲" },
              { id: "a2", title: "乙" },
            ],
          },
        ],
        [
          3,
          {
            id: 3,
            title: "目标表",
            columns: targetColumns,
            rows: [
              { id: "b1", title: "甲" },
              { id: "b2", title: "乙" },
            ],
          },
        ],
      ]),
    };
    const plan = planFill(
      {
        columns: relationColumns,
        rows: [{ id: "r", a: ["a1", "a2"], b: ["b2"] }],
        plugins,
        related,
      },
      { rowIds: ["r"], columnIds: ["a"] },
      { direction: "right", range: { rowIds: ["r"], columnIds: ["b"] } }
    );
    expect(plan.changes.patches[0].value).toEqual(["b1"]);
    const invalid = planFill(
      {
        columns: relationColumns,
        rows: [{ id: "r", a: ["missing"], b: ["b2"] }],
        plugins,
        related,
      },
      { rowIds: ["r"], columnIds: ["a"] },
      { direction: "right", range: { rowIds: ["r"], columnIds: ["b"] } }
    );
    expect(invalid.changes.patches).toEqual([]);
  });

  it("倒序周序列向下和向上填充保留有符号步长", () => {
    const dateRows: RowData[] = [
      { id: "r1" },
      { id: "r2", date: { start: localDate(2026, 3, 15), end: null } },
      { id: "r3", date: { start: localDate(2026, 3, 8), end: null } },
      { id: "r4" },
    ];
    const source = { rowIds: ["r2", "r3"], columnIds: ["date"] };
    for (const [direction, rowId, expected] of [
      ["down", "r4", localDate(2026, 3, 1)],
      ["up", "r1", localDate(2026, 3, 22)],
    ] as const) {
      const plan = planFill(table(dateRows), source, {
        direction,
        range: { rowIds: [rowId], columnIds: ["date"] },
      });
      expect((plan.changes.patches[0].value as { start: number }).start).toBe(expected);
    }
  });

  it("多格月末序列从原始锚点延续，并跨过闰年二月", () => {
    const dateRows = [
      localDate(2024, 1, 31),
      localDate(2024, 2, 29),
      localDate(2024, 3, 31),
      localDate(2024, 4, 30),
    ].map((start, index) => ({ id: `r${index + 1}`, date: { start, end: null } }));
    const plan = planFill(
      table(dateRows),
      { rowIds: dateRows.map(row => row.id), columnIds: ["date"] },
      { direction: "down", range: { rowIds: ["r5"], columnIds: ["date"] } }
    );
    expect((plan.changes.patches[0].value as { start: number }).start).toBe(localDate(2024, 5, 31));
  });

  it("按天延续序列时保留末格的时分，不受月末锚点策略影响", () => {
    const dateRows: RowData[] = [
      { id: "r1", date: { start: new Date(2026, 2, 1, 9, 30).getTime(), end: null } },
      { id: "r2", date: { start: new Date(2026, 2, 2, 10, 30).getTime(), end: null } },
    ];
    const plan = planFill(
      table(dateRows),
      { rowIds: ["r1", "r2"], columnIds: ["date"] },
      { direction: "down", range: { rowIds: ["r3"], columnIds: ["date"] } }
    );
    expect((plan.changes.patches[0].value as { start: number }).start).toBe(
      new Date(2026, 2, 3, 10, 30).getTime()
    );
  });
  it("单格数字默认复制，切换为 series 或按住 Option 时按 +1 递增", () => {
    const source = { rowIds: ["r1"], columnIds: ["pages"] };
    const target = resolveFillTarget(order, source, { rowId: "r4", columnId: "pages" })!;

    const copied = planFill(table(), source, target);
    expect(copied.mode).toBe("copy");
    expect(copied.modes).toEqual(["copy", "series"]);
    expect(copied.changes.patches.map(p => p.value)).toEqual([100, 100, 100]);

    const series = planFill(table(), source, target, { mode: "series" });
    expect(series.mode).toBe("series");
    expect(series.changes.patches.map(p => p.value)).toEqual([101, 102, 103]);

    const alt = planFill(table(), source, target, { altSeries: true });
    expect(alt.mode).toBe("series");
    expect(alt.changes.patches.map(p => p.value)).toEqual([101, 102, 103]);
  });

  it("连续 2+ 格等差数字自动按步长递增（含负步长与向上反向填充）", () => {
    const customRows = rows.map(r => ({ ...r }));
    customRows[2].pages = 50;
    customRows[3].pages = 30;
    const source = { rowIds: ["r3", "r4"], columnIds: ["pages"] };

    const downTarget = resolveFillTarget(order, source, { rowId: "r5", columnId: "pages" })!;
    const down = planFill(table(customRows), source, downTarget);
    expect(down.mode).toBe("series");
    expect(down.changes.patches.map(p => p.value)).toEqual([10]);

    const upTarget = resolveFillTarget(order, source, { rowId: "r1", columnId: "pages" })!;
    const up = planFill(table(customRows), source, upTarget);
    expect(up.changes.patches.map(p => p.value)).toEqual([90, 70]);
  });

  it("日期单格默认按天递增，按月填充在月末正确夹紧（1/31 → 2/28 → 3/31 → 4/30）", () => {
    const source = { rowIds: ["r1"], columnIds: ["date"] };
    const target = resolveFillTarget(order, source, { rowId: "r4", columnId: "date" })!;

    const byDay = planFill(table(), source, target);
    expect(byDay.mode).toBe("day");
    expect(byDay.modes).toEqual(["day", "copy", "week", "month"]);
    expect(byDay.changes.patches.map(p => (p.value as { start: number }).start)).toEqual([
      localDate(2026, 2, 1),
      localDate(2026, 2, 2),
      localDate(2026, 2, 3),
    ]);

    const byMonth = planFill(table(), source, target, { mode: "month" });
    expect(byMonth.changes.patches.map(p => (p.value as { start: number }).start)).toEqual([
      localDate(2026, 2, 28),
      localDate(2026, 3, 31),
      localDate(2026, 4, 30),
    ]);

    const byWeek = planFill(table(), source, target, { mode: "week" });
    expect(byWeek.changes.patches.map(p => (p.value as { start: number }).start)).toEqual([
      localDate(2026, 2, 7),
      localDate(2026, 2, 14),
      localDate(2026, 2, 21),
    ]);
  });

  it("多列填充跳过公式列并保留关联列 limit=one 截断", () => {
    const source = { rowIds: ["r1"], columnIds: ["pages", "calc", "rel"] };
    const target = resolveFillTarget(order, source, { rowId: "r3", columnId: "rel" })!;
    const snap = snapshotRangeValues(rows, source);
    const plan = planFill(table(), source, target, { sourceSnapshot: snap });

    expect(plan.skipped).toBe(2);
    expect(plan.changes.patches.some(p => p.columnId === "calc")).toBe(false);
    const relPatches = plan.changes.patches.filter(p => p.columnId === "rel");
    expect(relPatches.map(p => p.value)).toEqual([["a1"], ["a1"]]);
  });
});

// 月末序列不能因首月较短而变成固定天数的序列。
it.each([
  [2026, 2, 28, 3, 31, "down", 4, 30],
  [2026, 4, 30, 3, 31, "down", 2, 28],
  [2024, 2, 29, 3, 31, "up", 1, 31],
] as const)(
  "短月起点的月末序列保留锚点：%s/%s/%s → %s/%s，%s",
  (year, m1, d1, m2, d2, direction, month, day) => {
    const dates = [
      { id: "a", date: { start: localDate(year, m1, d1), end: null } },
      { id: "b", date: { start: localDate(year, m2, d2), end: null } },
    ];
    for (const mode of [undefined, "month"] as const) {
      const plan = planFill(
        table(dates),
        { rowIds: ["a", "b"], columnIds: ["date"] },
        { direction, range: { rowIds: ["target"], columnIds: ["date"] } },
        { mode }
      );
      expect((plan.changes.patches[0].value as { start: number }).start).toBe(
        localDate(year, month, day)
      );
    }
  }
);
