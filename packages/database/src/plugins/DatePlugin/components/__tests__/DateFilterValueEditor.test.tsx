import { Activity, act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DateFilterValueEditor from "../DateFilterValueEditor";
import type { CellValue } from "../../../../types";

let root: Root;
let host: HTMLDivElement;
const column = { id: "d", type: "date", title: "日期" };
const rolling = { kind: "relative", direction: "past", amount: 14, unit: "day" };
const onChange = vi.fn();
function RollingEditor() {
  const [value, setValue] = useState<CellValue>(rolling);
  return (
    <DateFilterValueEditor
      column={column}
      operator="是"
      value={value}
      theme="light"
      onChange={next => {
        onChange(next);
        setValue(next);
      }}
    />
  );
}
beforeEach(() => {
  onChange.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const input = () => {
  const element = host.querySelector<HTMLInputElement>('input[type="number"]');
  if (!element) throw new Error("自定义数量框不存在");
  return element;
};
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
const enter = () =>
  act(async () => {
    input().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    );
  });

it("清空数量后可以重输，按回车提交而不传播到表格导航", async () => {
  await act(async () => root.render(<RollingEditor />));
  await type("");
  expect(input().value).toBe("");
  expect(onChange).not.toHaveBeenCalled();
  await type("25");
  const keydown = vi.fn();
  document.addEventListener("keydown", keydown);
  await enter();
  document.removeEventListener("keydown", keydown);
  expect(onChange).toHaveBeenLastCalledWith({ ...rolling, amount: 25 });
  expect(input().value).toBe("25");
  expect(keydown).not.toHaveBeenCalled();
});

it.each([
  ["2.9", 2],
  ["-4", 1],
  ["12345", 999],
  ["", 14],
])("提交数量 %s 时归一化为有效整数 %s", async (draft, expected) => {
  await act(async () => root.render(<RollingEditor />));
  await type(draft);
  await enter();
  expect(onChange).toHaveBeenLastCalledWith({ ...rolling, amount: expected });
  expect(input().value).toBe(String(expected));
});

it("离开数量框时提交草稿", async () => {
  await act(async () => root.render(<RollingEditor />));
  await type("28");
  await act(async () => input().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(onChange).toHaveBeenLastCalledWith({ ...rolling, amount: 28 });
});

it("跨午夜和保活恢复后预览显示当前日期", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 11, 2, 23, 50));
  const editor = (
    <DateFilterValueEditor
      column={column}
      operator="是"
      value={{ kind: "relative", preset: "today" }}
      theme="light"
      onChange={onChange}
    />
  );
  await act(async () => root.render(<Activity mode="visible">{editor}</Activity>));
  await act(async () => vi.advanceTimersByTime(601000));
  // 断言日期数据，避免把“今天”等可翻译文案锁成契约。
  expect(host.textContent).toContain("12/03");
  await act(async () => root.render(<Activity mode="hidden">{editor}</Activity>));
  vi.setSystemTime(new Date(2026, 11, 5, 12));
  await act(async () => root.render(<Activity mode="visible">{editor}</Activity>));
  expect(host.textContent).toContain("12/05");
  expect(onChange).not.toHaveBeenCalled();
});
