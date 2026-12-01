import { describe, expect, it } from "vitest";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../types";
import { deriveRelatedRows, relationTitlesOf, type RelatedTables } from "../relations";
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
    expect(row.avg).toMatchObject({ value: null, error: "关联的数据库已删除" });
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
