import { createDatabaseStore } from "../../../DatabaseStore";
import { afterEach, describe, expect, it, vi } from "vitest";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../../types";
import {
  builtInAggregateRegistry,
  createFormulaContext,
  evaluateExpr,
  evaluateFooter,
  exprToSource,
  exprUsesCurrentTime,
  getRowDeriver,
  hasTimeDependentFormula,
  inspectFormulaCursor,
  parseFormula,
  parseIsoDateToLocalMs,
  validateFormula,
  type Expr,
} from "..";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);

const columns: ColumnDef[] = [
  { id: "title", title: "书名", type: "text", isPrimary: true },
  { id: "start", title: "开始日期", type: "date" },
  { id: "due", title: "截止日期", type: "date" },
  { id: "read", title: "已读页数", type: "number" },
  { id: "total", title: "总页数", type: "number" },
  { id: "done", title: "完成", type: "checkbox" },
];

const ctx = createFormulaContext(columns, plugins);

const evalRow = (source: string, row: RowData) => {
  const parsed = parseFormula(source, columns, "row", ctx);
  if (!parsed.ok) throw new Error(`parse failed: ${parsed.error.message}`);
  const validated = validateFormula(parsed.expr, ctx);
  if (!validated.ok) throw new Error(`validate failed: ${validated.error.message}`);
  const result = evaluateExpr(parsed.expr, row, ctx);
  if (!result.ok) throw new Error(`evaluate failed: ${result.error.message}`);
  return { value: result.value, output: validated.value, expr: parsed.expr };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("公式内置函数（日期 / 数学 / 文本 / 兜底）", () => {
  it("日期函数：today / dateDiff / dateAdd 月末钳位 / formatDate / year-month-day", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 3, 14, 30, 0));

    const row: RowData = {
      id: "r1",
      start: new Date(2026, 0, 31, 9, 15, 0).getTime(), // 2026-01-31 09:15
      due: new Date(2026, 11, 5, 0, 0, 0).getTime(), // 2026-12-05
    };

    expect(evalRow('dateDiff(today(), [截止日期], "day")', row)).toMatchObject({
      value: 2,
      output: "number",
    });
    expect(evalRow('dateDiff([截止日期], today(), "day")', row).value).toBe(-2);
    expect(evalRow('dateDiff([开始日期], [截止日期], "month")', row).value).toBe(11);
    expect(evalRow('dateDiff([开始日期], [截止日期], "week")', row).value).toBe(44);
    expect(evalRow('dateDiff([开始日期], [截止日期], "year")', row).value).toBe(0);

    // 1 月 31 日加 1 个月钳位到 2 月 28 日（2026 非闰年），不溢出到 3 月 3 日
    expect(evalRow('formatDate(dateAdd([开始日期], 1, "month"), "YYYY-MM-DD")', row)).toMatchObject(
      { value: "2026-02-28", output: "text" }
    );
    // 闰年 2024-01-31 加 1 个月钳位到 2024-02-29
    const leapRow: RowData = { id: "r2", start: new Date(2024, 0, 31).getTime() };
    expect(
      evalRow('formatDate(dateAdd([开始日期], 1, "month"), "YYYY-MM-DD")', leapRow).value
    ).toBe("2024-02-29");

    expect(evalRow('formatDate([开始日期], "YYYY/MM/DD HH:mm")', row).value).toBe(
      "2026/01/31 09:15"
    );
    expect(evalRow("year([开始日期])", row).value).toBe(2026);
    expect(evalRow("month([开始日期])", row).value).toBe(1);
    expect(evalRow("day([开始日期])", row).value).toBe(31);

    // 空日期安全返回 null / 空串
    const emptyRow: RowData = { id: "r3", due: null };
    expect(evalRow('dateDiff(today(), [截止日期], "day")', emptyRow).value).toBeNull();
    expect(evalRow('formatDate([截止日期], "YYYY-MM-DD")', emptyRow).value).toBe("");
    expect(evalRow("year([截止日期])", emptyRow).value).toBeNull();
  });

  it("数学函数：round / floor / ceil / abs / min / max（min/max 忽略空值）", () => {
    const row: RowData = { id: "r1", read: 240, total: 342 };
    expect(evalRow("round([已读页数] / [总页数] * 100, 1)", row).value).toBe(70.2);
    expect(evalRow("round(3.6)", row).value).toBe(4);
    expect(evalRow("floor(3.9)", row).value).toBe(3);
    expect(evalRow("ceil(3.1)", row).value).toBe(4);
    expect(evalRow("abs([已读页数] - [总页数])", row).value).toBe(102);
    expect(evalRow("min([已读页数], [总页数], 100)", row).value).toBe(100);
    expect(evalRow("max([已读页数], null, 50)", row).value).toBe(240);
    expect(evalRow("min(null, null)", row).value).toBeNull();
  });

  it("文本与兜底函数：length / trim / replace / lower / upper / coalesce / toNumber / toText", () => {
    const row: RowData = { id: "r1", title: "  Hello.World.  ", read: 12, done: true };
    expect(evalRow("length(trim([书名]))", row).value).toBe(12);
    // replace 按纯字面量全局替换，不把正则元字符 `.` 当通配符
    expect(evalRow('replace(trim([书名]), ".", "-")', row).value).toBe("Hello-World-");
    expect(evalRow("lower(trim([书名]))", row).value).toBe("hello.world.");
    expect(evalRow("upper(trim([书名]))", row).value).toBe("HELLO.WORLD.");

    expect(evalRow('coalesce([书名], "无题")', { id: "r2", title: "" }).value).toBe("无题");
    expect(
      evalRow("coalesce([总页数], [已读页数], 0)", { id: "r2", total: null, read: 5 }).value
    ).toBe(5);
    expect(evalRow('toNumber(" 42.5 ")', row).value).toBe(42.5);
    expect(evalRow('toNumber("abc")', row).value).toBeNull();
    expect(evalRow("toText([已读页数])", row).value).toBe("12");
    expect(evalRow("toText([完成])", row).value).toBe("是");
  });

  it("参数类型与个数不匹配时给出明确错误", () => {
    const check = (source: string) => {
      const parsed = parseFormula(source, columns, "row", ctx);
      if (!parsed.ok) return parsed;
      return validateFormula(parsed.expr, ctx);
    };
    expect(check('dateDiff([开始日期], [截止日期], "decade")').ok).toBe(false);
    expect(check("round([书名], 2)").ok).toBe(false);
    expect(check('coalesce([已读页数], "0")').ok).toBe(false);
    expect(check("length([已读页数])").ok).toBe(false);
    expect(check("today(1)").ok).toBe(false);
  });
});

describe("公式语法解析与反编译（AST ↔ 源码往返）", () => {
  const cases: { name: string; expr: Expr; scope?: "row" | "footer" }[] = [
    {
      name: "运算优先级与括号保留",
      expr: {
        kind: "binary",
        op: "*",
        left: {
          kind: "binary",
          op: "+",
          left: { kind: "column", columnId: "read" },
          right: { kind: "literal", value: 10 },
        },
        right: { kind: "column", columnId: "total" },
      },
    },
    {
      name: "条件分支与逻辑组合",
      expr: {
        kind: "if",
        test: {
          kind: "logic",
          op: "and",
          operands: [
            {
              kind: "compare",
              op: ">=",
              left: { kind: "column", columnId: "read" },
              right: { kind: "literal", value: 100 },
            },
            {
              kind: "not",
              operand: { kind: "empty", operand: { kind: "column", columnId: "title" } },
            },
          ],
        },
        then: {
          kind: "concat",
          parts: [
            { kind: "column", columnId: "title" },
            { kind: "literal", value: " · 达标" },
          ],
        },
        else: { kind: "literal", value: "进行中" },
      },
    },
    {
      name: "日期函数嵌套",
      expr: {
        kind: "call",
        fn: "dateDiff",
        args: [
          { kind: "call", fn: "today", args: [] },
          { kind: "column", columnId: "due" },
          { kind: "literal", value: "day" },
        ],
      },
    },
    {
      name: "表尾聚合组合",
      scope: "footer",
      expr: {
        kind: "call",
        fn: "round",
        args: [
          {
            kind: "binary",
            op: "/",
            left: { kind: "aggregate", op: "sum", columnId: "read" },
            right: { kind: "aggregate", op: "sum", columnId: "total" },
          },
          { kind: "literal", value: 2 },
        ],
      },
    },
  ];

  for (const item of cases) {
    it(`round-trip: ${item.name}`, () => {
      const source = exprToSource(item.expr, columns);
      const reparsed = parseFormula(source, columns, item.scope ?? "row");
      expect(reparsed).toEqual({ ok: true, expr: item.expr });
    });
  }

  it("日期列与 ISO 日期字符串比较会转成本地午夜毫秒并正确反编译", () => {
    const parsed = parseFormula('[截止日期] < "2026-12-31"', columns, "row");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.expr).toEqual({
      kind: "compare",
      op: "<",
      left: { kind: "column", columnId: "due" },
      right: { kind: "literal", value: parseIsoDateToLocalMs("2026-12-31") },
    });
    expect(exprToSource(parsed.expr, columns)).toBe('[截止日期] < "2026-12-31"');
  });

  it("重名列通过 [列名#id] 消歧并能精确往返", () => {
    const dupCols: ColumnDef[] = [
      { id: "c1", title: "金额", type: "number" },
      { id: "c2", title: "金额", type: "number" },
    ];
    const expr: Expr = {
      kind: "binary",
      op: "-",
      left: { kind: "column", columnId: "c1" },
      right: { kind: "column", columnId: "c2" },
    };
    const src = exprToSource(expr, dupCols);
    expect(src).toBe("[金额#c1] - [金额#c2]");
    expect(parseFormula(src, dupCols, "row")).toEqual({ ok: true, expr });
  });

  it("表尾作用域支持聚合并拒绝未闭合方括号与未知函数", () => {
    const parsed = parseFormula("round(sum([已读页数]) / countAll([书名]), 1)", columns, "footer");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const footerRes = evaluateFooter(
      "read",
      { kind: "expr", expr: parsed.expr },
      [
        { id: "r1", title: "A", read: 10 },
        { id: "r2", title: "B", read: 25 },
      ],
      ctx,
      builtInAggregateRegistry
    );
    expect(footerRes).toEqual({
      ok: true,
      value: { kind: "expr", value: 17.5, valueType: "number" },
    });

    expect(parseFormula("[截止日期", columns, "row").ok).toBe(false);
    expect(parseFormula("unknownFn([书名])", columns, "row").ok).toBe(false);
    expect(parseFormula("[不存在的列] + 1", columns, "row").ok).toBe(false);
  });

  it("光标上下文：识别列补全、函数补全与嵌套调用参数序号", () => {
    const colCtx = inspectFormulaCursor("dateDiff(today(), [截止", 21);
    expect(colCtx.completion).toEqual({
      mode: "column",
      query: "截止",
      replaceStart: 18,
      replaceEnd: 21,
    });
    expect(colCtx.activeCall).toEqual({ name: "dateDiff", argIndex: 1 });

    // 字符串里的逗号不增加参数序号
    const strComma = inspectFormulaCursor('replace([书名], "a,b", "c")', 24);
    expect(strComma.activeCall).toEqual({ name: "replace", argIndex: 2 });

    const fnCtx = inspectFormulaCursor("dateD", 5);
    expect(fnCtx.completion).toEqual({
      mode: "any",
      query: "dateD",
      replaceStart: 0,
      replaceEnd: 5,
    });
  });
});

describe("时间相关公式的跨午夜失效行为", () => {
  it("含 today()/now() 的派生器不缓存旧日期，跨午夜后同一行对象算出新天数", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 3, 23, 59, 0));

    const parsed = parseFormula('dateDiff(today(), [截止日期], "day")', columns, "row");
    if (!parsed.ok) throw new Error(parsed.error.message);

    expect(exprUsesCurrentTime(parsed.expr)).toBe(true);
    const colsWithFormula: ColumnDef[] = [
      ...columns,
      {
        id: "daysLeft",
        title: "剩余天数",
        type: "formula",
        config: { expr: parsed.expr, output: "number" },
      },
    ];
    expect(hasTimeDependentFormula(colsWithFormula)).toBe(true);

    const downstream: ColumnDef = {
      id: "next",
      title: "下一天",
      type: "formula",
      config: {
        output: "number",
        expr: {
          kind: "binary",
          op: "+",
          left: { kind: "column", columnId: "daysLeft" },
          right: { kind: "literal", value: 1 },
        },
      },
    };

    const row: RowData = { id: "r1", due: new Date(2026, 11, 5).getTime() };
    const store = createDatabaseStore(
      [downstream, ...colsWithFormula],
      [row],
      undefined,
      undefined,
      undefined,
      plugins
    );
    expect(store.getState().projection.allRows[0]).toMatchObject({
      daysLeft: { value: 2 },
      next: { value: 3 },
    });

    // 跨过午夜到 12 月 4 日，使用同一个 row 引用求值也必须更新为 1
    vi.setSystemTime(new Date(2026, 11, 4, 0, 1, 0));
    store.getState().refreshProjection();
    expect(store.getState().projection.allRows[0]).toMatchObject({
      daysLeft: { value: 1 },
      next: { value: 2 },
    });
  });
});

describe("公式保存与重新编辑的边界", () => {
  it("保留同优先级右子树、指数、控制字符和时分秒", () => {
    const stamp = new Date(2026, 6, 1, 12, 30).getTime();
    for (const source of [
      "10000000000000000 + (-10000000000000000 + 1)",
      "2 * (3 / 4)",
      "true && (false && true)",
      "[截止日期] < " + stamp,
      "0.0000001",
      "1e+30",
      JSON.stringify('q"\r\b\f\t\n\\\u0001'),
    ]) {
      const parsed = parseFormula(source, columns);
      if (!parsed.ok) throw new Error(parsed.error.message);
      expect(parseFormula(exprToSource(parsed.expr, columns), columns)).toEqual(parsed);
    }
  });

  it("列名含分隔符时仍引用原列，补全替换整个列引用", () => {
    const columns = [
      { id: "id", title: "成本", type: "number" },
      { id: "b", title: "成本", type: "number" },
      { id: "c", title: "成本#id", type: "number" },
      { id: "d", title: "a\\]#id", type: "number" },
    ];
    for (const col of columns) {
      const expr = { kind: "column", columnId: col.id } as const;
      expect(parseFormula(exprToSource(expr, columns), columns)).toEqual({ ok: true, expr });
    }
    expect(inspectFormulaCursor("[成本] + 1", 2).completion).toMatchObject({
      replaceStart: 0,
      replaceEnd: 4,
    });
  });

  it("嵌套表达式的日期值支持日期文本比较", () => {
    const row = { id: "r", due: null };
    for (const expr of [
      'coalesce([截止日期], dateAdd("2024-01-01", 1, "day"))',
      'if(true, dateAdd("2024-01-01", 1, "day"))',
    ]) {
      expect(evalRow(expr + ' == "2024-01-02"', row).value).toBe(true);
    }
  });

  it("取整在中点两侧保持方向，后备表达式仅在需要时计算", () => {
    const row = { id: "r" };
    for (const [source, expected] of [
      ["round(-0.5000000000000001)", -1],
      ["round(0.49999999999999994)", 0],
      ["round(-1.005, 2)", -1.01],
      ["round(1e308, 2)", 1e308],
      ["coalesce(42, 1 / 0)", 42],
      ['dateAdd(today(), 1e12, "hour")', null],
      ["dateDiff(today(), today(), null)", null],
      ["dateAdd(today(), 2, null)", null],
    ] as const)
      expect(evalRow(source, row).value).toBe(expected);
  });

  it("畸形调用只影响本列，时间函数仅在表尾使用也会启用日历更新", () => {
    const broken: ColumnDef = {
      id: "broken",
      title: "X",
      type: "formula",
      config: { expr: { kind: "call", fn: "round" }, output: "number" },
    };
    const cols = [...columns, broken];
    expect(hasTimeDependentFormula(cols)).toBe(false);
    expect(
      hasTimeDependentFormula(cols, {
        due: { kind: "expr", expr: { kind: "call", fn: "today", args: [] } },
      })
    ).toBe(true);
    expect(getRowDeriver(cols, plugins)?.({ id: "r", read: 42 })).toMatchObject({
      read: 42,
      broken: { value: null, diagnostic: { code: "bad-ref" } },
    });
  });
});
