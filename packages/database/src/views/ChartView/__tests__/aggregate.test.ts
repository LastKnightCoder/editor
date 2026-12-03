import { describe, expect, it } from "vitest";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import { deriveRelatedRows } from "../../../core/relations";
import { projectDatabase, emptyQuery } from "../../../core/projection";
import type { ColumnDef, RowData, TableViewConfig } from "../../../types";
import {
  aggregateValues,
  changeChartKind,
  buildComboChartData,
  buildGroupedChartData,
  buildHeatmapChartData,
  buildKpiChartData,
  buildRadarChartData,
  buildScatterChartData,
  extractDimensionLabels,
  formatDateBucket,
  resolveChartConfig,
} from "../aggregate";

const createPlugins = () => {
  const pm = new PluginManager();
  pm.registerPlugins(builtInPlugins as never);
  return pm;
};

const LABELS = {
  empty: "空值",
  yes: "是",
  no: "否",
  defaultSeries: "数值",
  cumulative: "累计",
  overall: "全部",
};

describe("ChartView aggregate core", () => {
  const plugins = createPlugins();
  const columns: ColumnDef[] = [
    { id: "title", title: "书名", type: "text", isPrimary: true },
    {
      id: "cat",
      title: "分类",
      type: "select",
      config: {
        options: [
          { id: "eng", name: "工程", color: "blue" },
          { id: "des", name: "设计", color: "orange" },
          { id: "his", name: "历史", color: "yellow" },
        ],
      },
    },
    {
      id: "status",
      title: "状态",
      type: "select",
      config: {
        options: [
          { id: "done", name: "读完", color: "green" },
          { id: "reading", name: "在读", color: "blue" },
        ],
      },
    },
    { id: "pages", title: "页数", type: "number" },
    { id: "notes", title: "笔记", type: "number" },
    { id: "rating", title: "评分", type: "number" },
    { id: "date", title: "日期", type: "date" },
  ];

  const rows: RowData[] = [
    {
      id: "r1",
      title: "DDIA",
      cat: "eng",
      status: "done",
      pages: 560,
      notes: 34,
      rating: 4.9,
      date: { start: new Date(2026, 7, 10).getTime(), end: null },
    },
    {
      id: "r2",
      title: "重构",
      cat: "eng",
      status: "reading",
      pages: 400,
      notes: 20,
      rating: 4.7,
      date: { start: new Date(2026, 8, 12).getTime(), end: null },
    },
    {
      id: "r3",
      title: "设计心理学",
      cat: "des",
      status: "done",
      pages: 300,
      notes: 18,
      rating: 4.8,
      date: { start: new Date(2026, 7, 10).getTime(), end: null },
    },
    {
      id: "r4",
      title: "人类简史",
      cat: "his",
      status: "done",
      pages: 440,
      notes: 16,
      rating: 4.5,
      date: { start: new Date(2026, 9, 2).getTime(), end: null },
    },
  ];

  const baseView: TableViewConfig = {
    columnOrder: columns.map(c => c.id),
    rowOrder: rows.map(r => r.id),
    sorts: [],
    filters: null,
    groupBy: null,
  };

  const projected = projectDatabase(rows, columns, baseView, emptyQuery, plugins).rows;

  it("aggregateValues 准确计算六种统计口径（含偶/奇数中位数）", () => {
    expect(aggregateValues([10, 20, 30, 40], "sum", 4)).toBe(100);
    expect(aggregateValues([10, 20, 30, 40], "avg", 4)).toBe(25);
    expect(aggregateValues([10, 20, 30, 40], "median", 4)).toBe(25);
    expect(aggregateValues([10, 50, 20], "median", 3)).toBe(20);
    expect(aggregateValues([10, 50, 20], "min", 3)).toBe(10);
    expect(aggregateValues([10, 50, 20], "max", 3)).toBe(50);
    expect(aggregateValues([], "count", 7)).toBe(7);
  });

  it("resolveChartConfig 自动选择默认维度与数值列并清洗非法参数", () => {
    const resolved = resolveChartConfig(
      { kind: "bar", dimensionColumnId: "missing", heatmapWeeks: 999 },
      columns,
      plugins
    );
    expect(resolved.dimensionColumnId).toBe("cat");
    expect(resolved.valueColumnId).toBe("pages");
    expect(resolved.agg).toBe("sum");
    expect(resolved.heatmapWeeks).toBe(52);
  });

  it("buildGroupedChartData 支持单系列与拆分系列聚合及每格下钻行映射", () => {
    const cfg = resolveChartConfig(
      {
        kind: "bar",
        dimensionColumnId: "cat",
        valueColumnId: "pages",
        splitColumnId: "status",
        agg: "sum",
        sort: "desc",
      },
      columns,
      plugins
    );
    const result = buildGroupedChartData(projected, columns, plugins, cfg, LABELS);
    expect(result.buckets.map(b => [b.label, b.value])).toEqual([
      ["工程", 960],
      ["历史", 440],
      ["设计", 300],
    ]);
    const done = result.series.find(series => series.label === "读完")!;
    const reading = result.series.find(series => series.label === "在读")!;
    expect(result.buckets[0].seriesValues[done.key]).toBe(560);
    expect(result.buckets[0].seriesValues[reading.key]).toBe(400);
    expect(result.buckets[0].seriesRows[done.key].map(r => r.id)).toEqual(["r1"]);
    expect(result.buckets[0].seriesRows[reading.key].map(r => r.id)).toEqual(["r2"]);
  });

  it("buildComboChartData 缺省次级列时按时间桶输出累计曲线", () => {
    const cfg = resolveChartConfig(
      {
        kind: "combo",
        dimensionColumnId: "date",
        dateBucket: "month",
        valueColumnId: "pages",
        agg: "sum",
      },
      columns,
      plugins
    );
    const combo = buildComboChartData(projected, columns, plugins, cfg, LABELS);
    expect(combo.chartRows).toEqual([
      { __label__: "2026-08", __bar__: 860, __line__: 860 },
      { __label__: "2026-09", __bar__: 400, __line__: 1260 },
      { __label__: "2026-10", __bar__: 440, __line__: 1700 },
    ]);
  });

  it("buildScatterChartData、buildRadarChartData、buildHeatmapChartData 与 buildKpiChartData 输出结构完整", () => {
    const scatterCfg = resolveChartConfig(
      {
        kind: "scatter",
        dimensionColumnId: "pages",
        secondaryValueColumnId: "rating",
        sizeColumnId: "notes",
        splitColumnId: "cat",
      },
      columns,
      plugins
    );
    const scatter = buildScatterChartData(projected, columns, plugins, scatterCfg, LABELS);
    expect(scatter.points).toHaveLength(4);
    expect(scatter.points[0]).toMatchObject({ id: "r1", x: 560, y: 4.9, size: 34, group: "工程" });

    const radarCfg = resolveChartConfig(
      { kind: "radar", dimensionColumnId: "cat", agg: "avg" },
      columns,
      plugins
    );
    const radar = buildRadarChartData(projected, columns, plugins, radarCfg, LABELS);
    expect(radar.indicators.map(i => i.name)).toEqual(["页数", "笔记", "评分"]);
    expect(radar.series).toHaveLength(3);

    const heatCfg = resolveChartConfig(
      { kind: "heatmap", dimensionColumnId: "date", valueColumnId: "pages", agg: "sum" },
      columns,
      plugins
    );
    const heat = buildHeatmapChartData(projected, columns, plugins, heatCfg);
    expect(heat.days).toContainEqual({ date: "2026-08-10", value: 860 });
    expect(heat.drillByDate.get("2026-08-10")?.map(r => r.id)).toEqual(["r1", "r3"]);

    const kpiCfg = resolveChartConfig(
      { kind: "kpi", dimensionColumnId: "cat", valueColumnId: "pages", agg: "sum" },
      columns,
      plugins
    );
    const kpi = buildKpiChartData(projected, columns, plugins, kpiCfg, LABELS);
    expect(kpi.value).toBe(1700);
    expect(kpi.sparkline).toEqual([860, 400, 440]);
    expect(kpi.breakdown[0]).toMatchObject({ label: "工程", value: 960 });

    expect(formatDateBucket(new Date(2026, 7, 10).getTime(), "quarter")).toBe("2026-Q3");
  });
  it("文本维度切换到散点或热力图时解析到合法字段，默认两轴不会重合", () => {
    const raw = { dimensionColumnId: "cat" };
    const scatter = resolveChartConfig({ ...raw, kind: "scatter" }, columns, plugins);
    expect(plugins.getValueType(columns.find(c => c.id === scatter.dimensionColumnId)!)).toBe(
      "number"
    );
    expect(scatter.secondaryValueColumnId).not.toBe(scatter.dimensionColumnId);
    const points = buildScatterChartData(projected, columns, plugins, scatter, LABELS).points;
    expect(points[0].x).toBe(560);
    expect(points[0].y).toBe(34);
    const heatmap = resolveChartConfig({ ...raw, kind: "heatmap" }, columns, plugins);
    expect(heatmap.dimensionColumnId).toBe("date");
    const noDate = resolveChartConfig(
      { ...raw, kind: "heatmap" },
      columns.filter(c => c.type !== "date"),
      plugins
    );
    expect(noDate.dimensionColumnId).toBe("");
  });

  it("散点 X 轴和热力日期字段各自保存，不覆盖分组图的维度", () => {
    const raw = {
      dimensionColumnId: "cat",
      scatterXColumnId: "notes",
      heatmapDateColumnId: "date",
    };
    expect(
      resolveChartConfig({ ...raw, kind: "scatter" }, columns, plugins).dimensionColumnId
    ).toBe("notes");
    expect(
      resolveChartConfig({ ...raw, kind: "heatmap" }, columns, plugins).dimensionColumnId
    ).toBe("date");
    expect(resolveChartConfig({ ...raw, kind: "bar" }, columns, plugins).dimensionColumnId).toBe(
      "cat"
    );
  });

  it.each(["sum", "avg", "median", "min", "max"] as const)("%s 不在聚合阶段丢失小数精度", op => {
    const expected = { sum: 0.004, avg: 0.002, median: 0.002, min: 0.001, max: 0.003 };
    expect(aggregateValues([0.001, 0.003], op, 2)).toBeCloseTo(expected[op], 12);
  });

  it("引用原样多值拆项，引用汇总仍作为一个标量维度", () => {
    const show: ColumnDef = { id: "ref", title: "引用", type: "lookup", config: { op: "show" } };
    const sum: ColumnDef = { ...show, config: { op: "sum" } };
    expect(
      extractDimensionLabels(
        { id: "r", ref: { values: ["A", "B"], value: "A、B" } },
        show,
        plugins,
        "day",
        LABELS
      )
    ).toEqual(["A", "B"]);
    expect(
      extractDimensionLabels(
        { id: "r", ref: { values: [], value: 3 } },
        sum,
        plugins,
        "day",
        LABELS
      )
    ).toEqual(["3"]);
  });

  it("同一行的同名关联在同一类别与拆分系列中只计一次", () => {
    const cols: ColumnDef[] = [
      { id: "dim", title: "关联", type: "relation" },
      { id: "split", title: "拆分", type: "relation" },
    ];
    const row: RowData = {
      id: "r",
      dim: ["a", "b"],
      split: ["c", "d"],
      "__relationTitles:dim": ["相同", "相同"],
      "__relationTitles:split": ["同组", "同组"],
    };
    const cfg = resolveChartConfig(
      { dimensionColumnId: "dim", splitColumnId: "split", agg: "count" },
      cols,
      plugins
    );
    const grouped = buildGroupedChartData([row], cols, plugins, cfg, LABELS);
    expect(grouped.buckets[0].value).toBe(1);
    expect(grouped.buckets[0].rows.map(r => r.id)).toEqual(["r"]);
    expect(Object.values(grouped.buckets[0].seriesValues)).toEqual([1]);
    expect(
      Object.values(grouped.buckets[0].seriesRows)
        .flat()
        .map(r => r.id)
    ).toEqual(["r"]);
  });

  it("用户类别名不能覆盖图表内部字段或对象原型", () => {
    const cols: ColumnDef[] = [
      { id: "dim", title: "分类", type: "text" },
      { id: "split", title: "系列", type: "text" },
    ];
    const input: RowData[] = ["__label__", "__total__", "__proto__"].map((split, i) => ({
      id: String(i),
      dim: "A",
      split,
    }));
    const grouped = buildGroupedChartData(
      input,
      cols,
      plugins,
      resolveChartConfig(
        { dimensionColumnId: "dim", splitColumnId: "split", agg: "count" },
        cols,
        plugins
      ),
      LABELS
    );
    expect(grouped.chartRows[0].__label__).toBe("A");
    expect(grouped.chartRows[0].__total__).toBe(3);
    expect(
      Object.values(grouped.buckets[0].seriesRows)
        .flat()
        .map(r => r.id)
        .sort()
    ).toEqual(["0", "1", "2"]);
  });

  it("没有成员的桶与系列组合不分配下钻行集合", () => {
    const cols: ColumnDef[] = [
      { id: "dim", title: "分类", type: "text" },
      { id: "split", title: "系列", type: "text" },
    ];
    const input: RowData[] = [
      { id: "a", dim: "A", split: "X" },
      { id: "b", dim: "B", split: "Y" },
    ];
    const result = buildGroupedChartData(
      input,
      cols,
      plugins,
      resolveChartConfig(
        { dimensionColumnId: "dim", splitColumnId: "split", agg: "count" },
        cols,
        plugins
      ),
      LABELS
    );
    expect(Object.values(result.buckets[0].seriesRows).every(rows => rows.length > 0)).toBe(true);
    expect(Object.values(result.buckets[1].seriesRows).every(rows => rows.length > 0)).toBe(true);
  });

  it("过多分类或系列时显式拒绝展示，不生成笛卡尔积或悄悄截断数据", () => {
    const cols: ColumnDef[] = [
      { id: "dim", title: "分类", type: "text" },
      { id: "split", title: "系列", type: "text" },
    ];
    const input = Array.from({ length: 128 }, (_, i) => ({
      id: String(i),
      dim: "D" + i,
      split: "S" + i,
    }));
    const result = buildGroupedChartData(
      input,
      cols,
      plugins,
      resolveChartConfig(
        { dimensionColumnId: "dim", splitColumnId: "split", agg: "count" },
        cols,
        plugins
      ),
      LABELS
    );
    expect(result).toMatchObject({ limitExceeded: true, chartRows: [] });
  });

  it("展示预算不会丢掉单指标的全量统计与最近趋势", () => {
    const input = Array.from({ length: 256 }, (_, i) => ({
      id: String(i),
      cat: "类别" + i,
      pages: i + 1,
      date: { start: new Date(2020, 0, i + 1).getTime(), end: null },
    }));
    const config = resolveChartConfig(
      {
        kind: "kpi",
        dimensionColumnId: "cat",
        valueColumnId: "pages",
        agg: "sum",
        dateBucket: "day",
      },
      columns,
      plugins
    );
    const result = buildKpiChartData(input, columns, plugins, config, LABELS);
    expect(result.value).toBe(32896);
    expect(result.breakdown[0]).toMatchObject({ label: "类别255", value: 256 });
    expect(result.sparkline.at(-1)).toBe(256);
  });

  it("散点按高基数字段着色时显式提示系列预算，仍保留原始点数据", () => {
    const input = Array.from({ length: 128 }, (_, i) => ({
      id: String(i),
      pages: i,
      notes: i + 1,
      status: "组" + i,
    }));
    const config = resolveChartConfig(
      {
        kind: "scatter",
        dimensionColumnId: "pages",
        secondaryValueColumnId: "notes",
        splitColumnId: "status",
      },
      columns,
      plugins
    );
    const result = buildScatterChartData(input, columns, plugins, config, LABELS);
    expect(result).toMatchObject({ limitExceeded: true });
    expect(result.points.map(point => point.row.id)).toEqual(input.map(row => row.id));
  });
});

it("切换到新的散点形态与读取历史散点配置分别使用正确的轴", () => {
  const plugins = createPlugins();
  const cols: ColumnDef[] = [
    { id: "cat", title: "Cat", type: "text" },
    { id: "cost", title: "Cost", type: "number" },
    { id: "qty", title: "Qty", type: "number" },
  ];
  const next = changeChartKind(
    { kind: "combo", dimensionColumnId: "cat", secondaryValueColumnId: "cost" },
    "scatter"
  );
  expect(resolveChartConfig(next, cols, plugins)).toMatchObject({
    dimensionColumnId: "cost",
    secondaryValueColumnId: "qty",
  });
  const old = {
    kind: "scatter" as const,
    dimensionColumnId: "qty",
    secondaryValueColumnId: "cost",
  };
  const back = changeChartKind(changeChartKind(old, "bar"), "scatter");
  expect(resolveChartConfig(back, cols, plugins)).toMatchObject({
    dimensionColumnId: "qty",
    secondaryValueColumnId: "cost",
  });
});

it("计数柱可搭配首个数值字段作为右轴", () => {
  const plugins = createPlugins(),
    cols: ColumnDef[] = [
      { id: "g", title: "Group", type: "text" },
      { id: "v", title: "Cost", type: "number" },
    ];
  const config = resolveChartConfig(
    { kind: "combo", agg: "count", dimensionColumnId: "g", secondaryValueColumnId: "v" },
    cols,
    plugins
  );
  const result = buildComboChartData(
    [
      { id: "1", g: "a", v: 4 },
      { id: "2", g: "b", v: 10 },
    ],
    cols,
    plugins,
    config,
    LABELS
  );
  expect(result.lineLabel).toBe("Cost");
  expect(result.chartRows.map(r => r.__line__)).toEqual([4, 10]);
});

it("空维度与相同显示名的业务值分别统计和下钻", () => {
  const plugins = createPlugins(),
    cols: ColumnDef[] = [{ id: "g", title: "Group", type: "text" }];
  const config = resolveChartConfig(
    { kind: "bar", dimensionColumnId: "g", agg: "count" },
    cols,
    plugins
  );
  const { buckets } = buildGroupedChartData(
    [
      { id: "missing", g: null },
      { id: "literal", g: LABELS.empty },
    ],
    cols,
    plugins,
    config,
    LABELS
  );
  expect(buckets.map(b => b.rows.map(r => r.id))).toEqual([["literal"], ["missing"]]);
  expect(buckets[0].key).not.toBe(buckets[1].key);
});

it("多值分类超过绘制上限时跳过记录交叉索引", () => {
  const plugins = createPlugins();
  const cols: ColumnDef[] = ["a", "b"].map(id => ({
    id,
    title: id,
    type: "multiSelect",
    config: { options: [] },
  }));
  const config = resolveChartConfig(
    { kind: "bar", agg: "count", dimensionColumnId: "a", splitColumnId: "b" },
    cols,
    plugins
  );
  const one = {
    id: "r",
    a: Array.from({ length: 256 }, (_, i) => String(i)),
    b: Array.from({ length: 128 }, (_, i) => String(i)),
  };
  const result = buildGroupedChartData([one], cols, plugins, config, LABELS);
  expect(result.limitExceeded).toBe(true);
  expect(result.buckets).toHaveLength(0);
});

it("多值雷达分组分别计入成员，计数与下钻行数一致", () => {
  const plugins = createPlugins(),
    cols: ColumnDef[] = [
      { id: "g", title: "Group", type: "multiSelect" },
      ...["x", "y", "z"].map(id => ({ id, title: id, type: "number" })),
    ];
  const config = resolveChartConfig(
    { kind: "radar", agg: "count", dimensionColumnId: "g" },
    cols,
    plugins
  );
  const result = buildRadarChartData(
    [
      { id: "1", g: ["A", "B"], x: 8, y: 3, z: 2 },
      { id: "2", g: ["B"], x: 10, y: null, z: 3 },
    ],
    cols,
    plugins,
    config,
    LABELS
  );
  expect(result.series.find(s => s.label === "B")?.values).toEqual([2, 2, 2]);
  expect(result.drillRowsByKey.get("B")?.map(r => r.id)).toEqual(["1", "2"]);
});

it("引用使用目标字段显示值，进度维度按字段格式区分", () => {
  const plugins = createPlugins();
  const cols: ColumnDef[] = [
    { id: "linked", title: "Links", type: "relation", config: { targetTableId: 9 } },
    {
      id: "ref",
      title: "Ref",
      type: "lookup",
      config: { relationColumnId: "linked", targetColumnId: "state", op: "show" },
    },
    { id: "p", title: "Progress", type: "progress" },
  ];
  const target = {
    id: 9,
    title: "States",
    columns: [
      {
        id: "state",
        title: "State",
        type: "select",
        isPrimary: true,
        config: {
          options: [
            { id: "x", name: "Sales" },
            { id: "y", name: "Support" },
          ],
        },
      },
    ],
    rows: [
      { id: "a", state: "x" },
      { id: "b", state: "y" },
    ],
  };
  const projected = deriveRelatedRows(
    [
      { id: "one", linked: ["a", "b"], p: { current: 2, target: 4 } },
      { id: "two", linked: ["a"], p: { current: 4, target: 4 } },
    ],
    cols,
    { selfId: 3, tables: new Map([[9, target]]), missing: new Set() },
    plugins
  );
  const buckets = (id: string) =>
    buildGroupedChartData(
      projected,
      cols,
      plugins,
      resolveChartConfig({ agg: "count", dimensionColumnId: id }, cols, plugins),
      LABELS
    ).buckets;
  expect(buckets("ref").map(b => [b.label, b.value])).toEqual([
    ["Sales", 2],
    ["Support", 1],
  ]);
  expect(
    buckets("p")
      .map(b => b.label)
      .sort()
  ).toEqual(["100%", "50%"]);
});

it("分类列选项索引在一次聚合中复用", () => {
  const plugins = createPlugins();
  let reads = 0;
  const options = ["A", "B", "C"].map(name => ({
    name,
    get id() {
      reads++;
      return name.toLowerCase();
    },
  }));
  const cols: ColumnDef[] = [{ id: "g", title: "Group", type: "select", config: { options } }];
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: String(i), g: i % 2 ? "a" : "b" }));
  const result = buildGroupedChartData(
    rows,
    cols,
    plugins,
    resolveChartConfig({ dimensionColumnId: "g", agg: "count" }, cols, plugins),
    LABELS
  );
  expect(result.buckets.map(b => [b.label, b.value]).sort()).toEqual([
    ["A", 15],
    ["B", 15],
  ]);
  expect(reads).toBeLessThan(rows.length);
});
