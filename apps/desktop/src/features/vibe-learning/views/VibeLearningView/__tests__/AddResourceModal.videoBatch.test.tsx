import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { desktopLocaleSource } from "@/app/i18n/runtime";

const mocks = vi.hoisted(() => ({
  callVideo: vi.fn(),
  createResource: vi.fn(),
  addIndexTask: vi.fn(),
  reorderResources: vi.fn(),
  providers: { ready: true, providers: [{ id: "bilibili", name: "Bilibili" }] },
}));

vi.mock("@/commands/plugin-video", () => ({
  callPluginVideo: mocks.callVideo,
  getVideoProviders: () => mocks.providers,
}));
vi.mock("@/hooks/useVideoProviders", () => ({
  useVideoProviders: () => mocks.providers,
}));
vi.mock("@/commands/vibe-learning", () => ({
  createVLResource: mocks.createResource,
  addVLIndexTask: mocks.addIndexTask,
  ensureVLNoteResource: vi.fn(),
  reorderVLResources: mocks.reorderResources,
}));
vi.mock("@/components/EntityPicker", () => ({
  EntityPicker: () => null,
}));
vi.mock("@/utils/mediaSource", async original => {
  const actual = await original<typeof import("@/utils/mediaSource")>();
  return { ...actual, resolveMediaSource: async (url: string) => ({ url, method: "remote" }) };
});

import AddResourceModal from "../AddResourceModal";

let root: Root | undefined;
let host: HTMLDivElement;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  desktopLocaleSource.setLocale("zh-CN");
  vi.clearAllMocks();
});

function setUrlInput(value: string) {
  const input = document.querySelector<HTMLInputElement>('input[type="url"]');
  if (!input) throw new Error("missing URL input");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return input;
}

function findButton(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    item => item.textContent?.trim() === text
  );
  if (!button) throw new Error(`missing button: ${text}`);
  return button;
}

it("合集页链接直接进入勾选，批量加入与失败重试后按列表顺序重排资料", async () => {
  let nextId = 100;
  let failSecond = true;
  mocks.createResource.mockImplementation(async params => ({
    id: nextId++,
    ...params,
  }));
  mocks.addIndexTask.mockResolvedValue({ accepted: true, reason: "queued_new" });
  mocks.reorderResources.mockResolvedValue(3);

  mocks.callVideo.mockImplementation(async request => {
    if (request.kind === "match") return "bilibili";
    if (request.url === "https://space.bilibili.com/1/lists/9") {
      return {
        title: "第 1 集",
        variants: [{ label: "1080P", ref: { bvid: "BV0" } }],
        list: {
          title: "系统课程",
          label: "合集",
          items: [
            { title: "第 1 集", url: "https://video.test/0" },
            { title: "第 2 集", url: "https://video.test/1" },
            { title: "第 3 集", url: "https://video.test/2" },
          ],
        },
      };
    }
    if (request.url === "https://video.test/1" && failSecond) {
      throw new Error("限流");
    }
    const index = Number(request.url.split("/").pop());
    return {
      title: `第 ${index + 1} 集`,
      variants: [{ label: "1080P", ref: { bvid: `BV${index}` } }],
    };
  });

  const onClose = vi.fn();
  const onSuccess = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <AddResourceModal
        open
        initialTab="video"
        projectId={42}
        mainDbName="main"
        onClose={onClose}
        onSuccess={onSuccess}
      />
    )
  );

  await act(async () => {
    const input = setUrlInput("https://space.bilibili.com/1/lists/9");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });

  const rows = [...document.querySelectorAll<HTMLElement>('[role="checkbox"]')];
  expect(rows).toHaveLength(3);
  expect(rows.every(row => row.getAttribute("aria-checked") === "false")).toBe(true);

  // 全选并提交：第 2 集首次失败，弹窗保持打开以便重试
  const selectAll = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!selectAll) throw new Error("missing select all checkbox");
  await act(async () => selectAll.click());
  await act(async () => findButton("添加 3 个").click());

  expect(onClose).not.toHaveBeenCalled();
  expect(mocks.createResource.mock.calls.map(([arg]) => arg.name)).toEqual([
    "第 1 集.mp4",
    "第 3 集.mp4",
  ]);
  expect(mocks.addIndexTask).toHaveBeenCalledTimes(2);
  expect(mocks.reorderResources).toHaveBeenLastCalledWith(42, [100, 101]);

  // 重试失败项后，第 2 集（id 102）插回第 1 集（100）与第 3 集（101）之间并关闭弹窗
  failSecond = false;
  await act(async () => findButton("重试失败的 1 个").click());

  expect(mocks.createResource).toHaveBeenCalledTimes(3);
  expect(mocks.addIndexTask).toHaveBeenCalledTimes(3);
  expect(mocks.reorderResources).toHaveBeenLastCalledWith(42, [100, 102, 101]);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("合集内单集链接先显示单集确认，选择多个默认勾选当前集且返回回到单集确认", async () => {
  mocks.callVideo.mockImplementation(async request => {
    if (request.kind === "match") return "bilibili";
    return {
      title: "第 2 集",
      variants: [
        { label: "720P", ref: { bvid: "BV1", qn: 64 } },
        { label: "1080P", ref: { bvid: "BV1", qn: 80 } },
      ],
      defaultVariant: 1,
      list: {
        title: "系列讲座",
        label: "合集",
        current: 1,
        items: [
          { title: "第 1 集", url: "https://video.test/0" },
          { title: "第 2 集", url: "https://video.test/1" },
          { title: "第 3 集", url: "https://video.test/2" },
        ],
      },
    };
  });

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <AddResourceModal
        open
        initialTab="video"
        projectId={42}
        mainDbName="main"
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />
    )
  );

  await act(async () => {
    const input = setUrlInput("https://video.test/1");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });

  // 单集确认页显示清晰度与「选择多个」入口
  expect(document.querySelector('[role="combobox"]')).not.toBeNull();
  await act(async () => findButton("选择多个").click());

  const rows = [...document.querySelectorAll<HTMLElement>('[role="checkbox"]')];
  expect(rows.map(row => row.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);

  // 返回回到单集确认页，而非清空回链接输入框
  await act(async () => findButton("返回").click());
  expect(document.querySelector('[role="combobox"]')).not.toBeNull();
  expect(document.querySelector('input[type="url"]')).toBeNull();
});
