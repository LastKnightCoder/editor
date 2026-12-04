import { afterEach, beforeEach, expect, it, vi } from "vitest";
import useSettingStore from "@/stores/useSettingStore";
const mocks = vi.hoisted(() => ({ ready: vi.fn(), open: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("../plugin-images", () => ({ openPluginImages: mocks.open }));
vi.mock("@/commands/plugin-images", () => ({ isPluginImagesHostReady: mocks.ready }));
vi.mock("@/electron", async importOriginal => ({
  ...(await importOriginal<object>()),
  isElectron: true,
  on: mocks.on,
  off: mocks.off,
}));
import { startImageCapabilities, useImageCapabilities } from "../image-capabilities";

const original = useSettingStore.getState().setting;
let stop: (() => void) | undefined;
beforeEach(() => {
  mocks.ready.mockReset().mockResolvedValue(true);
});
afterEach(() => {
  stop?.();
  stop = undefined;
  useSettingStore.setState({ setting: original });
  vi.clearAllMocks();
});

it("旧配置的迟到能力不能覆盖新账号，插件状态变化会撤销工具能力", async () => {
  const accounts = ["a", "b"].map(id => ({
    id,
    name: id,
    pluginId: "test.images",
    modelId: "model",
    config: {},
  }));
  useSettingStore.setState({
    setting: { ...original, imageGeneration: { currentProviderId: "a", providers: accounts } },
  });
  let resolveOld!: (value: {
    canGenerate: boolean;
    canEdit: boolean;
    dispose(): Promise<void>;
  }) => void;
  mocks.open.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        resolveOld = resolve;
      })
  );
  const current = { canGenerate: false, canEdit: true, dispose: vi.fn(async () => {}) };
  mocks.open.mockResolvedValueOnce(current);
  stop = startImageCapabilities();
  await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledOnce());
  const oldSignal = mocks.open.mock.calls[0][1] as AbortSignal;
  useSettingStore.setState({
    setting: { ...original, imageGeneration: { currentProviderId: "b", providers: accounts } },
  });
  await vi.waitFor(() => expect(useImageCapabilities.getState().canEdit).toBe(true));
  const old = { canGenerate: true, canEdit: false, dispose: vi.fn(async () => {}) };
  resolveOld(old);
  await vi.waitFor(() => expect(old.dispose).toHaveBeenCalled());
  expect(oldSignal.aborted).toBe(true);
  expect(useImageCapabilities.getState()).toMatchObject({ canGenerate: false, canEdit: true });
  mocks.open.mockRejectedValueOnce(new Error("插件已停用"));
  const changed = mocks.on.mock.calls.find(call => call[0] === "plugin-images:changed")![1];
  changed();
  await vi.waitFor(() => expect(useImageCapabilities.getState().error).toBe("插件已停用"));
  expect(useImageCapabilities.getState()).toMatchObject({ canGenerate: false, canEdit: false });
});

it("改名称不重新探测，改连接配置时探测期间沿用上次能力", async () => {
  const account = { id: "a", name: "a", pluginId: "test.images", modelId: "model", config: {} };
  const setAccount = (patch: Partial<typeof account>) =>
    useSettingStore.setState({
      setting: {
        ...original,
        imageGeneration: { currentProviderId: "a", providers: [{ ...account, ...patch }] },
      },
    });
  setAccount({});
  mocks.open.mockResolvedValue({ canGenerate: true, canEdit: true, dispose: async () => {} });
  stop = startImageCapabilities();
  await vi.waitFor(() => expect(useImageCapabilities.getState().canGenerate).toBe(true));
  setAccount({ name: "renamed" });
  expect(mocks.open).toHaveBeenCalledTimes(1);
  setAccount({ config: { apiKey: "changed" } });
  expect(useImageCapabilities.getState()).toMatchObject({ canGenerate: true, canEdit: true });
  await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2));
});

it("宿主未就绪时等待，连接后探测，断开时撤销能力并在重连后恢复", async () => {
  // 启动时设置先于图片宿主加载，不能提前发送 open 请求。
  const account = { id: "a", name: "a", pluginId: "test.images", modelId: "model", config: {} };
  useSettingStore.setState({
    setting: {
      ...original,
      imageGeneration: { currentProviderId: "a", providers: [account] },
    },
  });
  let ready = false;
  mocks.ready.mockImplementation(async () => ready);
  mocks.open.mockResolvedValue({
    canGenerate: true,
    canEdit: true,
    dispose: async () => undefined,
  });
  stop = startImageCapabilities();
  await vi.waitFor(() => expect(mocks.ready).toHaveBeenCalledOnce());
  expect(mocks.open).not.toHaveBeenCalled();

  useSettingStore.setState({
    setting: {
      ...useSettingStore.getState().setting,
      imageGeneration: { currentProviderId: "a", providers: [{ ...account, modelId: "new" }] },
    },
  });
  await vi.waitFor(() => expect(mocks.ready).toHaveBeenCalledTimes(2));
  expect(mocks.open).not.toHaveBeenCalled();

  const changed = mocks.on.mock.calls.find(call => call[0] === "plugin-images:changed")?.[1];
  if (!changed) throw new Error("图片宿主变化监听未注册");
  ready = true;
  changed();
  await vi.waitFor(() => expect(useImageCapabilities.getState().canGenerate).toBe(true));
  expect(mocks.open.mock.calls[0][0].modelId).toBe("new");
  const signal = mocks.open.mock.calls[0][1] as AbortSignal;

  ready = false;
  changed();
  await vi.waitFor(() =>
    expect(useImageCapabilities.getState()).toMatchObject({
      canGenerate: false,
      canEdit: false,
      error: undefined,
    })
  );
  expect(signal.aborted).toBe(true);
  expect(mocks.open).toHaveBeenCalledOnce();

  ready = true;
  changed();
  await vi.waitFor(() => expect(useImageCapabilities.getState().canGenerate).toBe(true));
  expect(mocks.open).toHaveBeenCalledTimes(2);
});

it("等待宿主期间停止探测后，迟到的就绪结果不会打开图片会话", async () => {
  useSettingStore.setState({
    setting: {
      ...original,
      imageGeneration: {
        currentProviderId: "a",
        providers: [{ id: "a", name: "a", pluginId: "test.images", modelId: "model", config: {} }],
      },
    },
  });
  const ready = Promise.withResolvers<boolean>();
  mocks.ready.mockReturnValueOnce(ready.promise);
  stop = startImageCapabilities();
  stop();
  ready.resolve(true);
  await ready.promise;
  expect(mocks.open).not.toHaveBeenCalled();
  expect(useImageCapabilities.getState()).toMatchObject({ canGenerate: false, canEdit: false });
});
