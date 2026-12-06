import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginContext, VideoPickerProps } from "@tau/plugins";
import { rendererVideoRegistry } from "@/app/plugins/video-bridge";
import useSettingStore from "@/stores/useSettingStore";

const mocks = vi.hoisted(() => ({
  saveConfig: vi.fn(async () => undefined),
  openPage: vi.fn(),
}));

vi.mock("@/commands/plugin-video", () => ({
  savePluginVideoConfig: mocks.saveConfig,
  getVideoProviders: () => rendererVideoRegistry.state(),
  subscribeVideoProviders: (listener: () => void) => rendererVideoRegistry.onChange(listener),
}));
vi.mock("@/services/page-navigation", () => ({
  openPage: mocks.openPage,
}));

import OnlineVideoSelectModal from "../index";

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

it("弹窗挂载插件 picker，注入配置读写与设置跳转，并校验归一化提交结果", async () => {
  const controller = new AbortController();
  let receivedProps!: VideoPickerProps;

  function CustomPicker(props: VideoPickerProps) {
    receivedProps = props;
    return (
      <div>
        <span data-config>{JSON.stringify(props.config)}</span>
        <button type="button" data-save onClick={() => void props.saveConfig?.({ token: "saved" })}>
          save
        </button>
        <button type="button" data-settings onClick={props.openSettings}>
          settings
        </button>
        <button
          type="button"
          data-confirm
          onClick={() =>
            void props.onConfirm({
              groupTitle: " 公开课 ",
              items: [
                { title: " 第一集 ", cover: "https://img/1", url: "https://v/1", ref: { id: "1" } },
                { title: "第二集", ref: { id: "2" } },
              ],
            })
          }
        >
          confirm
        </button>
      </div>
    );
  }

  disposables.push(
    rendererVideoRegistry.register(
      { pluginId: "cloud.video", signal: controller.signal } as unknown as PluginContext,
      {
        id: "cloud.video",
        name: "示例网盘",
        picker: CustomPicker,
        pickerSize: "lg",
        create: () => ({
          cacheKey: ref => String(ref.id),
          getPlayback: async () => ({ kind: "stream", stream: { url: "https://cdn/1.mp4" } }),
        }),
      }
    )
  );

  useSettingStore.setState(state => ({
    setting: {
      ...state.setting,
      onlineVideo: {
        ...state.setting.onlineVideo,
        configurations: { "cloud.video": { token: "initial" } },
      },
    },
  }));

  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);

  await act(async () =>
    root?.render(
      <OnlineVideoSelectModal
        open
        providerId="cloud.video"
        initialUrl="https://v/init"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    )
  );

  expect(receivedProps.multiple).toBe(true);
  expect(receivedProps.initialUrl).toBe("https://v/init");
  expect(document.querySelector("[data-config]")?.textContent).toBe('{"token":"initial"}');

  await act(async () => document.querySelector<HTMLButtonElement>("[data-save]")?.click());
  expect(mocks.saveConfig).toHaveBeenCalledWith("cloud.video", { token: "saved" });
  expect(document.querySelector("[data-config]")?.textContent).toBe('{"token":"saved"}');

  await act(async () => document.querySelector<HTMLButtonElement>("[data-confirm]")?.click());
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith({
    providerId: "cloud.video",
    providerName: "示例网盘",
    groupTitle: "公开课",
    items: [
      { title: "第一集", cover: "https://img/1", url: "https://v/1", ref: { id: "1" } },
      { title: "第二集", ref: { id: "2" } },
    ],
  });

  await act(async () => document.querySelector<HTMLButtonElement>("[data-settings]")?.click());
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(mocks.openPage).toHaveBeenCalledWith("plugin-detail", {
    pluginId: "cloud.video",
    tab: "settings",
  });
});

it("单选模式只交付首项；插件渲染异常被错误边界隔离，不崩溃宿主", async () => {
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const controller = new AbortController();
    let shouldCrash = false;
    const Picker = (props: VideoPickerProps) => {
      if (shouldCrash) throw new Error("picker boom");
      return (
        <button
          type="button"
          data-submit
          onClick={() =>
            void props.onConfirm({
              items: [
                { title: "A", ref: { id: "a" } },
                { title: "B", ref: { id: "b" } },
              ],
            })
          }
        >
          submit
        </button>
      );
    };

    disposables.push(
      rendererVideoRegistry.register(
        { pluginId: "single.video", signal: controller.signal } as unknown as PluginContext,
        {
          id: "single.video",
          name: "单选源",
          picker: Picker,
          create: () => ({
            cacheKey: ref => String(ref.id),
            getPlayback: async () => ({ kind: "file", stream: { url: "https://cdn/a.mp4" } }),
          }),
        }
      )
    );

    const onConfirm = vi.fn();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    await act(async () =>
      root?.render(
        <OnlineVideoSelectModal
          open
          providerId="single.video"
          multiple={false}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      )
    );

    await act(async () => document.querySelector<HTMLButtonElement>("[data-submit]")?.click());
    expect(onConfirm).toHaveBeenCalledWith({
      providerId: "single.video",
      providerName: "单选源",
      items: [{ title: "A", ref: { id: "a" } }],
    });

    shouldCrash = true;
    await act(async () =>
      root?.render(
        <OnlineVideoSelectModal
          open
          providerId="single.video"
          multiple={false}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      )
    );
    expect(document.body.textContent).toContain("picker boom");
  } finally {
    errorSpy.mockRestore();
  }
});

it("宿主在写入期间阻止重入与取消，失败后仍可使用当前选择重试", async () => {
  let props!: VideoPickerProps;
  const Picker = (value: VideoPickerProps) => {
    props = value;
    return null;
  };
  disposables.push(
    rendererVideoRegistry.register(
      { pluginId: "locked.video", signal: new AbortController().signal } as PluginContext,
      {
        id: "locked.video",
        name: "Locked",
        picker: Picker,
        create: () => ({
          cacheKey: () => "a",
          getPlayback: async () => ({ kind: "file", stream: { url: "https://example.com/a" } }),
        }),
      }
    )
  );
  let rejectWrite!: (error: Error) => void;
  const onConfirm = vi.fn(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejectWrite = reject;
      })
  );
  const onCancel = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <OnlineVideoSelectModal
        open
        providerId="locked.video"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    )
  );
  const selection = { items: [{ title: "A", ref: { id: "a" } }] };
  let pending!: Promise<void>;
  await act(async () => {
    pending = Promise.resolve(props.onConfirm(selection));
    pending.catch(() => {});
  });
  await act(async () => {
    await expect(props.onConfirm(selection)).rejects.toMatchObject({ code: "requestDuplicate" });
    props.onCancel();
  });
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(onCancel).not.toHaveBeenCalled();
  await act(async () => {
    rejectWrite(new Error("write failed"));
    await expect(pending).rejects.toThrow("write failed");
  });
  await act(async () => props.onCancel());
  expect(onCancel).toHaveBeenCalledOnce();
});

it("picker 锁定后崩溃会释放外层关闭锁", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  let crash!: () => void;
  const Picker = (props: VideoPickerProps) => {
    const [failed, setFailed] = useState(false);
    crash = () => setFailed(true);
    useEffect(() => props.setLocked?.(true), [props.setLocked]);
    if (failed) throw new Error("picker failed");
    return null;
  };
  disposables.push(
    rendererVideoRegistry.register(
      { pluginId: "crash.video", signal: new AbortController().signal } as PluginContext,
      {
        id: "crash.video",
        name: "Crash",
        picker: Picker,
        create: () => ({
          cacheKey: () => "a",
          getPlayback: async () => ({ kind: "file", stream: { url: "https://example.com/a" } }),
        }),
      }
    )
  );
  const onCancel = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  try {
    await act(async () =>
      root?.render(
        <OnlineVideoSelectModal
          open
          providerId="crash.video"
          onConfirm={() => {}}
          onCancel={onCancel}
        />
      )
    );
    await act(async () => crash());
    await act(async () =>
      document
        .querySelector('[role="dialog"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    );
    expect(onCancel).toHaveBeenCalledOnce();
  } finally {
    errors.mockRestore();
  }
});
