import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import mainSql from "@tau/db-schema/schema/main.sql?raw";
vi.mock("electron");
vi.mock("../video-note-index-queue");
import DataTableTable from "../tables/data-table";
import DataTableQueryTable from "../tables/data-table-query";
import DataTableViewTable from "../tables/data-table-view";
import {
  collectQueryData,
  executeQuery,
  parseQuery,
  validateQueryResult,
  QUERY_LIMITS,
} from "@tau/shared/query-database";
import type { FormulaExpr, FormulaValueType } from "@tau/shared/database-types";
import { builtInFieldModels, compileFormulaColumn, type ColumnDef } from "@tau/database/model";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(mainSql);
});
afterEach(() => db.close());

it("查询定义按版本更新，过期修改不覆盖其他窗口的代码", () => {
  const table = DataTableTable.create(db, { columns: [], rows: [] });
  DataTableQueryTable.attach(db, table.id, {
    version: 1,
    language: "dsl",
    code: "TABLE title FROM cards",
  });
  const definition = { version: 1, language: "dsl", code: "TABLE title FROM articles" } as const;
  const saved = DataTableQueryTable.update(db, {
    tableId: table.id,
    definition,
    expectedRevision: 1,
  });
  expect(saved?.definition).toEqual(definition);
  expect(
    db.prepare("SELECT operation_id,operation_action FROM operation ORDER BY id DESC LIMIT 1").get()
  ).toEqual({ operation_id: table.id, operation_action: "update" });
  expect(() =>
    DataTableQueryTable.update(db, {
      tableId: table.id,
      definition: { ...definition, code: "TABLE title FROM projects" },
      expectedRevision: 1,
    })
  ).toThrow("已被修改");
  expect(DataTableQueryTable.get(db, table.id)?.definition).toEqual(definition);
});

it("查询表拒绝数据写入，同时允许保存视图配置且不持久化计算结果", () => {
  const table = DataTableTable.create(db, { columns: [], rows: [] });
  DataTableQueryTable.attach(db, table.id, {
    version: 1,
    language: "dsl",
    code: "TABLE title FROM cards",
  });
  expect(() => DataTableTable.update(db, { id: table.id, rows: [{ id: "injected" }] })).toThrow(
    "只读"
  );
  expect(() =>
    DataTableTable.applyChanges(db, {
      id: table.id,
      rows: { upsert: [{ id: "injected" }], inserted: ["injected"], remove: [] },
    })
  ).toThrow("只读");
  expect(() =>
    DataTableTable.patchRow(db, {
      tableId: table.id,
      rowId: "injected",
      patch: { title: "写入" },
      expected: {},
    })
  ).toThrow("只读");
  const view = DataTableViewTable.listByTableId(db, table.id)[0];
  DataTableViewTable.update(db, {
    ...view,
    config: { ...view.config, columnWidths: { "q:title": 350 }, hiddenColumnIds: ["q:source"] },
  });
  expect(DataTableViewTable.getById(db, view.id)?.config.columnWidths).toEqual({ "q:title": 350 });
  expect(DataTableViewTable.getById(db, view.id)?.config.hiddenColumnIds).toEqual(["q:source"]);
  const detail = DataTableTable.getDetail(db, table.id);
  expect(detail.table?.query?.definition.code).toBe("TABLE title FROM cards");
  expect(detail.table?.rows).toEqual([]);
});

it("项目范围区分根文档和子文档，循环目录不会重复，范围参数可叠加标签与时间", async () => {
  db.exec(`INSERT INTO project(id,create_time,update_time,title,children) VALUES(1,1,1,'项目','[11,20]');
    INSERT INTO project_item(id,create_time,update_time,title,children,parents,projects,project_item_type,tags) VALUES
    (11,1,10,'根文档','[12]','[]','[1]','document','[]'),
    (12,2,20,'子文档','[11]','[11]','[1]','document','["读书/摘录"]'),
    (20,1,10,'白板','[]','[]','[1]','white-board','[]'),
    (30,1,30,'未挂接文档','[]','[]','[1]','document','["读书"]');`);
  const context = { now: 1, today: "2026-11-26", timeZone: "Asia/Shanghai", params: {} };
  const query = parseQuery('TABLE id,parent FROM documents WHERE kind="document"');
  const roots = await executeQuery(
    query,
    async request =>
      DataTableQueryTable.read(db, { ...request, options: { projectId: 1, deep: false } }),
    context
  );
  expect(roots.rows.map(row => row.id)).toEqual(["document:11"]);
  const all = await executeQuery(
    query,
    async request =>
      DataTableQueryTable.read(db, { ...request, options: { projectId: 1, deep: true } }),
    context
  );
  expect(all.rows.map(row => [row.id, row.values.parent])).toEqual([
    ["document:11", ""],
    ["document:12", "根文档"],
  ]);
  const tagged = await DataTableQueryTable.read(db, {
    source: "documents",
    options: { projectId: 1, tag: "读书", updatedAfter: 20 },
  });
  expect(tagged.items.map(row => row.id)).toEqual(["document:12"]);
});

it("普通数据库一次读取完整快照，将日期与选项投影为查询协议", async () => {
  const table = DataTableTable.create(db, {
    columns: [
      { id: "date", title: "日期", type: "date" },
      {
        id: "status",
        title: "状态",
        type: "select",
        config: { options: [{ id: "option-1", name: "进行中" }] },
      },
    ],
    rows: Array.from({ length: 205 }, (_, index) => ({
      id: `r:${index}`,
      date: { start: 123456, end: null },
      status: "option-1",
    })),
  });
  const first = await DataTableQueryTable.read(db, {
    source: "tables",
    options: { tableId: table.id },
  });
  expect(first.items.map(row => row.id)).toEqual(
    Array.from({ length: 205 }, (_, index) => `r:${index}`)
  );
  expect(first.items[0]).toEqual({ id: "r:0", date: 123456, status: "进行中" });
  expect(first.cursor).toBeUndefined();
  const result = await executeQuery(
    parseQuery('TABLE id, field("date") AS "日期", field("status") AS "状态" FROM tables'),
    async request => DataTableQueryTable.read(db, request),
    { now: 0, today: "2026-11-25", timeZone: "Asia/Shanghai", params: { tableId: table.id } }
  );
  expect(new Set(result.rows.map(row => row.id))).toEqual(
    new Set(Array.from({ length: 205 }, (_, index) => `r:${index}`))
  );
  expect(result.columns.map(column => column.type)).toEqual(["text", "date", "select"]);
});

it("关联标题与派生列（引用汇总、引用原样、公式链与空公式）按字段语义暴露并可参与查询筛选", async () => {
  const target = DataTableTable.create(db, {
    columns: [
      { id: "num", title: "编号", type: "number", isPrimary: true },
      {
        id: "tag",
        title: "分类",
        type: "select",
        config: {
          options: [
            { id: "t-core", name: "核心" },
            { id: "t-ext", name: "扩展" },
          ],
        },
      },
      { id: "cost", title: "成本", type: "number" },
    ],
    rows: [
      { id: "a", num: 42, tag: "t-core", cost: 30 },
      { id: "a2", num: 18, tag: "t-ext", cost: 20 },
    ],
  });
  const baseColumns: ColumnDef[] = [
    { id: "name", title: "项目", type: "text", isPrimary: true },
    { id: "revenue", title: "收入", type: "number" },
    { id: "rel", title: "关联", type: "relation", config: { targetTableId: target.id } },
    {
      id: "lookupSum",
      title: "总成本",
      type: "lookup",
      config: { relationColumnId: "rel", targetColumnId: "cost", op: "sum" },
    },
    {
      id: "lookupShow",
      title: "引用分类",
      type: "lookup",
      config: { relationColumnId: "rel", targetColumnId: "tag", op: "show" },
    },
  ];
  const profitCompiled = compileFormulaColumn("[收入] - [总成本]", baseColumns, builtInFieldModels);
  if (!profitCompiled.ok) throw new Error(profitCompiled.message);
  const profitCol: ColumnDef = {
    id: "profit",
    title: "利润",
    type: "formula",
    config: { expr: profitCompiled.expr, output: profitCompiled.output },
  };
  const profitableCompiled = compileFormulaColumn(
    "[利润] > 0",
    [...baseColumns, profitCol],
    builtInFieldModels
  );
  if (!profitableCompiled.ok) throw new Error(profitableCompiled.message);
  const source = DataTableTable.create(db, {
    columns: [
      ...baseColumns,
      profitCol,
      {
        id: "profitable",
        title: "盈利",
        type: "formula",
        config: { expr: profitableCompiled.expr, output: profitableCompiled.output },
      },
      { id: "emptyFormula", title: "未配置公式", type: "formula" },
      {
        id: "brokenLookup",
        title: "失效引用",
        type: "lookup",
        config: { relationColumnId: "missing_rel", targetColumnId: "cost", op: "sum" },
      },
    ],
    rows: [
      { id: "b1", name: "盈利单", revenue: 120, rel: ["a", "a2"] },
      { id: "b2", name: "亏损单", revenue: 10, rel: ["a"] },
    ],
  });

  const page = await DataTableQueryTable.read(db, {
    source: "tables",
    options: { tableId: source.id },
  });
  expect(page.items[0]).toMatchObject({
    id: "b1",
    rel: ["42", "18"],
    lookupSum: 50,
    lookupShow: ["核心", "扩展"],
    profit: 70,
    profitable: true,
    emptyFormula: null,
    brokenLookup: null,
  });
  expect(page.items[1]).toMatchObject({
    id: "b2",
    rel: ["42"],
    lookupSum: 30,
    lookupShow: ["核心"],
    profit: -20,
    profitable: false,
    emptyFormula: null,
    brokenLookup: null,
  });

  const fieldTypes = Object.fromEntries((page.fields ?? []).map(f => [f.key, f.type]));
  expect(fieldTypes).toMatchObject({
    rel: "multiSelect",
    lookupSum: "number",
    lookupShow: "multiSelect",
    profit: "number",
    profitable: "boolean",
    emptyFormula: "text",
    brokenLookup: "number",
  });

  // 端到端通过查询 DSL 按派生公式列与引用列筛选并校验结果类型
  const queried = await executeQuery(
    parseQuery(
      'TABLE field("name") AS "项目", field("lookupSum") AS "总成本", field("lookupShow") AS "分类", field("profit") AS "利润", field("profitable") AS "盈利" FROM tables WHERE field("profit") > 0'
    ),
    async request => DataTableQueryTable.read(db, request),
    { now: 0, today: "2026-12-04", timeZone: "Asia/Shanghai", params: { tableId: source.id } }
  );
  expect(queried.rows).toHaveLength(1);
  expect(queried.rows[0].values).toEqual({
    项目: "盈利单",
    总成本: 50,
    分类: ["核心", "扩展"],
    利润: 70,
    盈利: true,
  });
  expect(queried.columns.map(col => col.type)).toEqual([
    "text",
    "number",
    "multiSelect",
    "number",
    "boolean",
  ]);
});

it("超过 200 行的自关联仍能解析后续目标行标题与引用值", async () => {
  const placeholder = DataTableTable.create(db, { columns: [], rows: [] });
  const rows = Array.from({ length: 205 }, (_, i) => ({
    id: `r:${i}`,
    title: `节点${i}`,
    score: i,
    parent: i === 0 ? ["r:204"] : [],
  }));
  const selfCols: ColumnDef[] = [
    { id: "title", title: "名称", type: "text", isPrimary: true },
    { id: "score", title: "分值", type: "number" },
    { id: "parent", title: "上级", type: "relation", config: { targetTableId: placeholder.id } },
    {
      id: "parentScore",
      title: "上级分值",
      type: "lookup",
      config: { relationColumnId: "parent", targetColumnId: "score", op: "sum" },
    },
  ];
  db.prepare("UPDATE data_tables SET columns = ?, rows = ? WHERE id = ?").run(
    JSON.stringify(selfCols),
    JSON.stringify(rows),
    placeholder.id
  );
  const firstPage = await DataTableQueryTable.read(db, {
    source: "tables",
    options: { tableId: placeholder.id },
  });
  expect(firstPage.items[0]).toMatchObject({
    id: "r:0",
    parent: ["节点204"],
    parentScore: 204,
  });
});

const literal = (value: number | string | boolean | null): FormulaExpr => ({
  kind: "literal",
  value,
});
const columnRef = (columnId: string): FormulaExpr => ({ kind: "column", columnId });
const formulaColumn = (
  id: string,
  expr: FormulaExpr,
  output: FormulaValueType = "number"
): ColumnDef => ({ id, title: id, type: "formula", config: { expr, output } });
const relationColumn = (targetTableId: number): ColumnDef => ({
  id: "rel",
  title: "关联",
  type: "relation",
  config: { targetTableId },
});
const lookupColumn = (targetColumnId: string, op: "sum" | "show" = "sum"): ColumnDef => ({
  id: "lookup",
  title: "引用",
  type: "lookup",
  config: { relationColumnId: "rel", targetColumnId, op },
});
const nameColumn: ColumnDef = { id: "name", title: "名称", type: "text", isPrimary: true };
const readTable = async (tableId: number) =>
  DataTableQueryTable.read(db, { source: "tables", options: { tableId } });

it("公式列命名为 id 时仍保留每行原始身份和详情目标", async () => {
  // 审查复现：派生对象曾覆盖 row.id，排序抛错且详情身份变成 [object Object]。
  const table = DataTableTable.create(db, {
    columns: [nameColumn, formulaColumn("id", literal(7))],
    rows: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
  });
  const result = await executeQuery(
    parseQuery('TABLE id, field("name") AS "名称" FROM tables'),
    async request => DataTableQueryTable.read(db, request),
    { now: 0, today: "2026-12-04", timeZone: "Asia/Shanghai", params: { tableId: table.id } }
  );
  expect(result.rows.map(row => [row.id, row.values.id, row.detail])).toEqual(
    ["a", "b"].map(id => [
      id,
      id,
      {
        kind: "entity",
        ref: { kind: "table-row", tableId: table.id, rowId: id, createdAt: table.createTime },
      },
    ])
  );
});

it("公式与普通字段都按同一加载口径读取旧值和空复选框", async () => {
  const columns: ColumnDef[] = [
    nameColumn,
    { id: "d", title: "日期", type: "date" },
    { id: "n", title: "数字", type: "number" },
    { id: "p", title: "进度", type: "progress" },
    { id: "s", title: "评分", type: "star", config: { max: 3, step: 1 } },
    { id: "c", title: "完成", type: "checkbox" },
    formulaColumn("fd", columnRef("d"), "date"),
    formulaColumn("fn", columnRef("n")),
    formulaColumn("fp", columnRef("p")),
    formulaColumn("fs", columnRef("s")),
    formulaColumn("fc", columnRef("c"), "boolean"),
    formulaColumn("text", literal("有效"), "text"),
  ];
  const table = DataTableTable.create(db, {
    columns,
    rows: [{ id: "a", d: 1735689600000, n: "12", p: 50, s: 4.5 }],
  });
  const page = await readTable(table.id);
  expect(page.items[0]).toMatchObject({
    d: 1735689600000,
    n: 12,
    c: false,
    fd: 1735689600000,
    fn: 12,
    fp: 0.5,
    fs: 3,
    fc: false,
    text: "有效",
  });
  expect(
    validateQueryResult({
      columns: page.fields,
      rows: page.items.map(row => ({ id: row.id, values: row })),
    }).rows[0].values.fd
  ).toBe(1735689600000);
});

it("三跳公式引用链取得真实值并随目标更新重读，不使用空值替代未加载依赖", async () => {
  const d = DataTableTable.create(db, {
    columns: [nameColumn, { id: "n", title: "数值", type: "number" }],
    rows: [{ id: "d", name: "D", n: 7 }],
  });
  const c = DataTableTable.create(db, {
    columns: [
      nameColumn,
      relationColumn(d.id),
      lookupColumn("n"),
      formulaColumn("f", {
        kind: "binary",
        op: "*",
        left: { kind: "call", fn: "coalesce", args: [columnRef("lookup"), literal(0)] },
        right: literal(2),
      }),
    ],
    rows: [{ id: "c", name: "C", rel: ["d"] }],
  });
  const b = DataTableTable.create(db, {
    columns: [
      nameColumn,
      relationColumn(c.id),
      lookupColumn("f"),
      formulaColumn("f", { kind: "binary", op: "+", left: columnRef("lookup"), right: literal(1) }),
    ],
    rows: [{ id: "b", name: "B", rel: ["c"] }],
  });
  const a = DataTableTable.create(db, {
    columns: [nameColumn, relationColumn(b.id), lookupColumn("f")],
    rows: [{ id: "a", rel: ["b"] }],
  });
  expect((await readTable(a.id)).items[0].lookup).toBe(15);
  db.prepare("UPDATE data_tables SET rows=? WHERE id=?").run(
    JSON.stringify([{ id: "d", name: "D", n: 8 }]),
    d.id
  );
  expect((await readTable(a.id)).items[0].lookup).toBe(17);
});

it("关联主列与原样引用 content-link 共用主库实时标题和缺失回退", async () => {
  db.exec(
    "INSERT INTO articles(id,create_time,update_time,title,is_delete) VALUES(1,1,1,'实时标题',0)"
  );
  const links = [{ kind: "article", id: 1, title: "旧标题" }];
  const target = DataTableTable.create(db, {
    columns: [{ id: "links", title: "内容", type: "content-link", isPrimary: true }],
    rows: [{ id: "b", links }],
  });
  const table = DataTableTable.create(db, {
    columns: [
      nameColumn,
      relationColumn(target.id),
      lookupColumn("links", "show"),
      { id: "direct", title: "内容", type: "content-link" },
    ],
    rows: [{ id: "a", rel: ["b"], direct: links }],
  });
  expect((await readTable(table.id)).items[0]).toMatchObject({
    rel: ["实时标题"],
    lookup: ["实时标题"],
    direct: ["实时标题"],
  });
  db.prepare("UPDATE data_tables SET rows=? WHERE id=?").run(
    JSON.stringify([{ id: "b", links: [{ kind: "article", id: 1 }] }]),
    target.id
  );
  expect((await readTable(table.id)).items[0].lookup).toEqual(["实时标题"]);
  db.exec("UPDATE articles SET is_delete=1 WHERE id=1");
  expect((await readTable(table.id)).items[0]).toMatchObject({
    lookup: [],
    rel: [],
    direct: ["旧标题"],
  });
});

it("关联目标中的时间公式将时钟依赖带回调用方", async () => {
  const target = DataTableTable.create(db, {
    columns: [nameColumn, formulaColumn("clock", { kind: "call", fn: "now", args: [] }, "date")],
    rows: [{ id: "b" }],
  });
  const table = DataTableTable.create(db, {
    columns: [nameColumn, relationColumn(target.id), lookupColumn("clock", "show")],
    rows: [{ id: "a", rel: ["b"] }],
  });
  expect((await readTable(table.id)).usesCurrentTime).toBe(true);
  const staticTable = DataTableTable.create(db, { columns: [nameColumn], rows: [{ id: "c" }] });
  expect((await readTable(staticTable.id)).usesCurrentTime).toBe(false);
});

it("一次收集超过 200 行只解析一次目标快照，并跳过无关二跳表", async () => {
  const unrelated = DataTableTable.create(db, { columns: [nameColumn], rows: [{ id: "unused" }] });
  const target = DataTableTable.create(db, {
    columns: [nameColumn, relationColumn(unrelated.id), { id: "n", title: "数值", type: "number" }],
    rows: [{ id: "b", name: "B", n: 9 }],
  });
  const table = DataTableTable.create(db, {
    columns: [nameColumn, relationColumn(target.id), lookupColumn("n")],
    rows: Array.from({ length: 2000 }, (_, i) => ({ id: `a${i}`, rel: ["b"] })),
  });
  const targetRows = JSON.stringify(target.rows);
  const unrelatedRows = JSON.stringify(unrelated.rows);
  const parse = JSON.parse;
  let targetParses = 0;
  let unrelatedParses = 0;
  const spy = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
    if (text === targetRows) targetParses++;
    if (text === unrelatedRows) unrelatedParses++;
    return parse(text, reviver);
  });
  try {
    const page = await collectQueryData(
      async request => DataTableQueryTable.read(db, request),
      "tables",
      { tableId: table.id }
    );
    expect(page.items.map(row => row.lookup)).toEqual(Array(2000).fill(9));
    expect(targetParses).toBe(1);
    expect(unrelatedParses).toBe(0);
  } finally {
    spy.mockRestore();
  }
});

it("损坏依赖及超过依赖预算明确失败，不返回看似成功的空结果", async () => {
  const target = DataTableTable.create(db, { columns: [nameColumn], rows: [{ id: "b" }] });
  const table = DataTableTable.create(db, {
    columns: [nameColumn, relationColumn(target.id)],
    rows: [{ id: "a", rel: ["b"] }],
  });
  db.prepare("UPDATE data_tables SET rows=? WHERE id=?").run("[null]", target.id);
  await expect(readTable(table.id)).rejects.toThrow("行身份");
  db.prepare("UPDATE data_tables SET rows=? WHERE id=?").run(
    JSON.stringify(Array.from({ length: QUERY_LIMITS.readRows }, (_, i) => ({ id: `b${i}` }))),
    target.id
  );
  await expect(readTable(table.id)).rejects.toThrow("行数过多");
});

it("关联主列保留日期、单选与公式的显示语义，包括目标表的 id 字段", async () => {
  const options = [{ id: "option", name: "选项" }];
  const cases: Array<{
    columns: ColumnDef[];
    rows: Array<{ id: string; value?: unknown }>;
    expected?: string;
  }> = [
    {
      columns: [{ id: "value", title: "日期", type: "date", isPrimary: true }],
      rows: [{ id: "b", value: 1735689600000 }],
    },
    {
      columns: [
        { id: "value", title: "单选", type: "select", isPrimary: true, config: { options } },
      ],
      rows: [{ id: "b", value: "option" }],
      expected: "选项",
    },
    {
      columns: [{ ...formulaColumn("id", literal(42)), isPrimary: true }],
      rows: [{ id: "b" }],
      expected: "42",
    },
  ];
  for (const entry of cases) {
    const target = DataTableTable.create(db, { columns: entry.columns, rows: entry.rows });
    const table = DataTableTable.create(db, {
      columns: [nameColumn, relationColumn(target.id)],
      rows: [{ id: "a", rel: ["b"] }],
    });
    const titles = (await readTable(table.id)).items[0].rel;
    expect(titles).toHaveLength(1);
    if (entry.expected !== undefined) expect(titles).toEqual([entry.expected]);
  }
});

it("没有实际引用时不读取目标行，也不因未使用目标的预算而失败", async () => {
  const target = DataTableTable.create(db, {
    columns: [nameColumn],
    rows: Array.from({ length: QUERY_LIMITS.readRows + 1 }, (_, i) => ({ id: `b${i}`, name: "B" })),
  });
  const source = DataTableTable.create(db, {
    columns: [nameColumn, relationColumn(target.id)],
    rows: [{ id: "a", name: "A", rel: [] }],
  });
  expect((await readTable(source.id)).items).toEqual([{ id: "a", name: "A", rel: [] }]);
  db.prepare("UPDATE data_tables SET rows=? WHERE id=?").run("[]", source.id);
  expect((await readTable(source.id)).items).toEqual([]);
});

it("根公式内部的运算也消耗预算，超限时停止而非完成整表计算", async () => {
  const expr: FormulaExpr = {
    kind: "concat",
    parts: Array.from({ length: 1000 }, () => ({ kind: "call", fn: "now", args: [] })),
  };
  const table = DataTableTable.create(db, {
    columns: [formulaColumn("f", expr, "text")],
    rows: Array.from({ length: 600 }, (_, i) => ({ id: `r${i}` })),
  });
  await expect(readTable(table.id)).rejects.toThrow("计算量过大");
});

it("原样引用膨胀超过输出预算时明确失败，后续小查询仍能读取", async () => {
  const text = "x".repeat(350000);
  const target = DataTableTable.create(db, {
    columns: [nameColumn, { id: "text", title: "内容", type: "text" }],
    rows: [{ id: "b", name: "B", text }],
  });
  const table = DataTableTable.create(db, {
    columns: [nameColumn, relationColumn(target.id), lookupColumn("text", "show")],
    rows: Array.from({ length: 50 }, (_, i) => ({ id: `r${i}`, rel: ["b"] })),
  });
  await expect(readTable(table.id)).rejects.toThrow("体积过大");
  db.prepare("UPDATE data_tables SET rows=? WHERE id=?").run(
    JSON.stringify([{ id: "a", rel: ["b"] }]),
    table.id
  );
  expect((await readTable(table.id)).items[0].lookup).toEqual([text]);
});

it("单行公式的替换增长也在分配巨大字符串前受预算约束", async () => {
  const expr: FormulaExpr = {
    kind: "call",
    fn: "replace",
    args: [
      { kind: "literal", value: "a".repeat(1000) },
      { kind: "literal", value: "a" },
      { kind: "literal", value: "x".repeat(100000) },
    ],
  };
  const table = DataTableTable.create(db, {
    columns: [formulaColumn("f", expr, "text")],
    rows: [{ id: "a" }],
  });
  await expect(readTable(table.id)).rejects.toThrow("体积过大");
});

it("文本函数最终返回数值时，仍累计计量中间文本的处理预算", async () => {
  const expr: FormulaExpr = {
    kind: "call",
    fn: "length",
    args: [
      {
        kind: "call",
        fn: "upper",
        args: [literal("x".repeat(1000000))],
      },
    ],
  };
  const table = DataTableTable.create(db, {
    columns: [formulaColumn("f", expr)],
    rows: Array.from({ length: 100 }, (_, i) => ({ id: `r${i}` })),
  });
  await expect(readTable(table.id)).rejects.toThrow("体积过大");
});
