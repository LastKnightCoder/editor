import { describe, expect, it } from "vitest";
import { EProjectItemType, type Project, type ProjectTreeItem } from "@/types";
import { buildProjectTreeData } from "@/utils/projectTree";
import {
  analyzeProjectTreeSelection,
  findFallbackProjectItemId,
  projectNodeSelectionKey,
} from "../projectBatchModel";

function makeItem(id: number, overrides: Partial<ProjectTreeItem> = {}): ProjectTreeItem {
  return {
    id,
    createTime: 1,
    updateTime: 1,
    title: `节点 ${id}`,
    children: [],
    parents: [],
    projects: [10],
    refType: "",
    refId: 0,
    projectItemType: EProjectItemType.Document,
    contentId: id * 100,
    whiteboardContentId: 0,
    ...overrides,
  };
}

function makeProject(children: number[]): Project {
  return {
    id: 10,
    createTime: 1,
    updateTime: 1,
    title: "测试项目",
    children,
    desc: [],
    archived: false,
    pinned: false,
  };
}

function firstNodeOf(treeData: ReturnType<typeof buildProjectTreeData>, itemId: number) {
  const node = treeData.itemNodeMap.get(itemId)?.[0];
  if (!node) throw new Error(`缺少测试节点 ${itemId}`);
  return node;
}

describe("projectBatchModel", () => {
  it("同一真实父子边的多个投影只生成一次删除", () => {
    const itemMap = new Map<number, ProjectTreeItem>([
      [1, makeItem(1, { children: [2] })],
      [2, makeItem(2, { parents: [1, 4], children: [3] })],
      [3, makeItem(3, { parents: [2] })],
      [4, makeItem(4, { children: [2] })],
    ]);
    const tree = buildProjectTreeData(makeProject([1, 4]), itemMap);
    const projections = tree.itemNodeMap.get(3) ?? [];
    expect(projections.length).toBeGreaterThan(1);
    const analysis = analyzeProjectTreeSelection(
      tree,
      10,
      new Set(projections.map(projectNodeSelectionKey))
    );
    expect(analysis.roots.map(node => [node.parentId, node.item.id])).toEqual([[2, 3]]);
  });

  it("前面的节点删除或排序改变后，按稳定挂载身份保留失败项", () => {
    const itemMap = new Map<number, ProjectTreeItem>([
      [1, makeItem(1)],
      [2, makeItem(2)],
    ]);
    const before = buildProjectTreeData(makeProject([1, 2]), itemMap);
    const failed = firstNodeOf(before, 2);
    const after = buildProjectTreeData(makeProject([2]), itemMap);
    const analysis = analyzeProjectTreeSelection(
      after,
      10,
      new Set([projectNodeSelectionKey(failed)])
    );
    expect(analysis.roots.map(node => node.item.id)).toEqual([2]);
  });

  // 回归：共用父目录的 children 是同一条边，删除其子节点会影响父目录所在的所有项目。
  it("共用父目录下没有其他入口的子文档不能归入安全桶", () => {
    const itemMap = new Map<number, ProjectTreeItem>([
      [1, makeItem(1, { children: [2], projects: [10, 20] })],
      [2, makeItem(2, { parents: [1], projects: [10, 20] })],
    ]);
    const tree = buildProjectTreeData(makeProject([1]), itemMap);
    const child = firstNodeOf(tree, 2);
    const analysis = analyzeProjectTreeSelection(
      tree,
      10,
      new Set([projectNodeSelectionKey(child)])
    );
    expect(analysis.hasPermanentDelete).toBe(true);
    expect(analysis.permanentDocs.map(item => item.id)).toEqual([2]);
  });

  it("同时勾选父节点与后代时只保留最小移除根，并准确统计连带后代数", () => {
    const itemMap = new Map<number, ProjectTreeItem>([
      [1, makeItem(1, { children: [2, 3] })],
      [2, makeItem(2, { parents: [1], children: [4] })],
      [3, makeItem(3, { parents: [1] })],
      [4, makeItem(4, { parents: [2] })],
      [5, makeItem(5)],
    ]);
    const treeData = buildProjectTreeData(makeProject([1, 5]), itemMap);
    const root1 = firstNodeOf(treeData, 1);
    const child4 = firstNodeOf(treeData, 4);

    const analysis = analyzeProjectTreeSelection(
      treeData,
      10,
      new Set([projectNodeSelectionKey(root1), projectNodeSelectionKey(child4)])
    );

    expect(analysis.roots.map(n => n.item.id)).toEqual([1]);
    expect(analysis.cascadeCount).toBe(3);
    expect(analysis.descendantCounts.get(root1.nodeId)).toBe(3);
    expect(analysis.permanentDocs.map(i => i.id)).toEqual([1, 2, 4, 3]);
    expect(analysis.hasPermanentDelete).toBe(true);
  });

  it("按所有权拆分永久删除与仅解绑：跨项目共用、库级关联资产与同项目多处挂载均不误判为永久删除", () => {
    // 节点 7 同时挂载在目录 1 与根目录 6 下；仅勾选目录 1 时，7 仍存活于目录 6
    const itemMap = new Map<number, ProjectTreeItem>([
      [1, makeItem(1, { children: [2, 3, 4, 5, 7] })],
      [2, makeItem(2, { parents: [1], projects: [10, 20] })],
      [
        3,
        makeItem(3, {
          parents: [1],
          projectItemType: EProjectItemType.Pdf,
          refType: "pdf",
          refId: 99,
        }),
      ],
      [
        4,
        makeItem(4, {
          parents: [1],
          projectItemType: EProjectItemType.Whiteboard,
          refType: "white-board",
          refId: 88,
        }),
      ],
      [5, makeItem(5, { parents: [1], projectItemType: EProjectItemType.Whiteboard, refType: "" })],
      [6, makeItem(6, { children: [7] })],
      [7, makeItem(7, { parents: [1, 6] })],
    ]);
    const treeData = buildProjectTreeData(makeProject([1, 6]), itemMap);
    const node1 = firstNodeOf(treeData, 1);

    const analysis = analyzeProjectTreeSelection(
      treeData,
      10,
      new Set([projectNodeSelectionKey(node1)])
    );

    expect(analysis.permanentDocs.map(i => i.id)).toEqual([1]);
    expect(analysis.permanentOther.map(i => i.id)).toEqual([5]);
    expect(analysis.sharedProjectItems.map(i => i.id)).toEqual([2]);
    expect(analysis.refAssetItems.map(i => i.id)).toEqual([3, 4]);
    expect(analysis.multiMountItems.map(i => i.id)).toEqual([7]);
    expect(analysis.hasPermanentDelete).toBe(true);

    // 仅勾选纯关联项时，不应触发永久删除警告
    const node3 = firstNodeOf(treeData, 3);
    const unlinkOnly = analyzeProjectTreeSelection(
      treeData,
      10,
      new Set([projectNodeSelectionKey(node3)])
    );
    expect(unlinkOnly.hasPermanentDelete).toBe(false);
    expect(unlinkOnly.refAssetItems.map(i => i.id)).toEqual([3]);
  });

  it("当前阅读文档在删除子树内时回退到存活根文档；若在项目他处仍有挂载则保持原位", () => {
    // 2 仅挂载在 1 下，删除 1 后回退到存活的 4
    expect(findFallbackProjectItemId(makeProject([4]), [3, 4], 2)).toBe(4);
    // 3 仍在 4 下挂载，保持 3 不跳转
    expect(findFallbackProjectItemId(makeProject([4]), [3, 4], 3)).toBe(3);
    expect(findFallbackProjectItemId(makeProject([]), [], 2)).toBeUndefined();
  });
});
