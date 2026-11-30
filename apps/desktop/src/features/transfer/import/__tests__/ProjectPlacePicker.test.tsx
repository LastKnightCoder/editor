import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EProjectItemType, type Project, type ProjectTreeItem } from "@/types/project";
import { ProjectPlacePicker, type ProjectPlace } from "../ProjectPlacePicker";

const transport = vi.hoisted(() => ({ list: vi.fn(), tree: vi.fn() }));
vi.mock("@/commands/project", () => ({
  getProjectList: transport.list,
  getProjectTree: transport.tree,
}));
vi.mock("@/page/PageProvider", () => ({ useOverlayDismiss: () => undefined }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 28,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 28 })),
    scrollToIndex: vi.fn(),
  }),
}));

const project = (id: number, title: string, children: number[]): Project => ({
  id,
  title,
  children,
  createTime: 1,
  updateTime: 1,
  desc: [],
  archived: false,
  pinned: false,
});
const item = (id: number, title: string, children: number[] = []): ProjectTreeItem => ({
  id,
  title,
  children,
  createTime: 1,
  updateTime: 1,
  parents: [],
  projects: [1],
  refType: "",
  refId: 0,
  projectItemType: EProjectItemType.Document,
  contentId: id,
  whiteboardContentId: 0,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  transport.list.mockReset();
  transport.tree.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (title: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(node =>
    node.textContent?.startsWith(title)
  );
const click = async (title: string) => {
  const target = button(title);
  if (!target) throw new Error(`Missing location ${title}`);
  await act(async () => target.click());
};
function Picker() {
  const [value, setValue] = useState<ProjectPlace>();
  return <ProjectPlacePicker value={value} onChange={setValue} />;
}

it("元数据目录按需展开，键盘展开后可选择深层父位置", async () => {
  transport.list.mockResolvedValue([project(1, "Project One", [10])]);
  transport.tree.mockResolvedValue([item(10, "Parent", [11]), item(11, "Leaf")]);
  await act(async () => root.render(<Picker />));
  await click("Project One");
  expect(button("Leaf")).toBeUndefined();
  const parent = button("Parent");
  if (!parent) throw new Error("Missing metadata parent");
  await act(async () => {
    parent.focus();
    parent.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  await click("Leaf");
  expect(button("Leaf")?.getAttribute("aria-pressed")).toBe("true");
  expect(button("Project One")?.getAttribute("aria-pressed")).toBe("false");
});

it("换项目后忽略晚到的旧项目目录", async () => {
  let finishFirst: (nodes: ProjectTreeItem[]) => void = () => {
    throw new Error("First load not started");
  };
  transport.list.mockResolvedValue([
    project(1, "Project One", [10]),
    project(2, "Project Two", [20]),
  ]);
  transport.tree.mockImplementation((id: number) =>
    id === 1
      ? new Promise<ProjectTreeItem[]>(resolve => {
          finishFirst = resolve;
        })
      : Promise.resolve([item(20, "Current parent")])
  );
  await act(async () => root.render(<Picker />));
  await click("Project One");
  await click("Project Two");
  await act(async () => finishFirst([item(10, "Obsolete parent")]));
  expect(button("Obsolete parent")).toBeUndefined();
  await click("Current parent");
  expect(button("Current parent")?.getAttribute("aria-pressed")).toBe("true");
});
