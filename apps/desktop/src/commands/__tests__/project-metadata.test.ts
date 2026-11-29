import { beforeEach, expect, it, vi } from "vitest";
import { EProjectItemType, type ProjectItem } from "@/types/project";
import { invoke } from "@/electron";
import { updateProjectItemMetadata } from "../project";

vi.mock("electron");
vi.mock("@/electron", async importOriginal => ({
  ...(await importOriginal<typeof import("@/electron")>()),
  invoke: vi.fn(async () => null),
}));
beforeEach(() => vi.clearAllMocks());
it("标题和标签补丁不会把正文或客户端时间发送到元数据通道", async () => {
  const item: ProjectItem = {
    id: 1,
    title: "标题",
    tags: [],
    content: [{ type: "paragraph", children: [{ type: "formatted", text: "正文" }] }],
    contentId: 2,
    count: 2,
    createTime: 1,
    updateTime: 4,
    children: [],
    parents: [],
    projects: [7],
    refType: "",
    refId: 0,
    whiteboardContentId: 0,
    projectItemType: EProjectItemType.Document,
  };
  await updateProjectItemMetadata(item);
  const payload = vi.mocked(invoke).mock.calls[0][1];
  expect(payload).toEqual({ id: 1, title: "标题", tags: [] });
  expect(payload).not.toHaveProperty("content");
  expect(payload).not.toHaveProperty("updateTime");
});
