import { beforeEach, expect, it, vi } from "vitest";
import { uploadWhiteboardResource } from "../resources";
import useSettingStore, { EImageBed } from "@/stores/useSettingStore";
import type { WhiteboardSaveState } from "../client";

const mocks = vi.hoisted(() => ({ local: vi.fn(), plugin: vi.fn(), prepare: vi.fn() }));
vi.mock("@/utils/resouce", () => ({ copyFileToLocal: mocks.local }));
vi.mock("@/commands/plugin-local", () => ({ uploadPluginResource: mocks.plugin }));
vi.mock("@/commands/library-storage", () => ({
  readLibraryFileContext: async () => ({
    directory: "/library",
    home: "/home",
    locationId: "fixture-location",
    databaseName: "fixture.db",
    connectionId: "fixture-connection",
  }),
}));
vi.mock("@/commands/whiteboard-document", () => ({
  prepareWhiteboardDocumentResource: mocks.prepare,
}));
const initial = structuredClone(useSettingStore.getState().setting);
beforeEach(() => {
  vi.resetAllMocks();
  useSettingStore.setState({ setting: structuredClone(initial) });
  mocks.local.mockResolvedValue("~/.editor/resources/video.mp4");
  mocks.plugin.mockResolvedValue("https://storage.test/video.mp4");
  mocks.prepare.mockResolvedValue("tau-collab-local:registered");
});
function client() {
  const state: WhiteboardSaveState = {
    phase: "saved",
    frozen: false,
    pending: 0,
    revision: 1,
    projectedRevision: 1,
  };
  return { leaseId: "lease", isDisposed: false, needsReopen: false, getSnapshot: () => state };
}
const video = () =>
  ({
    name: "video.mp4",
    type: "video/mp4",
    size: 25 * 1024 * 1024 + 1,
    arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
  }) as File;

it.each([EImageBed.Local, EImageBed.Plugin])(
  "白板媒体使用用户选择的存储再登记引用：%s",
  async active => {
    // 白板曾绕过存储设置，将所有文件交给受协作配额限制的入口。
    useSettingStore.setState({
      setting: {
        ...initial,
        imageBed: {
          active,
          enableCompression: false,
          plugin: {
            id: "storage.plugin",
            configurations: { "storage.plugin": { bucket: "media" } },
          },
        },
      },
    });
    const current = client();
    await uploadWhiteboardResource(current, video());
    if (active === EImageBed.Local) {
      expect(mocks.prepare).toHaveBeenCalledWith("lease", "~/.editor/resources/video.mp4");
      expect(mocks.plugin).not.toHaveBeenCalled();
    } else {
      expect(mocks.plugin).toHaveBeenCalledWith(
        expect.objectContaining({
          pluginId: "storage.plugin",
          config: { bucket: "media" },
          file: expect.objectContaining({
            mimeType: "video/mp4",
            content: new Uint8Array([1, 2, 3]),
          }),
        }),
        undefined
      );
      expect(mocks.prepare).toHaveBeenCalledWith("lease", "https://storage.test/video.mp4");
      expect(mocks.local).not.toHaveBeenCalled();
    }
  }
);
it("存储期间租约变化时不把旧文件登记进新白板，存储失败可重试", async () => {
  const current = client();
  mocks.local.mockImplementationOnce(async () => {
    current.leaseId = "replacement";
    return "~/.editor/resources/video.mp4";
  });
  await expect(uploadWhiteboardResource(current, video())).rejects.toThrow("不可写");
  expect(mocks.prepare).not.toHaveBeenCalled();
  mocks.local.mockRejectedValueOnce(new Error("磁盘空间不足"));
  await expect(uploadWhiteboardResource(current, video())).rejects.toThrow("磁盘空间不足");
  expect(mocks.prepare).not.toHaveBeenCalled();
  await uploadWhiteboardResource(current, video());
  expect(mocks.prepare).toHaveBeenCalledWith("replacement", "~/.editor/resources/video.mp4");
});
