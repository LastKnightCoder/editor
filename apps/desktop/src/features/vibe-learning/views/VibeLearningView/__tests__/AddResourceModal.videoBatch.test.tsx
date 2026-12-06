import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginContext, VideoPickerProps } from "@tau/plugins";
import { rendererVideoRegistry } from "@/app/plugins/video-bridge";

const mocks = vi.hoisted(() => ({
  createResource: vi.fn(),
  addIndexTask: vi.fn(),
  ensureResources: vi.fn(),
}));

vi.mock("@/commands/plugin-video", () => ({
  savePluginVideoConfig: vi.fn(async () => undefined),
  getVideoProviders: () => rendererVideoRegistry.state(),
  subscribeVideoProviders: (listener: () => void) => rendererVideoRegistry.onChange(listener),
}));
vi.mock("@/commands/vibe-learning", () => ({
  createVLResource: mocks.createResource,
  addVLIndexTask: mocks.addIndexTask,
  ensureVLNoteResource: vi.fn(),
  ensureVLOnlineVideoResources: mocks.ensureResources,
}));
vi.mock("@/components/EntityPicker", () => ({
  EntityPicker: () => null,
}));

import AddResourceModal from "../AddResourceModal";

let root: Root | undefined;
let host: HTMLDivElement;
const disposables: Array<{ dispose(): void }> = [];

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  while (disposables.length) disposables.pop()?.dispose();
  vi.clearAllMocks();
});

it("Notebook 在线视频页签原位挂载插件 picker，支持切换来源并按顺序批量入库重排", async () => {
  let nextId = 100;
  mocks.createResource.mockImplementation(async params => ({
    id: nextId++,
    ...params,
  }));
  mocks.addIndexTask.mockResolvedValue({ accepted: true, reason: "queued_new" });
  mocks.ensureResources.mockImplementation(async params =>
    params.map((item: object) => ({ id: nextId++, ...item }))
  );

  function BiliPicker(props: VideoPickerProps) {
    return (
      <div data-picker="bili" data-embedded={String(props.embedded)}>
        <button
          type="button"
          data-submit-batch
          onClick={() =>
            void props.onConfirm({
              groupTitle: "系统课程",
              items: [
                { title: "第 1 集", url: "https://video.test/0", ref: { bvid: "BV0" } },
                { title: "第 2 集", url: "https://video.test/1", ref: { bvid: "BV1" } },
                { title: "第 3 集", url: "https://video.test/2", ref: { bvid: "BV2" } },
              ],
            })
          }
        >
          提交多集
        </button>
      </div>
    );
  }

  function DrivePicker(props: VideoPickerProps) {
    return (
      <div data-picker="drive" data-multiple={String(props.multiple)}>
        drive picker
      </div>
    );
  }

  const c1 = new AbortController();
  const c2 = new AbortController();
  disposables.push(
    rendererVideoRegistry.register(
      { pluginId: "bilibili", signal: c1.signal } as unknown as PluginContext,
      {
        id: "bilibili",
        name: "Bilibili",
        picker: BiliPicker,
        create: () => ({
          cacheKey: ref => String(ref.bvid),
          getPlayback: async () => ({ kind: "file", stream: { url: "https://cdn/0.mp4" } }),
        }),
      }
    ),
    rendererVideoRegistry.register(
      { pluginId: "quark", signal: c2.signal } as unknown as PluginContext,
      {
        id: "quark",
        name: "夸克网盘",
        picker: DrivePicker,
        pickerSize: "lg",
        create: () => ({
          cacheKey: ref => String(ref.fid),
          getPlayback: async () => ({ kind: "hls", stream: { url: "https://cdn/m.m3u8" } }),
        }),
      }
    )
  );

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

  expect(document.querySelector('[data-picker="bili"]')?.getAttribute("data-embedded")).toBe(
    "true"
  );

  // 切换到第二个视频来源
  const quarkTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el =>
    el.textContent?.includes("夸克网盘")
  );
  if (!quarkTab) throw new Error("missing quark tab");
  await act(async () => quarkTab.click());
  expect(document.querySelector('[data-picker="drive"]')?.getAttribute("data-multiple")).toBe(
    "true"
  );

  // 切回 Bilibili 并提交多集，Notebook 按选中顺序创建资料并重排
  const biliTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el =>
    el.textContent?.includes("Bilibili")
  );
  if (!biliTab) throw new Error("missing bili tab");
  await act(async () => biliTab.click());
  await act(async () => document.querySelector<HTMLButtonElement>("[data-submit-batch]")?.click());

  expect(mocks.ensureResources.mock.calls[0][0].map((arg: { name: string }) => arg.name)).toEqual([
    "第 1 集.mp4",
    "第 2 集.mp4",
    "第 3 集.mp4",
  ]);
  expect(mocks.addIndexTask).toHaveBeenCalledTimes(3);

  expect(onSuccess).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("宿主写入失败时保留同一个 picker 的选择并允许重试", async () => {
  let rejectWrite!: (error: Error) => void;
  mocks.ensureResources.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectWrite = reject;
      })
  );
  let props!: VideoPickerProps;
  let pending: Promise<void> | undefined;
  const onClose = vi.fn();
  const Picker = (value: VideoPickerProps) => {
    props = value;
    const [chosen, choose] = useState(false);
    return (
      <button data-chosen={String(chosen)} onClick={() => choose(true)}>
        choose
      </button>
    );
  };
  disposables.push(
    rendererVideoRegistry.register(
      { pluginId: "retry.video", signal: new AbortController().signal } as PluginContext,
      {
        id: "retry.video",
        name: "Retry",
        picker: Picker,
        create: () => ({
          cacheKey: () => "a",
          getPlayback: async () => ({ kind: "file", stream: { url: "https://example.com/a" } }),
        }),
      }
    )
  );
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
        onSuccess={() => {}}
      />
    )
  );
  await act(async () => document.querySelector<HTMLButtonElement>("[data-chosen]")?.click());
  const selection = { items: [{ title: "A", ref: { id: "a" } }] };
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await act(async () => {
      pending = Promise.resolve(props.onConfirm(selection));
      pending.catch(() => {});
    });
    expect(document.querySelector("[data-chosen]")?.getAttribute("data-chosen")).toBe("true");
    await act(async () => {
      rejectWrite(new Error("write failed"));
      await expect(pending).rejects.toThrow("write failed");
    });
    expect(document.querySelector("[data-chosen]")?.getAttribute("data-chosen")).toBe("true");
    expect(onClose).not.toHaveBeenCalled();
    mocks.ensureResources.mockResolvedValueOnce([{ id: 10, name: "A.mp4", originalPath: "" }]);
    mocks.addIndexTask.mockResolvedValue({ accepted: true });
    await act(async () => {
      await props.onConfirm(selection);
    });
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    errors.mockRestore();
  }
});
