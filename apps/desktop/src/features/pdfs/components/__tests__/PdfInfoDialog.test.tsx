import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PdfLibraryItem, PdfMetaPatch } from "@/types";
import { toEntry, type PdfEntry } from "../../model";
import { pdfText } from "../../i18n";
import { PdfInfoDialog } from "../PdfInfoDialog";

const boundary = vi.hoisted(() => ({
  patchMeta: vi.fn<(id: number, patch: PdfMetaPatch) => Promise<void>>(),
}));
vi.mock("../../queries", () => ({
  usePdfActions: () => ({ patchMeta: boundary.patchMeta }),
  resolvePdfPath: vi.fn(),
}));

let root: Root;
let host: HTMLDivElement;
const entry = (id = 1) =>
  toEntry({
    id,
    createTime: 1,
    updateTime: 1,
    fileName: `${id}.pdf`,
    filePath: `/tmp/${id}.pdf`,
    remoteUrl: "",
    isLocal: true,
    category: "",
    tags: [],
    title: `已保存的标题 ${id}`,
    annotationCount: 0,
    thumbnailPath: null,
    thumbnailVersion: null,
    fileMissing: false,
  });
const render = (value: PdfEntry | null) =>
  root.render(<PdfInfoDialog entry={value} tree={[]} onClose={() => undefined} />);
const titleInput = () => {
  const input = document.querySelector<HTMLInputElement>("input[data-autofocus]");
  if (!input) throw new Error("标题输入框未打开");
  return input;
};
const editInput = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!setValue) throw new Error("测试环境缺少输入值 setter");
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const editTitle = (value: string) => editInput(titleInput(), value);
const save = async () => {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    item => item.textContent === pdfText("action.save")
  );
  if (!button) throw new Error("保存动作未挂载");
  await act(async () => button.click());
};

beforeEach(() => {
  boundary.patchMeta.mockReset();
  boundary.patchMeta.mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("阅读状态和索引刷新时保留正在编辑的标题", async () => {
  const original = entry();
  await act(async () => render(original));
  await editTitle("尚未保存的课程标题");
  await act(async () =>
    render({
      ...original,
      status: "done",
      index: "ready",
      raw: { ...original.raw, readingStatus: "done" },
    })
  );
  expect(titleInput().value).toBe("尚未保存的课程标题");
});

it("切换 PDF 或关闭后重新打开时从对应记录建立新草稿", async () => {
  await act(async () => render(entry()));
  await editTitle("上一份草稿");
  await act(async () => render(entry(2)));
  expect(titleInput().value).toBe("已保存的标题 2");
  await editTitle("不保存的修改");
  await act(async () => render(null));
  await act(async () => render(entry(2)));
  expect(titleInput().value).toBe("已保存的标题 2");
});

it("保存标题草稿时保留其他窗口和阅读器更新的元信息", async () => {
  const original = { ...entry().raw, readingStatus: "reading" as const, tags: ["课程"] };
  let persisted: PdfLibraryItem = original;
  boundary.patchMeta.mockImplementation(async (_id, patch) => {
    persisted = { ...persisted, ...patch };
  });
  await act(async () => render(toEntry(original)));
  await editTitle("尚未保存的课程标题");
  persisted = {
    ...original,
    readingStatus: "done",
    tags: ["课程", "新标签"],
    author: "新作者",
    pubYear: 2025,
  };
  await act(async () => render(toEntry(persisted)));
  // 广播尚未到达表单时的新修改也不应被未编辑字段覆盖。
  persisted = { ...persisted, summary: "刚补充的备注" };
  await save();
  expect(persisted).toMatchObject({
    title: "尚未保存的课程标题",
    readingStatus: "done",
    tags: ["课程", "新标签"],
    author: "新作者",
    pubYear: 2025,
    summary: "刚补充的备注",
  });
});

it("主动清空标题和年份时保存清空值，未编辑的字段继续跟随刷新", async () => {
  const original = { ...entry().raw, pubYear: 2024 };
  let persisted: PdfLibraryItem = original;
  boundary.patchMeta.mockImplementation(async (_id, patch) => {
    persisted = { ...persisted, ...patch };
  });
  await act(async () => render(toEntry(original)));
  await editTitle("");
  const year = document.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
  if (!year) throw new Error("年份输入框未挂载");
  await editInput(year, "");
  persisted = { ...persisted, author: "并发更新的作者" };
  await act(async () => render(toEntry(persisted)));
  expect(
    document.querySelector<HTMLInputElement>(
      `input[placeholder="${pdfText("info.authorPlaceholder")}"]`
    )?.value
  ).toBe("并发更新的作者");
  await save();
  expect(persisted).toMatchObject({ title: "", pubYear: null, author: "并发更新的作者" });
});
