import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ active: "source.db", generate: vi.fn() }));
vi.mock("@/stores/useSettingStore", () => ({
  default: (select: (state: { setting: { database: { active: string } } }) => unknown) =>
    select({ setting: { database: { active: boundary.active } } }),
}));
vi.mock("../txtSplitPreview", async () => {
  const { splitTxtText } = await import("@tau/epub-engine/txt");
  return {
    splitTxtInWorker: async (
      text: string,
      options: import("@tau/epub-engine/txt").TxtParseOptions,
      encoding: string
    ) => splitTxtText(text, options, encoding),
  };
});
vi.mock("../txtSplitAi", () => ({ generateTxtSplitRuleWithAi: boundary.generate }));
vi.mock("@/features/pdfs/queries", () => ({
  useDatabaseReady: () => ({ database: boundary.active }),
  existingPdfHashes: async () => new Set<string>(),
  hashPdfFile: async (file: File) => file.name,
}));
vi.mock("../queries", () => ({ existingEbookHashes: async () => new Set<string>() }));
vi.mock("@tau/ui", async () => {
  const { createElement } = await import("react");
  return {
    cn: () => "",
    toast: { error: vi.fn(), success: vi.fn() },
    Dialog: ({
      open,
      header,
      footer,
      children,
    }: {
      open: boolean;
      header?: ReactNode;
      footer?: ReactNode;
      children?: ReactNode;
    }) => (open ? createElement("div", null, header, children, footer) : null),
    DialogBody: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
    Button: ({
      children,
      onClick,
      disabled,
      loading,
    }: ComponentProps<"button"> & { loading?: boolean }) =>
      createElement("button", { onClick, disabled: disabled || loading }, children),
    Input: ({
      size: _size,
      ...props
    }: Omit<ComponentProps<"input">, "size"> & { size?: string }) => {
      void _size;
      return createElement("input", props);
    },
    Checkbox: ({ label, checked, onChange }: ComponentProps<"input"> & { label?: ReactNode }) =>
      createElement(
        "label",
        null,
        createElement("input", { type: "checkbox", checked, onChange }),
        label
      ),
    Select: ({
      value,
      onValueChange,
      options,
    }: {
      value: string;
      onValueChange: (value: string) => void;
      options: Array<{ value: string; label: string }>;
    }) =>
      createElement(
        "select",
        {
          value,
          onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
            onValueChange(event.target.value),
        },
        options.map(option =>
          createElement("option", { key: option.value, value: option.value }, option.label)
        )
      ),
    RadioGroup: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
    Radio: () => null,
  };
});

import { DEFAULT_TXT_PARSE_OPTIONS, compileSafeChapterRegex } from "@tau/epub-engine";
import { rememberDatabaseConnection } from "@/services/command-context";
import { TxtSplitDialog, type TxtSplitSourceFile } from "../components/TxtSplitDialog";
import { useTxtSplitPrefs } from "../txtSplitPrefs";
import { FolderImportDialog } from "@/features/pdfs/components/FolderImportDialog";
import type { GenerateTxtSplitRuleResult } from "../txtSplitAi";

let root: Root;
let host: HTMLDivElement;
let finishAi: (result: GenerateTxtSplitRuleResult) => void;
let signal: AbortSignal;
const sources: TxtSplitSourceFile[] = [
  { id: "book", fileName: "book.txt", bytes: new TextEncoder().encode("第1章 开端\n正文") },
];
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  boundary.active = "source.db";
  rememberDatabaseConnection({ databaseName: boundary.active, connectionId: "source-connection" });
  useTxtSplitPrefs.setState({ customPresets: [], skipSingleTxtDialog: false });
  boundary.generate.mockReset().mockImplementation((params: { signal: AbortSignal }) => {
    signal = params.signal;
    return new Promise<GenerateTxtSplitRuleResult>(resolve => {
      finishAi = resolve;
    });
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const click = async (label: string) => {
  const button = [...host.querySelectorAll("button")].find(
    element => element.textContent === label
  );
  if (!button) throw new Error(`Missing action ${label}`);
  await act(async () => {
    button.click();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
};
const completeAi = () =>
  act(async () =>
    finishAi({
      ok: true,
      options: { ...DEFAULT_TXT_PARSE_OPTIONS, chapterPattern: "^AI", ruleLabel: "AI · test" },
    })
  );
const confirm = async () => {
  const button = [...host.querySelectorAll("button")].find(element =>
    element.textContent?.startsWith("确认导入")
  );
  if (!button) throw new Error("Missing confirm action");
  await act(async () => {
    button.click();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
};
const render = async (onConfirm = vi.fn(), input = sources, open = true) => {
  await act(async () =>
    root.render(
      <TxtSplitDialog
        open={open}
        mode="import"
        sources={input}
        onClose={() => undefined}
        onConfirm={onConfirm}
      />
    )
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
  return onConfirm;
};

it("手动选择规则后拒绝晚到的 AI 结果", async () => {
  const saved = await render();
  await click("AI 自动识别");
  await click("英文章节");
  expect(signal.aborted).toBe(true);
  await completeAi();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
  await confirm();
  const options = saved.mock.calls[0][0].optionsById.book;
  expect(compileSafeChapterRegex(options.chapterPattern).regex?.test("Prologue")).toBe(true);
});

it("预设保存和等价 sources 刷新保留草稿及当前 AI 请求", async () => {
  const saved = await render();
  await click("AI 自动识别");
  await render(saved, [...sources]);
  expect(signal.aborted).toBe(false);
  await completeAi();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
  await click("存为预设");
  await render(saved, [...sources]);
  await confirm();
  expect(
    compileSafeChapterRegex(saved.mock.calls[0][0].optionsById.book.chapterPattern).regex?.test(
      "AI 章节"
    )
  ).toBe(true);
});

it("关闭或连接换代会取消当前 AI，会话重开不接受旧回包", async () => {
  const saved = await render();
  await click("AI 自动识别");
  await render(saved, sources, false);
  expect(signal.aborted).toBe(true);
  await render(saved);
  await completeAi();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
  await confirm();
  expect(
    compileSafeChapterRegex(saved.mock.calls[0][0].optionsById.book.chapterPattern).regex?.test(
      "第1章 开端"
    )
  ).toBe(true);
  await click("AI 自动识别");
  await act(async () =>
    rememberDatabaseConnection({ databaseName: boundary.active, connectionId: "replacement" })
  );
  expect(signal.aborted).toBe(true);
  await completeAi();
});

it("批量分章卸载后取消当前请求，不再启动下一本", async () => {
  const files = ["one.txt", "two.txt"].map(name => {
    const file = new File(["第1章 开端\n正文"], name, { type: "text/plain" });
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => new TextEncoder().encode("第1章 开端\n正文").buffer,
    });
    return { file, dirs: [] };
  });
  await act(async () =>
    root.render(
      <FolderImportDialog
        files={files}
        inherit={null}
        onClose={() => undefined}
        onImport={() => undefined}
      />
    )
  );
  await click("全部 AI 识别");
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
  await completeAi();
  expect(boundary.generate).toHaveBeenCalledTimes(1);
});
