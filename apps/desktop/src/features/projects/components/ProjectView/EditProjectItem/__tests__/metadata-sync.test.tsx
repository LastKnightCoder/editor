import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EProjectItemType, type ProjectItem } from "@/types";
import type { Descendant } from "slate";
import { currentCommandScope } from "@/services/command-context";
import { defaultProjectItemEventBus } from "@/utils/event-bus";
import type { ProjectItemEditor } from "@/utils/event-bus/project-item-event-bus";
import { getProjectItemById, updateProjectItemMetadata as updateProjectItem } from "@/commands";
import useGlobalStateStore from "@/stores/useGlobalStateStore";
import useSettingStore from "@/stores/useSettingStore";
import useEdit from "../useEdit";

vi.mock("electron");
vi.mock("@/commands", () => ({
  getProjectItemById: vi.fn(),
  updateProjectItemMetadata: vi.fn(),
  getCardById: vi.fn(),
  findOneArticle: vi.fn(),
}));
let api: ReturnType<typeof useEdit>;
let root: Root;
let host: HTMLDivElement;
let stored: ProjectItem;
const initialSetting = useSettingStore.getState().setting;
const initialStatus = useGlobalStateStore.getState().databaseStatus;
function Probe({ itemId = 1, publisher }: { itemId?: number; publisher?: ProjectItemEditor }) {
  api = useEdit(itemId, undefined, publisher);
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

it("保存尚未完成时再次保存会串行提交后续标题，不重复写入同一稿", async () => {
  let finish: (value: ProjectItem) => void = () => undefined;
  vi.mocked(updateProjectItem).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () => api.onTitleChange("第一稿"));
  let first: ReturnType<typeof api.saveProjectItem>;
  let second: ReturnType<typeof api.saveProjectItem>;
  await act(async () => {
    first = api.saveProjectItem();
  });
  await act(async () => api.onTitleChange("第二稿"));
  await act(async () => {
    second = api.saveProjectItem();
  });
  expect(updateProjectItem).toHaveBeenCalledTimes(1);
  await act(async () => {
    stored = { ...stored, title: "第一稿", updateTime: 2 };
    finish({ ...stored });
    await Promise.all([first, second]);
  });
  expect(stored.title).toBe("第二稿");
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(updateProjectItem).toHaveBeenCalledTimes(2);
});

it("正文变化不写元数据，外部标题通知不会用旧正文覆盖当前编辑内容", async () => {
  const content: Descendant[] = [
    { type: "paragraph", children: [{ type: "formatted", text: "正在输入" }] },
  ];
  await act(async () => api.onContentChange(content));
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(updateProjectItem).not.toHaveBeenCalled();
  await act(async () => api.onProjectItemUpdated({ ...stored, title: "外部改名", updateTime: 2 }));
  expect(api.projectItem?.title).toBe("外部改名");
  expect(api.projectItem?.content).toEqual(content);
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(updateProjectItem).not.toHaveBeenCalled();
});

it("切换条目后先到达的更新通知不会被迟到的初始读取覆盖", async () => {
  let finish: (value: ProjectItem) => void = () => undefined;
  vi.mocked(getProjectItemById).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () => root.render(<Probe itemId={2} />));
  await act(async () =>
    api.onProjectItemUpdated({ ...stored, id: 2, title: "最新标题", updateTime: 3 })
  );
  await act(async () => finish({ ...stored, id: 2, title: "旧标题", updateTime: 2 }));
  expect(api.projectItem).toMatchObject({ id: 2, title: "最新标题" });
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(updateProjectItem).not.toHaveBeenCalled();
});

it("离页冲刷等待在途保存后再提交最后一稿，不并发覆盖标题", async () => {
  let finish: (value: ProjectItem) => void = () => undefined;
  vi.mocked(updateProjectItem).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () => api.onTitleChange("第一稿"));
  let first: ReturnType<typeof api.saveProjectItem> | undefined;
  await act(async () => {
    first = api.saveProjectItem();
  });
  await act(async () => api.onTitleChange("离页前最后一稿"));
  await act(async () => root.unmount());
  const closing = api.saveProjectItem();
  expect(updateProjectItem).toHaveBeenCalledTimes(1);
  await act(async () => {
    stored = { ...stored, title: "第一稿", updateTime: 2 };
    finish({ ...stored });
    await first;
    await closing;
  });
  expect(stored.title).toBe("离页前最后一稿");
  expect(updateProjectItem).toHaveBeenCalledTimes(2);
});

it("切换笔记后旧笔记仍提交最后一稿，但旧响应不能覆盖新笔记", async () => {
  let finish: (value: ProjectItem) => void = () => undefined;
  vi.mocked(updateProjectItem).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () => api.onTitleChange("第一稿"));
  let saving: ReturnType<typeof api.saveProjectItem> | undefined;
  await act(async () => {
    saving = api.saveProjectItem();
  });
  await act(async () => api.onTitleChange("最后一稿"));
  vi.mocked(getProjectItemById).mockResolvedValueOnce({ ...stored, id: 2, title: "另一篇笔记" });
  await act(async () => root.render(<Probe itemId={2} />));
  await act(async () => {
    finish({ ...stored, title: "第一稿", updateTime: 2 });
    await saving;
  });
  expect(stored.title).toBe("最后一稿");
  expect(api.projectItem).toMatchObject({ id: 2, title: "另一篇笔记" });
  expect(vi.mocked(updateProjectItem).mock.calls.map(([patch]) => patch.id)).toEqual([1, 1]);
});

it("切换资料库后旧队列仍绑定旧库，旧回执不进入新库的通知流", async () => {
  const published = vi.fn();
  const unsubscribe = defaultProjectItemEventBus.subscribe("project-item:updated", published);
  const scopes: Array<string | undefined> = [];
  let finish: (value: ProjectItem) => void = () => undefined;
  vi.mocked(updateProjectItem).mockImplementation(input => {
    scopes.push(currentCommandScope()?.databaseName);
    if (scopes.length === 1)
      return new Promise(resolve => {
        finish = resolve;
      });
    stored = { ...stored, ...input, tags: input.tags ?? stored.tags, updateTime: 3 };
    return Promise.resolve({ ...stored });
  });
  await act(async () => api.onTitleChange("旧库第一稿"));
  let saving: ReturnType<typeof api.saveProjectItem> | undefined;
  await act(async () => {
    saving = api.saveProjectItem();
  });
  await act(async () => api.onTitleChange("旧库最后一稿"));
  vi.mocked(getProjectItemById).mockResolvedValueOnce({ ...stored, title: "新库标题" });
  await act(async () => {
    useGlobalStateStore.setState({ databaseStatus: { metadata: "ready", other: "ready" } });
    const current = useSettingStore.getState().setting;
    useSettingStore.setState({
      setting: { ...current, database: { ...current.database, active: "other" } },
    });
  });
  await act(async () => {
    finish({ ...stored, title: "旧库第一稿", updateTime: 2 });
    expect(await saving).toBeUndefined();
  });
  expect(scopes).toEqual(["metadata", "metadata"]);
  expect(api.projectItem?.title).toBe("新库标题");
  expect(published).not.toHaveBeenCalled();
  unsubscribe();
});

it("并发保存同一稿只通知一次，并保留编辑器自身的事件身份", async () => {
  const publisher = defaultProjectItemEventBus.createEditor();
  const own = vi.fn(),
    other = vi.fn();
  const stopOwn = publisher.subscribeToProjectItemWithId("project-item:updated", 1, own);
  const stopOther = defaultProjectItemEventBus.subscribe("project-item:updated", other);
  await act(async () => root.render(<Probe publisher={publisher} />));
  let finish: (value: ProjectItem) => void = () => undefined;
  vi.mocked(updateProjectItem).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () => api.onTitleChange("新标题"));
  let first: ReturnType<typeof api.saveProjectItem> | undefined;
  let second: ReturnType<typeof api.saveProjectItem> | undefined;
  await act(async () => {
    first = api.saveProjectItem();
    second = api.saveProjectItem();
  });
  await act(async () => {
    finish({ ...stored, title: "新标题", updateTime: 2 });
    await first;
    await second;
  });
  expect(other).toHaveBeenCalledTimes(1);
  expect(own).not.toHaveBeenCalled();
  stopOwn();
  stopOther();
});

it("正文修改时间晚于元数据时仍接收新标题，且旧通知不会倒退标题", async () => {
  await act(async () =>
    api.onProjectItemUpdated({
      ...stored,
      title: "已读标题",
      metadataUpdateTime: 2,
      updateTime: 100,
    })
  );
  await act(async () =>
    api.onProjectItemUpdated({ ...stored, title: "新标题", metadataUpdateTime: 3, updateTime: 50 })
  );
  expect(api.projectItem?.title).toBe("新标题");
  await act(async () =>
    api.onProjectItemUpdated({
      ...stored,
      title: "迟到旧标题",
      metadataUpdateTime: 2,
      updateTime: 200,
    })
  );
  expect(api.projectItem?.title).toBe("新标题");
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(updateProjectItem).not.toHaveBeenCalled();
});

it("保存失败保留草稿和基线，重试成功后只通知一次", async () => {
  const publisher = defaultProjectItemEventBus.createEditor();
  const notified = vi.fn();
  const unsubscribe = defaultProjectItemEventBus.subscribe("project-item:updated", notified);
  await act(async () => root.render(<Probe publisher={publisher} />));
  await act(async () => api.onTitleChange("失败后仍保留的标题"));
  vi.mocked(updateProjectItem).mockRejectedValueOnce(new Error("暂时无法写入"));
  await act(async () => {
    await expect(api.saveProjectItem()).rejects.toThrow("暂时无法写入");
  });
  expect(api.projectItem?.title).toBe("失败后仍保留的标题");
  expect(notified).not.toHaveBeenCalled();
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(stored.title).toBe("失败后仍保留的标题");
  expect(notified).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it("保存中收到更新的服务端标题后旧回执不回发，后续保存不产生回声", async () => {
  const notified = vi.fn();
  const unsubscribe = defaultProjectItemEventBus.subscribe("project-item:updated", notified);
  let finish: (value: ProjectItem) => void = () => undefined;
  vi.mocked(updateProjectItem).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () => api.onTitleChange("提交标题"));
  let saving: ReturnType<typeof api.saveProjectItem> | undefined;
  await act(async () => {
    saving = api.saveProjectItem();
  });
  await act(async () =>
    api.onProjectItemUpdated({
      ...stored,
      title: "更新的服务端标题",
      metadataUpdateTime: 4,
      updateTime: 4,
    })
  );
  await act(async () => {
    finish({ ...stored, title: "提交标题", metadataUpdateTime: 3, updateTime: 3 });
    await saving;
  });
  expect(api.projectItem?.title).toBe("更新的服务端标题");
  await act(async () => {
    await api.saveProjectItem();
  });
  expect(updateProjectItem).toHaveBeenCalledTimes(1);
  expect(notified).not.toHaveBeenCalled();
  unsubscribe();
});

it.runIf(process.env.TAU_PROJECT_TREE_STRESS === "1")(
  "千轮正文编辑与外部元数据交错后保持最终正文和标题且没有保存回声",
  async () => {
    for (let round = 0; round < 1000; round++) {
      const content: Descendant[] = [
        { type: "paragraph", children: [{ type: "formatted", text: `正文 ${round}` }] },
      ];
      await act(async () => {
        api.onContentChange(content);
        api.onProjectItemUpdated({ ...stored, title: `外部标题 ${round}`, updateTime: round + 2 });
        await api.saveProjectItem();
      });
      expect(api.projectItem?.content).toEqual(content);
      expect(api.projectItem?.title).toBe(`外部标题 ${round}`);
    }
    expect(updateProjectItem).not.toHaveBeenCalled();
    await act(async () => api.onTitleChange("最后一次本地修改"));
    await act(async () => {
      await api.saveProjectItem();
    });
    expect(stored.title).toBe("最后一次本地修改");
    expect(updateProjectItem).toHaveBeenCalledTimes(1);
  }
);
