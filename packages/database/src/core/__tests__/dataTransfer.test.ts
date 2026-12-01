import { describe, expect, it } from "vitest";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../types";
import { emptyRelated } from "../relations";
import { exportMatrix, parseHtmlTable, parseTsv, readClipboard, serializeCells, toCsv } from "../clipboard";
import { parseDateText, parseNumberText, parseStarText } from "../textValues";
import { inferField } from "../infer";
import { planPaste } from "../paste";
import { planImport } from "../importPlan";
import type { TableContext } from "../cellChanges";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as unknown as CellPlugin<unknown>[]);

const columns: ColumnDef[] = [
  { id: "title", title: "书名", type: "text", isPrimary: true },
  {
    id: "status",
    title: "状态",
    type: "select",
    config: { options: [{ id: "o1", name: "读完", color: "green" }] },
  },
  { id: "rating", title: "评分", type: "star" },
  { id: "done", title: "读完日期", type: "date" },
];
const rows: RowData[] = [
  { id: "r1", title: "挪威的森林", status: "o1", rating: 4, done: null },
  { id: "r2", title: "三体", status: null, rating: null, done: null },
];
const table = (overrides: Partial<TableContext> = {}): TableContext => ({
  columns,
  rows,
  plugins,
  related: emptyRelated,
  ...overrides,
});
const paste = (block: string[][], start = { rowIndex: 0, columnIndex: 0 }, overflow?: "create" | "truncate") =>
  planPaste(table(), {
    block,
    rowIds: rows.map(row => row.id),
    columnIds: columns.map(column => column.id),
    start,
    overflow,
    allowAddRows: true,
    allowAddColumns: true,
  });

describe("剪贴板与文件格式解析", () => {
  it("制表符文本里引号包裹的格子可以含换行、制表符与转义引号", () => {
    expect(parseTsv('a\t"多\n行"\t"含""引号"\r\nb\tc\t\n')).toEqual([
      ["a", "多\n行", '含"引号'],
      ["b", "c", ""],
    ]);
  });

  it("HTML 表格按 colspan 展开空格，<br> 转为换行", () => {
    expect(parseHtmlTable("<table><tr><td colspan=2>标题</td><td>a<br>b</td></tr></table>")).toEqual([
      ["标题", "", "a\nb"],
    ]);
  });

  it("有 HTML 表格时优先它，否则读制表符文本", () => {
    expect(readClipboard({ html: "<p>x</p>", text: "1\t2" })).toEqual([["1", "2"]]);
  });

  it("CSV 带 BOM，含逗号、引号与换行的格子加引号", () => {
    expect(toCsv(["a", "b"], [["x,y", '说"好"'], ["多\n行", null]])).toBe(
      '﻿a,b\r\n"x,y","说""好"""\r\n"多\n行",\r\n'
    );
  });
});

describe("文本转字段值的边界", () => {
  it("日期认常见写法，拒绝不存在的日子", () => {
    const march = new Date(2026, 2, 1).getTime();
    for (const text of ["2026-03-01", "2026/3/1", "2026.3.1", "2026年3月1日"])
      expect(parseDateText(text)?.time).toBe(march);
    expect(parseDateText("2026-02-30")).toBeUndefined();
    expect(parseDateText("3月1日", new Date(2026, 5, 1))?.time).toBe(march);
    expect(parseDateText("2026-03-01 14:30")).toEqual({
      time: new Date(2026, 2, 1, 14, 30).getTime(),
      hasTime: true,
    });
  });

  it("数字认千分位与货币符号，不把编号里的字母吞掉", () => {
    expect(parseNumberText("¥1,234.5")).toBe(1234.5);
    expect(parseNumberText("12a")).toBeUndefined();
  });

  it("评分只接受范围内、落在步长上的值，星号按个数", () => {
    expect(parseStarText("4.5")).toBe(4.5);
    expect(parseStarText("4.3")).toBeUndefined();
    expect(parseStarText("★★★")).toBe(3);
    expect(parseStarText("五星")).toBeUndefined();
  });

  it("类型推断：带前导 0 的编号按文本，少量重复取值按单选", () => {
    expect(inferField(["007", "012", "123"]).type).toBe("text");
    expect(inferField(["在读", "读完", "在读", "想读"]).type).toBe("select");
    expect(inferField(["1", "2", "3.5"]).type).toBe("number");
  });
});

describe("粘贴", () => {
  it("超出现有行时新增行，没有的选项直接新建，转换不了的值留空并标出", () => {
    const plan = paste([["长安的荔枝", "搁置", "五星"]], { rowIndex: 1, columnIndex: 0 });
    expect(plan.kind).toBe("apply");
    if (plan.kind !== "apply") return;
    const options = (plan.changes.columnConfigs.status as { options: { name: string }[] }).options;
    expect(options.map(option => option.name)).toEqual(["读完", "搁置"]);
    expect(plan.report.invalid).toEqual([{ rowId: "r2", columnId: "rating" }]);

    const two = paste([["a"], ["b"], ["c"]], { rowIndex: 1, columnIndex: 0 });
    if (two.kind !== "apply") throw new Error("expected apply");
    expect(two.newRows).toBe(2);
    expect(two.changes.insertRows.map(row => row.title)).toEqual(["b", "c"]);
  });

  it("剪贴板比右边的列宽时先问，新建的列按内容推断类型", () => {
    expect(paste([["x", "1"]], { rowIndex: 0, columnIndex: 3 })).toEqual({
      kind: "ask",
      extraColumns: 1,
      availableColumns: 1,
    });
    const created = paste([["2026-01-01", "12"]], { rowIndex: 0, columnIndex: 3 }, "create");
    if (created.kind !== "apply") throw new Error("expected apply");
    expect(created.changes.addColumns.map(column => column.type)).toEqual(["number"]);
    const truncated = paste([["2026-01-01", "12"]], { rowIndex: 0, columnIndex: 3 }, "truncate");
    if (truncated.kind !== "apply") throw new Error("expected apply");
    expect(truncated.changes.addColumns).toEqual([]);
  });

  it("在 Tau 里复制再粘回，选项、评分与日期保持原值", () => {
    const dated: RowData[] = [{ ...rows[0], done: { start: new Date(2026, 0, 12).getTime(), end: null } }];
    const { text, html } = serializeCells(exportMatrix(dated, columns, plugins).rows);
    const plan = planPaste(table({ rows: [...dated, rows[1]] }), {
      block: readClipboard({ html, text }),
      rowIds: ["r2"],
      columnIds: columns.map(column => column.id),
      start: { rowIndex: 0, columnIndex: 0 },
      allowAddRows: false,
      allowAddColumns: false,
    });
    if (plan.kind !== "apply") throw new Error("expected apply");
    const written = Object.fromEntries(plan.changes.patches.map(p => [p.columnId, p.value]));
    expect(written).toEqual({
      title: "挪威的森林",
      status: "o1",
      rating: 4,
      done: { start: new Date(2026, 0, 12).getTime(), end: null },
    });
  });
});

describe("导入到已有表", () => {
  const source = {
    headers: ["书名", "评分"],
    records: [
      ["三体", "5"],
      ["挪威的森林", ""],
      ["新书", "3"],
    ],
  };
  const targets = [
    { kind: "column" as const, columnId: "title" },
    { kind: "column" as const, columnId: "rating" },
  ];

  it("按书名更新已有行时，文件里的空值不覆盖原值", () => {
    const plan = planImport(table(), source, targets, { mode: "update", columnId: "title" });
    expect(plan.inserted).toBe(1);
    expect(plan.updated).toBe(2);
    expect(plan.changes.patches).toEqual(
      expect.arrayContaining([
        { rowId: "r2", columnId: "rating", value: 5 },
        { rowId: "r1", columnId: "title", value: "挪威的森林" },
      ])
    );
    expect(plan.changes.patches).not.toContainEqual(expect.objectContaining({ rowId: "r1", columnId: "rating" }));
    expect(plan.undo.updatedCells).toContainEqual({ rowId: "r2", columnId: "rating", before: null, after: 5 });
  });

  it("选跳过时同名的行不导入", () => {
    const plan = planImport(table(), source, targets, { mode: "skip", columnId: "title" });
    expect(plan.inserted).toBe(1);
    expect(plan.skippedRows).toBe(2);
    expect(plan.changes.patches).toEqual([]);
  });
});
