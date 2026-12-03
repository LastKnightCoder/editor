import { describe, expect, it } from "vitest";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import { projectDatabase, emptyQuery } from "../projection";
import { buildTableVirtualItems, TABLE_GROUP_HEADER_HEIGHT } from "../tableGroups";
import {
  EMPTY_ROW_HIGHLIGHT,
  MAX_FROZEN_COLUMNS,
  TABLE_ROW_HEIGHT_PX,
  createHighlightEvaluator,
  hasRelativeDateHighlight,
  readTableViewOptions,
} from "../tableHighlight";
import type { ColumnDef, RowData, TableHighlightRule, TableViewConfig } from "../../types";

const createPlugins = () => {
  const pm = new PluginManager();
  pm.registerPlugins(builtInPlugins as never);
  return pm;
};

describe("readTableViewOptions", () => {
  it("空配置返回默认值，非法值安全归一化", () => {
    expect(readTableViewOptions(undefined)).toEqual({
      collapsedGroups: [],
      rowHeight: "compact",
      frozenColumnCount: 0,
      highlightRules: [],
    });

    const normalized = readTableViewOptions({
      viewOptions: {
        table: {
          collapsedGroups: ["g1", 123],
          rowHeight: "huge",
          frozenColumnCount: 9,
          highlightRules: [
            { id: "", scope: "row", fieldId: "a", operator: "包含", value: "x", color: "red" },
            {
              id: "r1",
              enabled: false,
              scope: "cell",
              fieldId: "score",
              operator: "大于",
              value: 80,
              color: "invalid-color",
            },
          ],
        },
      },
    });

    expect(normalized.collapsedGroups).toEqual(["g1"]);
    expect(normalized.rowHeight).toBe("compact");
    expect(normalized.frozenColumnCount).toBe(MAX_FROZEN_COLUMNS);
    expect(normalized.highlightRules).toEqual([
      {
        id: "r1",
        enabled: false,
        scope: "cell",
        fieldId: "score",
        operator: "大于",
        value: 80,
        color: "amber",
      },
    ]);
  });

  it("负数或 NaN 冻结列数归零", () => {
    expect(
      readTableViewOptions({ viewOptions: { table: { frozenColumnCount: -2 } } }).frozenColumnCount
    ).toBe(0);
    expect(
      readTableViewOptions({ viewOptions: { table: { frozenColumnCount: Number.NaN } } })
        .frozenColumnCount
    ).toBe(0);
  });
});

describe("createHighlightEvaluator", () => {
  const plugins = createPlugins();
  const columns: ColumnDef[] = [
    { id: "title", title: "标题", type: "text", isPrimary: true },
    { id: "amount", title: "金额", type: "number" },
    { id: "done", title: "完成", type: "checkbox" },
    { id: "due", title: "截止日期", type: "date" },
    {
      id: "risk",
      title: "风险标记",
      type: "formula",
      config: {
        output: "text",
        expr: {
          kind: "if",
          test: {
            kind: "compare",
            op: ">=",
            left: { kind: "column", columnId: "amount" },
            right: { kind: "literal", value: 1000 },
          },
          then: { kind: "literal", value: "高风险" },
          else: { kind: "literal", value: "常规" },
        },
      },
    },
  ];

  const baseView: TableViewConfig = {
    columnOrder: columns.map(c => c.id),
    rowOrder: ["r1", "r2", "r3"],
    sorts: [],
    filters: null,
    groupBy: null,
  };

  it("按规则顺序取首条整行命中，单元格规则独立叠在整行之上", () => {
    const rows: RowData[] = [
      { id: "r1", title: "大额急单", amount: 1500, done: false },
      { id: "r2", title: "常规已完成", amount: 200, done: true },
      { id: "r3", title: "普通单", amount: 100, done: false },
    ];
    const projected = projectDatabase(rows, columns, baseView, emptyQuery, plugins).rows;

    const rules: TableHighlightRule[] = [
      // 禁用规则必须被忽略
      {
        id: "disabled",
        enabled: false,
        scope: "row",
        fieldId: "title",
        operator: "不为空",
        value: null,
        color: "purple",
      },
      // 未填值的需要值规则必须被忽略，不能误刷全表
      {
        id: "incomplete",
        enabled: true,
        scope: "row",
        fieldId: "title",
        operator: "包含",
        value: "",
        color: "blue",
      },
      // 公式列整行标红
      {
        id: "high-risk-row",
        enabled: true,
        scope: "row",
        fieldId: "risk",
        operator: "等于",
        value: "高风险",
        color: "red",
      },
      // 同行第二条整行规则不会覆盖首条命中的红色
      {
        id: "second-row-rule",
        enabled: true,
        scope: "row",
        fieldId: "amount",
        operator: "大于",
        value: 500,
        color: "amber",
      },
      // 单元格规则叠加在大额行金额列上
      {
        id: "amount-cell",
        enabled: true,
        scope: "cell",
        fieldId: "amount",
        operator: "大于",
        value: 1000,
        color: "amber",
      },
      // 已完成行置灰
      {
        id: "done-row",
        enabled: true,
        scope: "row",
        fieldId: "done",
        operator: "已选",
        value: null,
        color: "muted",
      },
      // 一元空值规则（TextPlugin.为空 未声明 requiresValue，应直接生效）
      {
        id: "empty-title-cell",
        enabled: true,
        scope: "cell",
        fieldId: "title",
        operator: "为空",
        value: null,
        color: "blue",
      },
    ];

    const evaluate = createHighlightEvaluator(rules, columns, plugins);

    expect(evaluate(projected[0])).toEqual({
      rowColor: "red",
      cellColors: { amount: "amber" },
    });
    expect(evaluate(projected[1])).toEqual({
      rowColor: "muted",
      cellColors: {},
    });
    expect(evaluate(projected[2])).toBe(EMPTY_ROW_HIGHLIGHT);
    expect(evaluate({ id: "r4", title: "", amount: 0, done: false })).toEqual({
      rowColor: null,
      cellColors: { title: "blue" },
    });
  });

  it("支持动态相对日期条件高亮，并正确报告 hasRelativeDateHighlight", () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);

    const rows: RowData[] = [
      { id: "r1", title: "昨日到期", due: { start: yesterday.getTime(), end: null } },
      { id: "r2", title: "明日到期", due: { start: tomorrow.getTime(), end: null } },
    ];
    const projected = projectDatabase(rows, columns, baseView, emptyQuery, plugins).rows;

    const rules: TableHighlightRule[] = [
      {
        id: "overdue",
        enabled: true,
        scope: "row",
        fieldId: "due",
        operator: "早于",
        value: { kind: "relative", preset: "today" },
        color: "red",
      },
    ];

    expect(hasRelativeDateHighlight(rules)).toBe(true);
    expect(hasRelativeDateHighlight([{ ...rules[0], enabled: false }])).toBe(false);

    const evaluate = createHighlightEvaluator(rules, columns, plugins);
    expect(evaluate(projected[0]).rowColor).toBe("red");
    expect(evaluate(projected[1])).toBe(EMPTY_ROW_HIGHLIGHT);
  });
});

describe("buildTableVirtualItems 行高参数", () => {
  it("数据行使用指定行高，分组表头保持固定高度", () => {
    const groupCol: ColumnDef = { id: "status", title: "状态", type: "text" };
    const items = buildTableVirtualItems(
      [
        {
          key: "open",
          label: "进行中",
          column: groupCol,
          rows: [
            { id: "r1", status: "进行中" },
            { id: "r2", status: "进行中" },
          ],
        },
      ],
      true,
      new Set(),
      TABLE_ROW_HEIGHT_PX.tall
    );

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ type: "group-header", height: TABLE_GROUP_HEADER_HEIGHT });
    expect(items[1]).toMatchObject({ type: "row", height: 96 });
    expect(items[2]).toMatchObject({ type: "row", height: 96 });
  });
});
