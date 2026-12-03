import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../../types";
import FormulaBuilder, { type FormulaDraftValue } from "..";

const columns: ColumnDef[] = [
  { id: "title", title: "任务", type: "text", isPrimary: true },
  { id: "cost", title: "成本", type: "number" },
  { id: "qty", title: "数量", type: "number" },
  { id: "due", title: "截止日期", type: "date" },
];

const rows: RowData[] = [
  { id: "r1", title: "设计", cost: 220, qty: 3, due: new Date(2026, 11, 5).getTime() },
  { id: "r2", title: "实现", cost: 80, qty: 5, due: new Date(2026, 11, 1).getTime() },
];

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);

let latest: FormulaDraftValue | null = null;
const Host = ({
  initial = "",
  scope = "row",
  onSubmit,
}: {
  initial?: string;
  scope?: "row" | "footer";
  onSubmit?: () => void;
}) => {
  const [source, setSource] = useState(initial);
  return (
    <FormulaBuilder
      scope={scope}
      source={source}
      onChange={next => {
        latest = next;
        setSource(next.source);
      }}
      columns={columns}
      rows={rows}
      pluginManager={plugins}
      selfColumnId="f"
      resultLabel="小计"
      onSubmit={onSubmit}
    />
  );
};

describe("FormulaBuilder", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    latest = null;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  const render = (initial = "", scope: "row" | "footer" = "row", onSubmit?: () => void) =>
    act(() => root.render(<Host initial={initial} scope={scope} onSubmit={onSubmit} />));

  const textarea = () => {
    const el = host.querySelector<HTMLTextAreaElement>("textarea");
    if (!el) throw new Error("缺少公式输入框");
    return el;
  };

  const setTextareaValue = (value: string, cursor = value.length) =>
    act(() => {
      const el = textarea();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, value);
      el.setSelectionRange(cursor, cursor);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("输入公式后实时解析、透传 AST 与输出类型，并在预览中算出每行结果", () => {
    render("");
    setTextareaValue("[成本] * [数量]");
    expect(latest?.output).toBe("number");
    expect(latest?.expr).toEqual({
      kind: "binary",
      op: "*",
      left: { kind: "column", columnId: "cost" },
      right: { kind: "column", columnId: "qty" },
    });
    expect(host.textContent).toContain("660");
    expect(host.textContent).toContain("400");
  });

  it("点击左侧字段与函数可直接插入到公式框并支持 ⌘Enter 提交", async () => {
    const onSubmit = vi.fn();
    render("", "row", onSubmit);

    const findButton = (text: string) =>
      [...host.querySelectorAll<HTMLButtonElement>("button")].find(btn =>
        btn.textContent?.includes(text)
      );

    await act(async () => findButton("round()")?.click());
    expect(textarea().value).toBe("round(, 2)");

    await act(async () => findButton("成本")?.click());
    expect(textarea().value).toBe("round([成本], 2)");
    expect(latest?.output).toBe("number");

    await act(async () => {
      textarea().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })
      );
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("输入 [ 弹出字段自动补全，回车选中完成插入", async () => {
    render("");
    act(() => textarea().focus());
    setTextareaValue("[成", 2);

    const options = [...host.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    expect(options.length).toBeGreaterThan(0);
    expect(options[0].textContent).toContain("成本");

    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(textarea().value).toBe("[成本]");
  });

  it("修改现有汇总的列参数时补全替换整个引用，失焦时关闭候选", () => {
    render("", "footer");
    act(() => textarea().focus());
    setTextareaValue("avg([成本])", 6);
    const choose = () => host.querySelector<HTMLElement>('[role="option"]');
    expect(choose()?.textContent).toContain("成本");
    act(() =>
      textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
    );
    expect(textarea().value).toBe("avg([成本])");
    expect(textarea().selectionStart).toBe(8);
    setTextareaValue("avg([数", 6);
    act(() => host.querySelector<HTMLInputElement>('input[type="text"]')!.focus());
    expect(choose()).toBeNull();
  });

  it("类型不匹配或语法错误时暴露错误状态而不产出非法 AST", () => {
    render('if([成本] > 100, "高", [数量])');
    expect(latest).toBeNull(); // 初始受控值不主动触发 onChange
    expect(host.textContent).toContain("类型");

    setTextareaValue("unknownFn([成本])");
    expect(latest?.expr).toBeNull();
    expect(latest?.parseError).toBeTruthy();
  });

  it("表尾作用域支持汇总函数组合并实时预览聚合结果", () => {
    render("round(sum([成本]) / countAll([任务]), 1)", "footer");
    expect(host.textContent).toContain("150");
  });
});
