import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import { DatabaseHostContext } from "../../../DatabaseHostContext";
import type { CellPlugin, ColumnDef, RowData } from "../../../types";
import { parseIsoDateToLocalMs } from "../../../core/formula";
import FormulaBuilder from "..";
import { buildSystemPrompt, generateFormula, parseAssistOutput } from "../assist";

const columns: ColumnDef[] = [
  { id: "title", title: "任务", type: "text", isPrimary: true },
  {
    id: "status",
    title: "状态",
    type: "select",
    config: { options: [{ id: "s1", name: "已完成", color: "gray" }] },
  },
  { id: "cost", title: "成本", type: "number" },
  { id: "qty", title: "数量", type: "number" },
  { id: "due", title: "截止", type: "date" },
];
const rows: RowData[] = [{ id: "r1", title: "设计", cost: 220, qty: 3 }];
const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);

const legacyPriority = {
  kind: "if",
  test: {
    kind: "compare",
    op: ">",
    left: {
      kind: "binary",
      op: "*",
      left: { kind: "column", columnId: "成本" },
      right: { kind: "column", columnId: "qty" },
    },
    right: { kind: "literal", value: 500 },
  },
  then: { kind: "literal", value: "高" },
  else: { kind: "literal", value: "低" },
};

const input = (ask: (messages: unknown[]) => Promise<string>) => ({
  prompt: "成本乘数量超过 500 就显示高",
  scope: "row" as const,
  columns,
  usable: columns,
  rows,
  plugins,
  ask,
});

describe("AI 生成公式", () => {
  it("提示词列出列、选项与内置函数，不含行数据", () => {
    const prompt = buildSystemPrompt("row", columns, columns, plugins);
    expect(prompt).toContain("引用=[状态] id=status 类型=单选 选项=已完成");
    expect(prompt).toContain("引用=[截止] id=due 类型=日期");
    expect(prompt).toContain("dateDiff");
    expect(prompt).not.toContain("设计");
  });

  it("解析支持新格式 formula JSON、旧格式 expr JSON 与代码块包裹", () => {
    expect(
      parseAssistOutput('好的：\n```json\n{"formula":"dateDiff(today(), [截止], \\"day\\")"}\n```')
    ).toEqual({
      kind: "source",
      source: 'dateDiff(today(), [截止], "day")',
    });
    expect(parseAssistOutput('```json\n{"expr":{"kind":"literal","value":1}}\n```')).toEqual({
      kind: "expr",
      expr: { kind: "literal", value: 1 },
    });
    expect(parseAssistOutput("")).toBeNull();
  });

  it("接受新表达式输出，也兼容旧版 AST 的列名与日期文本", async () => {
    const modern = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ formula: 'dateDiff(today(), [截止], "day")' }));
    const r1 = await generateFormula(input(modern));
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.expr).toMatchObject({ kind: "call", fn: "dateDiff" });
    }

    const legacy = vi.fn().mockResolvedValueOnce(JSON.stringify({ expr: legacyPriority }));
    const r2 = await generateFormula(input(legacy));
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.source).toContain("[成本] * [数量] > 500");
    }

    const dated = vi.fn().mockResolvedValueOnce(
      JSON.stringify({
        expr: {
          kind: "if",
          test: {
            kind: "compare",
            op: "<",
            left: { kind: "column", columnId: "due" },
            right: { kind: "literal", value: "2026-10-10" },
          },
          then: { kind: "literal", value: "逾期" },
          else: { kind: "literal", value: null },
        },
      })
    );
    const r3 = await generateFormula(input(dated));
    expect(r3.ok && r3.expr).toMatchObject({
      test: { right: { value: parseIsoDateToLocalMs("2026-10-10") } },
    });
  });

  it("校验不通过时把原因反馈给模型重试，两次失败则报错", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ formula: "[任务] * 2" }))
      .mockResolvedValueOnce(JSON.stringify({ formula: 'if([成本] * [数量] > 500, "高", "低")' }));
    const retried = await generateFormula(input(ask));
    expect(retried.ok).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1][0].at(-1).content).toContain("type");

    const never = vi.fn().mockResolvedValue("不知道");
    const failed = await generateFormula(input(never));
    expect(failed.ok).toBe(false);
    expect(never).toHaveBeenCalledTimes(2);

    const broken = vi.fn().mockRejectedValue(new Error("网络错误"));
    expect(await generateFormula(input(broken))).toEqual({
      ok: false,
      message: "网络错误",
    });
  });

  it("表尾求值失败后重试不会带出行值，畸形旧 AST 也能重试", async () => {
    for (const reply of [
      { formula: "dateDiff(today(), today(), toText(sum([成本])))" },
      { expr: { kind: "call", fn: "round" } },
    ]) {
      const ask = vi
        .fn()
        .mockResolvedValueOnce(JSON.stringify(reply))
        .mockResolvedValueOnce('{"formula":"2"}');
      const result = await generateFormula({
        ...input(ask),
        scope: "footer",
        rows: [{ id: "private-row", cost: 73928461 }],
      });
      expect(result).toMatchObject({ ok: true, source: "2", expr: { kind: "literal", value: 2 } });
      expect(ask).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(ask.mock.calls)).not.toMatch(/73928461|private-row/);
    }
  });

  it("宿主提供能力时显示 AI 输入框，生成结果回填公式编辑器", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let latestSource = "";
    const Host = () => {
      const [source, setSource] = useState("");
      latestSource = source;
      return (
        <FormulaBuilder
          scope="row"
          source={source}
          onChange={next => setSource(next.source)}
          columns={columns}
          rows={rows}
          pluginManager={plugins}
        />
      );
    };
    act(() => root.render(<Host />));
    expect(host.querySelector('[aria-label="用一句话描述公式"]')).toBeNull();

    const formulaAssist = vi
      .fn()
      .mockResolvedValue(JSON.stringify({ formula: 'if([成本] * [数量] > 500, "高", "低")' }));
    act(() =>
      root.render(
        <DatabaseHostContext.Provider value={{ useFormulaAssist: () => formulaAssist }}>
          <Host />
        </DatabaseHostContext.Provider>
      )
    );
    const field = host.querySelector<HTMLInputElement>('[aria-label="用一句话描述公式"]');
    if (!field) throw new Error("缺少 AI 输入框");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        field,
        "成本乘数量超过 500 显示高"
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(latestSource).toBe('if([成本] * [数量] > 500, "高", "低")');
    expect(host.textContent).toContain("高");
    let finish!: (source: string) => void;
    formulaAssist.mockImplementationOnce(
      () =>
        new Promise<string>(resolve => {
          finish = resolve;
        })
    );
    act(() => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const textarea = host.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        textarea,
        "42"
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => finish('{"formula":"0"}'));
    expect(latestSource).toBe("42");
    act(() => root.unmount());
    host.remove();
  });
});
