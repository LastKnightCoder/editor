import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TodoGroup } from "@/types";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import { QuickAddBar } from "../components/QuickAddBar";

it.each([
  {
    text: "明天 17:00 原始任务 #工作",
    expected: {
      title: "原始任务",
      type: "deadline",
      dueAt: new Date(2026, 10, 27, 17).getTime(),
      groupId: 7,
      schedule: null,
    },
  },
  {
    text: "每周四、一 原始任务 #工作",
    expected: {
      title: "原始任务",
      type: "recurring",
      dueAt: null,
      groupId: 7,
      schedule: null,
      recurrence: { type: "weekly", weekdays: [4, 1] },
    },
  },
])("$text 切换预览语言保留输入和目标项目，回车提交原始解析结果", async ({ text, expected }) => {
  const initialLocale = desktopLocaleSource.getSnapshot();
  const now = new Date(2026, 10, 26, 12).getTime();
  const groups: TodoGroup[] = [
    {
      id: 7,
      title: "工作",
      color: "blue",
      sortIndex: 0,
      isArchived: false,
      isSystem: false,
      systemType: null,
      createTime: now,
      updateTime: now,
    },
  ];
  const onSubmit = vi.fn(async () => undefined);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(<QuickAddBar groups={groups} fallbackGroupId={7} now={now} onSubmit={onSubmit} />)
    );
    const input = host.querySelector("input");
    if (!input) throw new Error("快速添加输入未挂载");
    await act(async () => {
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (!setter) throw new Error("input setter missing");
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    input.setSelectionRange(2, 5);
    for (const locale of ["zh-TW", "en-US"]) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(host.querySelector("input")).toBe(input);
      expect(input.value).toBe(text);
      expect(document.activeElement).toBe(input);
      expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5]);
      expect(host.textContent).toContain("原始任务");
      expect(host.textContent).toContain("工作");
      expect(onSubmit).not.toHaveBeenCalled();
    }
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    );
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(expected), 7);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    desktopLocaleSource.setLocale(initialLocale);
  }
});

it("补全含空格的项目和标签时保留完整选择，并支持单次保持打开", async () => {
  const now = new Date(2026, 10, 26).getTime();
  const groups: TodoGroup[] = ["Project Alpha", "Project Beta"].map((title, index) => ({
    id: index + 1,
    title,
    color: "blue",
    sortIndex: index,
    isArchived: false,
    isSystem: false,
    systemType: null,
    createTime: now,
    updateTime: now,
  }));
  const submit = vi.fn(async () => undefined);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("输入框 setter 不可用");
  try {
    await act(async () =>
      root.render(
        <QuickAddBar
          groups={groups}
          fallbackGroupId={1}
          now={now}
          tagSuggestions={[{ tag: "design review", count: 1, lastUsedAt: now }]}
          onSubmit={submit}
        />
      )
    );
    const input = host.querySelector("input");
    if (!input) throw new Error("快速添加输入未挂载");
    const type = (value: string) => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => input.focus());
    await act(async () => type("#"));
    const beta = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      node => node.textContent === "Project Beta"
    );
    if (!beta) throw new Error("项目补全未就绪");
    await act(async () => beta.click());
    await act(async () => type("Task @"));
    const tag = document.querySelector<HTMLElement>('[role="option"]');
    if (!tag) throw new Error("标签补全未就绪");
    await act(async () => tag.click());
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })
      )
    );
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Task", groupId: 2, tags: ["design review"] }),
      2,
      { keepOpen: true }
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("手动选择的截止日期覆盖文本日期并保留明确时刻", async () => {
  const now = new Date(2026, 10, 26, 12).getTime();
  const groups: TodoGroup[] = [
    {
      id: 1,
      title: "工作",
      sortIndex: 0,
      isArchived: false,
      isSystem: false,
      systemType: null,
      createTime: now,
      updateTime: now,
    },
  ];
  const submit = vi.fn(async () => undefined);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(<QuickAddBar groups={groups} fallbackGroupId={1} now={now} onSubmit={submit} />)
    );
    const input = host.querySelector("input");
    if (!input) throw new Error("快速添加输入未挂载");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (!setter) throw new Error("输入框 setter 不可用");
      setter.call(input, "tomorrow 3pm Submit");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const { todosTranslator } = await import("../i18n");
    const picker = host.querySelector<HTMLButtonElement>(
      `button[aria-label="${todosTranslator.t("quickAdd.dateHint")}"]`
    );
    if (!picker) throw new Error("日期选择器未就绪");
    await act(async () => picker.click());
    const today = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      node => node.textContent === todosTranslator.t("action.today")
    );
    if (!today) throw new Error("日期预设未就绪");
    await act(async () => today.click());
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    );
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Submit", dueAt: new Date(2026, 10, 26, 15).getTime() }),
      1
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
