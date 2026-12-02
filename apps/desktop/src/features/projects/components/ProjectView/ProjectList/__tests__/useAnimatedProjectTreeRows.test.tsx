import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EProjectItemType, type Project, type ProjectItem } from "@/types";
import { buildProjectTreeData } from "@/utils/projectTree";
import { visibleProjectTreeRows, type VisibleProjectTreeRow } from "../visibleProjectTree";
import { useAnimatedProjectTreeRows } from "../useAnimatedProjectTreeRows";

const project: Project = {
  id: 7,
  title: "项目",
  children: [1],
  createTime: 1,
  updateTime: 1,
  desc: [],
  archived: false,
  pinned: false,
};
const items: ProjectItem[] = [1, 2].map(id => ({
  id,
  title: `文档 ${id}`,
  children: id === 1 ? [2] : [],
  parents: [],
  projects: [7],
  content: [],
  contentId: id,
  createTime: 1,
  updateTime: 1,
  count: 0,
  refType: "",
  refId: 0,
  whiteboardContentId: 0,
  projectItemType: EProjectItemType.Document,
}));
const tree = buildProjectTreeData(project, new Map(items.map(item => [item.id, item])));
const open = visibleProjectTreeRows(tree, () => true);
const closed = visibleProjectTreeRows(tree, () => false);
const elements = { current: new Map<string, HTMLElement>() };
const viewport = { current: document.createElement("div") };
let api: ReturnType<typeof useAnimatedProjectTreeRows>;
let host: HTMLDivElement;
let root: Root;
function Probe({ rows }: { rows: VisibleProjectTreeRow[] }) {
  api = useAnimatedProjectTreeRows(rows, elements, viewport);
  return null;
}
const render = async (rows: VisibleProjectTreeRow[]) => {
  await act(async () => root.render(<Probe rows={rows} />));
};
beforeEach(() => {
  vi.useFakeTimers();
  elements.current = new Map(open.map(row => [row.key, document.createElement("div")]));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("折叠期间保留已挂载的后代，到退场结束再释放", async () => {
  await render(open);
  await render(closed);
  expect(api.rows.map(row => row.node.item.id)).toEqual([1, 2]);
  expect(api.collapsed(open[1].key)).toBe(true);
  await act(async () => api.finish(open[1].key));
  expect(api.rows.map(row => row.node.item.id)).toEqual([1]);
});

it("折叠尚未完成时重新展开，旧清理回调不会删掉恢复的行", async () => {
  await render(open);
  await render(closed);
  await act(async () => vi.advanceTimersByTime(50));
  await render(open);
  await act(async () => vi.advanceTimersByTime(500));
  expect(api.rows.map(row => row.node.item.id)).toEqual([1, 2]);
  expect(api.collapsed(open[1].key)).toBe(false);
});

it("首次异步加载直接显示首屏，不以零高度动画引发全量挂载", async () => {
  await render([]);
  await render(open);
  expect(api.entering.size).toBe(0);
  expect(api.rows.every(row => !api.collapsed(row.key))).toBe(true);
});
