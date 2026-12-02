import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EProjectItemType, type Project, type ProjectTreeItem } from "@/types";
import { buildProjectTreeData, type ProjectTreeData } from "@/utils/projectTree";
import { useProjectTreeExpandedStore } from "@/features/projects/projectTreeExpandedStore";
import { useProjectTreeReveal } from "../useProjectTreeReveal";

vi.mock("@/commands", () => ({ getProjectItemsByIds: vi.fn() }));

const database = "linked-documents";
const project: Project = {
  id: 5,
  title: "测试项目",
  children: [10],
  createTime: 1,
  updateTime: 1,
  desc: [],
  archived: false,
  pinned: false,
};
const item = (id: number, children: number[] = []): ProjectTreeItem => ({
  id,
  title: `文档 ${id}`,
  children,
  parents: [],
  projects: [5],
  createTime: 1,
  updateTime: 1,
  refType: "",
  refId: 0,
  contentId: id,
  whiteboardContentId: 0,
  projectItemType: EProjectItemType.Document,
});
const tree = (items = [item(10, [7]), item(7, [61]), item(61)]) =>
  buildProjectTreeData(project, new Map(items.map(value => [value.id, value])));
const store = () => useProjectTreeExpandedStore.getState();

let root: Root, host: HTMLDivElement;
let api: ReturnType<typeof useProjectTreeReveal>;
function Probe({ data, itemId }: { data: ProjectTreeData; itemId: number }) {
  api = useProjectTreeReveal(database, itemId, data);
  return null;
}
function render(data: ProjectTreeData, itemId = 61) {
  act(() => root.render(<Probe data={data} itemId={itemId} />));
}
beforeEach(() => {
  localStorage.clear();
  useProjectTreeExpandedStore.setState({ open: {} });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("当前文档再次挂到已有祖先下仍展开目标父链，后续普通刷新保留手动折叠", () => {
  render(tree());
  act(() => {
    store().setOpen(database, 10, false);
    store().setOpen(database, 7, false);
  });
  render(tree([item(10, [7, 61]), item(7, [61]), item(61)]));
  expect(store().getOpen(database, 10)).toBe(false);

  act(() => api.revealLinkedItem(10, 61));
  expect(store().getOpen(database, 10)).toBe(true);
  expect(store().getOpen(database, 61)).toBe(true);
  expect(store().getOpen(database, 7)).toBe(false);

  act(() => store().setOpen(database, 10, false));
  render(tree([item(10, [7, 61]), item(7, [61]), item(61)]));
  expect(store().getOpen(database, 10)).toBe(false);
});

it("新关联节点尚未进入目录数据时先展开已知父链，目录到达后仍可定位", () => {
  render(tree());
  act(() => {
    store().setOpen(database, 10, false);
    store().setOpen(database, 7, false);
    api.revealLinkedItem(7, 200);
  });
  expect(store().getOpen(database, 10)).toBe(true);
  expect(store().getOpen(database, 7)).toBe(true);
  expect(store().getOpen(database, 200)).toBe(true);

  render(tree([item(10, [7]), item(7, [61, 200]), item(61), item(200)]), 200);
  expect([...(api.revealAncestorIds ?? [])].sort((left, right) => left - right)).toEqual([7, 10]);
  expect(store().getOpen(database, 10)).toBe(true);
  expect(store().getOpen(database, 7)).toBe(true);
});

it("根目录关联只定位文档，不展开无关的已折叠目录", () => {
  render(tree());
  act(() => {
    store().setOpen(database, 10, false);
    api.revealLinkedItem(0, 99);
  });
  expect(store().getOpen(database, 99)).toBe(true);
  expect(store().getOpen(database, 10)).toBe(false);
});
