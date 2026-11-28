import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EProjectItemType, type ProjectItem } from "@/types";
import { getProjectItemById, updateProjectItem } from "@/commands";
import useGlobalStateStore from "@/stores/useGlobalStateStore";
import useSettingStore from "@/stores/useSettingStore";
import useEdit from "../useEdit";

vi.mock("electron");
vi.mock("@/commands", () => ({
  getProjectItemById: vi.fn(),
  updateProjectItem: vi.fn(),
  getCardById: vi.fn(),
  findOneArticle: vi.fn(),
}));
let api: ReturnType<typeof useEdit>;
let root: Root;
let host: HTMLDivElement;
let stored: ProjectItem;
const initialSetting = useSettingStore.getState().setting;
const initialStatus = useGlobalStateStore.getState().databaseStatus;
function Probe() {
  api = useEdit(1);
  return null;
}
beforeEach(async () => {
  stored = {
    id: 1,
    title: "原标题",
    tags: ["原标签"],
    content: [],
    children: [],
    parents: [],
    projects: [1],
    refType: "",
    refId: 0,
    contentId: 9,
    whiteboardContentId: 0,
    projectItemType: EProjectItemType.Document,
    createTime: 1,
    updateTime: 1,
    count: 0,
  };
  useSettingStore.setState({
    setting: { ...initialSetting, database: { ...initialSetting.database, active: "metadata" } },
  });
  useGlobalStateStore.setState({ databaseStatus: { metadata: "ready" } });
  vi.mocked(getProjectItemById).mockImplementation(async () => ({ ...stored }));
  vi.mocked(updateProjectItem).mockImplementation(async input => {
    stored = {
      ...stored,
      ...input,
      tags: input.tags ?? stored.tags,
      updateTime: stored.updateTime + 1,
    };
    return { ...stored };
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
  await act(async () => {
    await vi.waitFor(() => expect(api.projectItem?.id).toBe(1));
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useSettingStore.setState({ setting: initialSetting });
  useGlobalStateStore.setState({ databaseStatus: initialStatus });
  vi.clearAllMocks();
});

it("收到同步标签和更新时间后只更新视图，不触发自动保存回声", async () => {
  stored = { ...stored, tags: ["另一处更新"], updateTime: 2 };
  await act(async () => api.onProjectItemUpdated({ ...stored }));
  expect(api.projectItem?.tags).toEqual(["另一处更新"]);
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(updateProjectItem).not.toHaveBeenCalled();
});

it("同步新标签时保留本地待保存标题，保存标题不会用旧标签覆盖关联组", async () => {
  await act(async () => api.onTitleChange("本地标题"));
  stored = { ...stored, tags: ["新标签"], updateTime: 2 };
  await act(async () => api.onProjectItemUpdated({ ...stored }));
  expect(api.projectItem).toMatchObject({ title: "本地标题", tags: ["新标签"] });
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(stored).toMatchObject({ title: "本地标题", tags: ["新标签"] });
  expect(vi.mocked(updateProjectItem).mock.calls[0][0].tags).toBeUndefined();
});

it("本地清空标签尚未保存时，收到其他元数据不会丢掉清空操作", async () => {
  await act(async () =>
    api.setProjectItem(current => (current ? { ...current, tags: [] } : current))
  );
  stored = { ...stored, title: "外部标题", updateTime: 2 };
  await act(async () => api.onProjectItemUpdated({ ...stored }));
  expect(api.projectItem).toMatchObject({ title: "外部标题", tags: [] });
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(stored.tags).toEqual([]);
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(updateProjectItem).toHaveBeenCalledTimes(1);
});

it("保存响应迟到时保留用户在等待期间继续修改的标题", async () => {
  let finish: (value: ProjectItem) => void = () => undefined;
  vi.mocked(updateProjectItem).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () => api.onTitleChange("第一稿"));
  let saving: Promise<ProjectItem | undefined> | undefined;
  await act(async () => {
    saving = api.saveProjectItem();
  });
  await act(async () => api.onTitleChange("第二稿"));
  await act(async () => {
    finish({ ...stored, title: "第一稿", updateTime: 2 });
    await saving;
  });
  expect(api.projectItem?.title).toBe("第二稿");
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(stored.title).toBe("第二稿");
});
