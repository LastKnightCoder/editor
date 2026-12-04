import { describe, expect, it } from "vitest";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../types";
import { deriveRelatedRows, relationTitlesOf, type RelatedTables } from "../relations";
import { createFormulaBudget } from "../formula/budget";
import { getRowDeriver } from "../formula";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as unknown as CellPlugin<unknown>[]);

const books: ColumnDef[] = [
  { id: "title", title: "书名", type: "text", isPrimary: true },
  { id: "rating", title: "评分", type: "star" },
];
const bookRows: RowData[] = [
  { id: "b1", title: "挪威的森林", rating: 4 },
  { id: "b2", title: "海边的卡夫卡", rating: null },
  { id: "b3", title: "刺杀骑士团长", rating: 2 },
];

const authorColumns = (op: string): ColumnDef[] => [
  { id: "name", title: "姓名", type: "text", isPrimary: true },
  { id: "books", title: "书单", type: "relation", config: { targetTableId: 7, limit: "many" } },
  {
    id: "avg",
    title: "平均评分",
    type: "lookup",
    config: { relationColumnId: "books", targetColumnId: "rating", op },
  },
];

const relatedWithBooks: RelatedTables = {
  tables: new Map([[7, { id: 7, title: "书单", columns: books, rows: bookRows }]]),
  missing: new Set(),
};

describe("关联与引用的派生", () => {
  it("平均只计有值的关联行，指向已删除行的 id 不计入", () => {
    const [row] = deriveRelatedRows(
      [{ id: "a1", name: "村上春树", books: ["b1", "b2", "gone", "b3"] }],
      authorColumns("avg"),
      relatedWithBooks,
      plugins
    );
    // 手算：(4 + 2) / 2；b2 未评分不计，gone 已删除不计
    expect(row.avg).toMatchObject({ value: 3 });
    expect(relationTitlesOf(row, "books")).toEqual(["挪威的森林", "海边的卡夫卡", "刺杀骑士团长"]);
  });

  it("目标数据库确认删除后，引用列给出原因且没有关联标题", () => {
    const [row] = deriveRelatedRows(
      [{ id: "a1", name: "村上春树", books: ["b1"] }],
      authorColumns("countAll"),
      { tables: new Map(), missing: new Set([7]) },
      plugins
    );
    expect(row.avg).toMatchObject({ value: null, error: "target-missing" });
    expect(relationTitlesOf(row, "books")).toEqual([]);
  });

  it("自关联读实例内的最新行，而不是宿主快照", () => {
    const columns: ColumnDef[] = [
      { id: "name", title: "任务", type: "text", isPrimary: true },
      { id: "before", title: "前置", type: "relation", config: { targetTableId: 3 } },
    ];
    const rows: RowData[] = [
      { id: "t1", name: "写初稿", before: [] },
      { id: "t2", name: "改稿", before: ["t1"] },
    ];
    const staleSnapshot: RelatedTables = {
      selfId: 3,
      tables: new Map([[3, { id: 3, title: "任务", columns, rows: [] }]]),
      missing: new Set(),
    };
    const derived = deriveRelatedRows(rows, columns, staleSnapshot, plugins);
    expect(relationTitlesOf(derived[1], "before")).toEqual(["写初稿"]);
  });

  it("公式可以引用引用列的汇总结果", () => {
    const columns: ColumnDef[] = [
      ...authorColumns("countAll"),
      {
        id: "double",
        title: "两倍",
        type: "formula",
        config: {
          output: "number",
          expr: {
            kind: "binary",
            op: "*",
            left: { kind: "column", columnId: "avg" },
            right: { kind: "literal", value: 2 },
          },
        },
      },
    ];
    const [row] = deriveRelatedRows(
      [{ id: "a1", name: "村上春树", books: ["b1", "b3"] }],
      columns,
      relatedWithBooks,
      plugins
    );
    const derived = getRowDeriver(columns, plugins)?.(row);
    expect(derived?.double).toMatchObject({ value: 4 });
  });
});

it("引用、公式、再引用按依赖求值，更新另一行后不复用旧值", () => {
  const columns: ColumnDef[] = [
    { id: "rating", title: "评分", type: "number" },
    { id: "rel", title: "关联", type: "relation", config: { targetTableId: 7 } },
    {
      id: "lookup",
      title: "引用",
      type: "lookup",
      config: { relationColumnId: "rel", targetColumnId: "rating", op: "sum" },
    },
    {
      id: "formula",
      title: "公式",
      type: "formula",
      config: {
        output: "number",
        expr: {
          kind: "binary",
          op: "*",
          left: { kind: "column", columnId: "lookup" },
          right: { kind: "literal", value: 2 },
        },
      },
    },
    {
      id: "outer",
      title: "再次引用",
      type: "lookup",
      config: { relationColumnId: "rel", targetColumnId: "formula", op: "sum" },
    },
  ];
  const related: RelatedTables = { selfId: 7, tables: new Map(), missing: new Set() };
  const rows = [
    { id: "a", rating: 4, rel: ["b"] },
    { id: "b", rating: 6, rel: ["a"] },
  ];
  expect(deriveRelatedRows(rows, columns, related, plugins)[0].outer).toMatchObject({ value: 8 });
  const updated = deriveRelatedRows(
    [{ ...rows[0], rating: 5 }, rows[1]],
    columns,
    related,
    plugins
  );
  expect(updated[0].outer).toMatchObject({ value: 10 });
  expect(updated[1].lookup).toMatchObject({ value: 5 });
  columns[2] = {
    ...columns[2],
    config: { relationColumnId: "rel", targetColumnId: "formula", op: "sum" },
  };
  expect(deriveRelatedRows(rows, [...columns], related, plugins)[0].outer).toMatchObject({
    value: null,
    error: "cycle",
  });
});

it.each([
  ["countEmpty", 1],
  ["countNonEmpty", 2],
  ["unique", 2],
])("引用非标量字段时 %s 保留空值和去重语义", (op, expected) => {
  const columns = authorColumns(String(op)).map(c =>
    c.id === "avg"
      ? { ...c, config: { relationColumnId: "books", targetColumnId: "links", op } }
      : c
  );
  const related: RelatedTables = {
    tables: new Map([
      [
        7,
        {
          id: 7,
          title: "书",
          columns: [
            ...books,
            { id: "links", title: "关联", type: "relation", config: { targetTableId: 9 } },
          ],
          rows: [
            { id: "b1", links: ["x"] },
            { id: "b2", links: ["y"] },
            { id: "b3", links: [] },
          ],
        },
      ],
    ]),
    missing: new Set(),
  };
  expect(
    deriveRelatedRows([{ id: "a", books: ["b1", "b2", "b3"] }], columns, related, plugins)[0].avg
  ).toMatchObject({ value: expected });
});

it("长自关联公式链不消耗调用栈，闭环后仍返回循环错误", () => {
  const columns: ColumnDef[] = [
    { id: "name", title: "名称", type: "text", isPrimary: true },
    { id: "rel", title: "下一行", type: "relation", config: { targetTableId: 7 } },
    {
      id: "lookup",
      title: "引用",
      type: "lookup",
      config: { relationColumnId: "rel", targetColumnId: "formula", op: "sum" },
    },
    {
      id: "formula",
      title: "公式",
      type: "formula",
      config: {
        output: "number",
        expr: {
          kind: "call",
          fn: "coalesce",
          args: [
            { kind: "column", columnId: "lookup" },
            { kind: "literal", value: 1 },
          ],
        },
      },
    },
  ];
  const rows: RowData[] = Array.from({ length: 1000 }, (_, i) => ({
    id: `r${i}`,
    name: `行${i}`,
    rel: i < 999 ? [`r${i + 1}`] : [],
  }));
  const related: RelatedTables = { selfId: 7, tables: new Map(), missing: new Set() };
  // 审查复现：第一页沿无环依赖访问第 1000 行时曾耗尽 V8 调用栈。
  expect(deriveRelatedRows(rows, columns, related, plugins)[0].lookup).toMatchObject({ value: 1 });
  const cyclic = rows.map((row, i) => (i === 999 ? { ...row, rel: ["r0"] } : row));
  expect(deriveRelatedRows(cyclic, columns, related, plugins)[0].lookup).toMatchObject({
    value: null,
    error: "cycle",
  });
});

it("派生条件尚未求值时不提前遍历未选中的循环分支", () => {
  const columns: ColumnDef[] = [
    { id: "rel", title: "关联", type: "relation", config: { targetTableId: 7 } },
    {
      id: "lookup",
      title: "引用",
      type: "lookup",
      config: { relationColumnId: "rel", targetColumnId: "formula", op: "sum" },
    },
    {
      id: "flag",
      title: "条件",
      type: "formula",
      config: { output: "boolean", expr: { kind: "literal", value: true } },
    },
    {
      id: "formula",
      title: "公式",
      type: "formula",
      config: {
        output: "number",
        expr: {
          kind: "if",
          test: { kind: "column", columnId: "flag" },
          then: { kind: "literal", value: 7 },
          else: { kind: "column", columnId: "lookup" },
        },
      },
    },
  ];
  const rows = [{ id: "a", rel: ["a"] }];
  const related: RelatedTables = { selfId: 7, tables: new Map(), missing: new Set() };
  expect(deriveRelatedRows(rows, columns, related, plugins)[0].lookup).toMatchObject({ value: 7 });
  expect(() =>
    deriveRelatedRows(rows, columns, { ...related, budget: createFormulaBudget(2, 1000) }, plugins)
  ).toThrow("计算量过大");
  expect(
    deriveRelatedRows(
      rows,
      columns,
      { ...related, budget: createFormulaBudget(100, 1000) },
      plugins
    )[0].lookup
  ).toMatchObject({ value: 7 });
});
