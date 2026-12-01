import { describe, expect, it, vi } from "vitest";
import { createDatabaseStore } from "../../DatabaseStore";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../types";
import { emptyRelated } from "../relations";
import {
  parseHtmlTable,
  parseTsv,
  readClipboard,
  serializeCells,
  serializeCopiedCells,
  exportCell,
  parseDelimited,
  writeClipboard,
  toCsv,
} from "../clipboard";
import { parseDateText, parseNumberText, parseStarText } from "../textValues";
import { inferField } from "../infer";
import { planPaste } from "../paste";
import { planImport, countImportMatches, buildImportedTable } from "../importPlan";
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
const paste = (
  block: string[][],
  start = { rowIndex: 0, columnIndex: 0 },
  overflow?: "create" | "truncate"
) =>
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
    expect(
      parseHtmlTable("<table><tr><td colspan=2>标题</td><td>a<br>b</td></tr></table>")
    ).toEqual([["标题", "", "a\nb"]]);
  });

  it("有 HTML 表格时优先它，否则读制表符文本", () => {
    expect(readClipboard({ html: "<p>x</p>", text: "1\t2" })).toEqual([["1", "2"]]);
  });

  it("CSV 带 BOM，含逗号、引号与换行的格子加引号", () => {
    const headers = ["a", "b"];
    const records = [
      ["x,y", '说"好"'],
      ["多\n行", ""],
      ["  保留空白  ", " "],
    ];
    const csv = toCsv(headers, records);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(parseDelimited(csv, ",")).toEqual([headers, ...records]);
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
    // 百分比格式的列按小数存，Excel 复制出的「80%」要读回 0.8
    const number = plugins.getModel("number")!;
    const column = { id: "n", title: "完成率", type: "number" };
    expect(number.fromText?.("80%", column)).toBe(0.8);
    expect(number.fromText?.("33.3%", column)).toBe(0.333);
    expect(number.fromText?.("0.8", column)).toBe(0.8);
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
    const dated: RowData[] = [
      { ...rows[0], done: { start: new Date(2026, 0, 12).getTime(), end: null } },
    ];
    const { text, html } = serializeCopiedCells(dated, columns, plugins);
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
    expect(plan.changes.patches).not.toContainEqual(
      expect.objectContaining({ rowId: "r1", columnId: "rating" })
    );
    expect(plan.undo.updatedCells).toContainEqual({
      rowId: "r2",
      columnId: "rating",
      before: null,
      after: 5,
    });
  });

  it("选跳过时同名的行不导入", () => {
    const plan = planImport(table(), source, targets, { mode: "skip", columnId: "title" });
    expect(plan.inserted).toBe(1);
    expect(plan.skippedRows).toBe(2);
    expect(plan.changes.patches).toEqual([]);
  });
});

describe("数据进出的回归边界", () => {
  it("混合更新与新增时，单选和多选共用补齐后的选项", () => {
    for (const type of ["select", "multiSelect"]) {
      const cols = [columns[0], { ...columns[1], type }];
      const before = [{ id: "r1", title: "旧行", status: null }];
      const plan = planImport(
        table({ columns: cols, rows: before }),
        {
          headers: ["书名", "状态"],
          records: [
            ["旧行", "更新选项"],
            ["新行", "新增选项"],
          ],
        },
        [
          { kind: "column", columnId: "title" },
          { kind: "column", columnId: "status" },
        ],
        { mode: "update", columnId: "title" }
      );
      const store = createDatabaseStore(cols, before, undefined, undefined, undefined, plugins);
      store.getState().applyCellChanges(plan.changes);
      const state = store.getState();
      expect(state.rows.map(row => plugins.getCellText(row.status, state.columns[1]))).toEqual([
        "更新选项",
        "新增选项",
      ]);
      store.getState().undo();
      expect(store.getState().rows).toEqual(before);
      expect(store.getState().columns).toEqual(cols);
    }
  });

  it("撤销导入保留手工配置、改值及仍被使用的导入选项", () => {
    const plan = planImport(
      table(),
      {
        headers: ["书名", "状态", "附加"],
        records: [
          ["挪威的森林", "导入选项", "1"],
          ["新书", "未再使用的选项", "2"],
        ],
      },
      [
        { kind: "column", columnId: "title" },
        { kind: "column", columnId: "status" },
        { kind: "new", title: "附加", type: "number" },
      ],
      { mode: "update", columnId: "title" }
    );
    const store = createDatabaseStore(columns, rows, undefined, undefined, undefined, plugins);
    store.getState().applyCellChanges(plan.changes);
    const config = store.getState().columns[1].config as {
      options: { id: string; name: string; color: string }[];
    };
    const imported = config.options.find(option => option.name === "导入选项")!;
    store.getState().editColumn("status", {
      config: {
        ...config,
        custom: true,
        options: [
          ...config.options.map(option =>
            option.id === "o1" ? { ...option, color: "blue" } : option
          ),
          { id: "manual", name: "手工选项", color: "red" },
        ],
      },
    });
    store.getState().updateCellValue("r1", "status", "manual");
    store.getState().updateCellValue("r2", "status", imported.id);
    store.getState().revertImport(plan.undo);
    const state = store.getState();
    expect(state.rows.map(row => row.id)).toEqual(["r1", "r2"]);
    expect(state.columns.map(column => column.id)).toEqual(columns.map(column => column.id));
    expect(state.rows.map(row => plugins.getCellText(row.status, state.columns[1]))).toEqual([
      "手工选项",
      "导入选项",
    ]);
    const restored = state.columns[1].config as typeof config & { custom: boolean };
    expect(restored.options.some(option => option.name === "未再使用的选项")).toBe(false);
    expect(restored.options.find(option => option.id === "o1")?.color).toBe("blue");
    expect(restored.custom).toBe(true);
  });

  it("粘贴与导入均跳过只读列，且不修改选项配置", () => {
    const readonlyColumns = columns.map(column => ({ ...column, readonly: true }));
    const context = table({ columns: readonlyColumns });
    const pasted = planPaste(context, {
      block: [["覆盖", "新选项"]],
      rowIds: ["r1"],
      columnIds: ["title", "status"],
      start: { rowIndex: 0, columnIndex: 0 },
      allowAddRows: false,
      allowAddColumns: false,
    });
    if (pasted.kind !== "apply") throw new Error("expected apply");
    expect(pasted.changes.patches).toEqual([]);
    expect(pasted.changes.columnConfigs).toEqual({});
    const imported = planImport(
      context,
      { headers: ["状态"], records: [["新选项"]] },
      [{ kind: "column", columnId: "status" }],
      { mode: "append" }
    );
    expect(imported.changes.insertRows[0].status).toBeNull();
    expect(imported.changes.columnConfigs).toEqual({});
  });

  it("格式化数字和日期仍按同一个字段值匹配更新或跳过", () => {
    const day = new Date(2026, 2, 1).getTime();
    for (const [column, value, raw] of [
      [{ id: "key", title: "键", type: "number", config: { precision: 2 } }, 1.5, 1.5],
      [{ id: "key", title: "键", type: "date" }, { start: day, end: day }, "2026/3/1"],
    ] as const) {
      const context = table({ columns: [column], rows: [{ id: "r1", key: value }] });
      const source = { headers: ["键"], records: [[raw]] };
      const targets = [{ kind: "column" as const, columnId: "key" }];
      expect(countImportMatches(context, source, targets, "key")).toBe(1);
      expect(
        planImport(context, source, targets, { mode: "update", columnId: "key" }).inserted
      ).toBe(0);
      expect(
        planImport(context, source, targets, { mode: "skip", columnId: "key" }).skippedRows
      ).toBe(1);
    }
  });

  it("内部复制保留日期范围和同名目标的关联 id", () => {
    const cols: ColumnDef[] = [
      { id: "date", title: "日期", type: "date", config: { isRange: true, showTime: true } },
      {
        id: "author",
        title: "作者",
        type: "relation",
        config: { targetTableId: 2, limit: "many" },
      },
    ];
    const value = {
      start: new Date(2026, 2, 1, 14, 30, 15).getTime(),
      end: new Date(2026, 2, 3).getTime(),
    };
    const source = { id: "r1", date: value, author: ["a2"] };
    const related = {
      ...emptyRelated,
      tables: new Map([
        [
          2,
          {
            id: 2,
            title: "目标",
            columns: [columns[0]],
            rows: [
              { id: "a1", title: "同名" },
              { id: "a2", title: "同名" },
            ],
          },
        ],
      ]),
    };
    const plan = planPaste(table({ columns: cols, rows: [source, { id: "r2" }], related }), {
      block: readClipboard(serializeCopiedCells([source], cols, plugins)),
      rowIds: ["r2"],
      columnIds: ["date", "author"],
      start: { rowIndex: 0, columnIndex: 0 },
      allowAddRows: false,
      allowAddColumns: false,
    });
    if (plan.kind !== "apply") throw new Error("expected apply");
    expect(plan.changes.patches).toEqual([
      { rowId: "r2", columnId: "date", value },
      { rowId: "r2", columnId: "author", value: ["a2"] },
    ]);
  });

  it("内部复制保留重名选项的 id，选项名中的分隔符不产生新选项", () => {
    const cols: ColumnDef[] = [
      {
        id: "select",
        title: "单选",
        type: "select",
        config: {
          options: [
            { id: "first", name: "同名", color: "red" },
            { id: "second", name: "同名", color: "blue" },
          ],
        },
      },
      {
        id: "tags",
        title: "多选",
        type: "multiSelect",
        config: { options: [{ id: "literal", name: "包含,分隔、符", color: "red" }] },
      },
    ];
    const row = { id: "r1", select: "second", tags: ["literal"] };
    const plan = planPaste(table({ columns: cols, rows: [row, { id: "r2" }] }), {
      block: readClipboard(serializeCopiedCells([row], cols, plugins)),
      rowIds: ["r2"],
      columnIds: ["select", "tags"],
      start: { rowIndex: 0, columnIndex: 0 },
      allowAddRows: false,
      allowAddColumns: false,
    });
    if (plan.kind !== "apply") throw new Error("expected apply");
    expect(plan.changes.patches).toEqual([
      { rowId: "r2", columnId: "select", value: "second" },
      { rowId: "r2", columnId: "tags", value: ["literal"] },
    ]);
    expect(plan.changes.columnConfigs).toEqual({});
  });

  it("旧格式日期导出仍保留日期而非空值", () => {
    const time = new Date(2026, 2, 1).getTime();
    expect(exportCell({ id: "r1", done: time }, columns[3], plugins)).toEqual({ date: time });
  });

  it("HTML 跨行合并为后续行保留列位置", () => {
    expect(
      parseHtmlTable('<table><tr><td rowspan="2">A</td><td>B</td></tr><tr><td>C</td></tr></table>')
    ).toEqual([
      ["A", "B"],
      ["", "C"],
    ]);
  });

  it("超过单次导入上限时在转换前拒绝", () => {
    const source = { headers: ["书名"], records: Array<string[]>(50_001) };
    expect(() =>
      planImport(table(), source, [{ kind: "column", columnId: "title" }], { mode: "append" })
    ).toThrow("最多导入");
    expect(() => buildImportedTable({ plugins, related: emptyRelated }, source)).toThrow(
      "最多导入"
    );
  });
});

it("富格式剪贴板被拒绝时仍可复制纯文本", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  let written = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: async () => {
        throw new Error("不支持此格式");
      },
      writeText: async (text: string) => {
        written = text;
      },
    },
  });
  vi.stubGlobal("ClipboardItem", class {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const data = [["多\n行", "  空白  "]];
    const { text, html } = serializeCells(data);
    await writeClipboard(text, html);
    expect(parseTsv(written)).toEqual(data);
  } finally {
    warn.mockRestore();
    vi.unstubAllGlobals();
    if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("分隔符解析在分配超限行列前停止，带引号的换行不增加行数", () => {
  expect(parseDelimited('"多\n行",a', ",", { maxRows: 1, maxCells: 2 })).toEqual([["多\n行", "a"]]);
  expect(() => parseDelimited("a\nb", ",", { maxRows: 1 })).toThrow("超过 1 行");
  expect(() => parseDelimited("a,b,c", ",", { maxCells: 2 })).toThrow("单元格过多");
});
