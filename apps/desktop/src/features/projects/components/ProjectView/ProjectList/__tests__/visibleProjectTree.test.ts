import { describe, expect, it } from "vitest";
import { EProjectItemType, type Project, type ProjectItem } from "@/types";
import { buildProjectTreeData } from "@/utils/projectTree";
import { visibleProjectTreeRows, retainPinnedProjectTreeRows } from "../visibleProjectTree";
import { preparedProjectTreeItem, projectTreeItem } from "../projectTreeItem";
import { countProjectTags, projectTagNodeIds } from "../projectTags";

const project: Project = {
  id: 7,
  title: "项目",
  children: [1, 2],
  createTime: 1,
  updateTime: 1,
  desc: [],
  archived: false,
  pinned: false,
};
const item = (id: number, children: number[]): ProjectItem => ({
  id,
  title: String(id),
  children,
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
});
const tree = () =>
  buildProjectTreeData(
    project,
    new Map([item(1, [3]), item(2, [3]), item(3, [])].map(value => [value.id, value]))
  );

describe("可见项目目录", () => {
  it("标签候选按可达文档去重，多处挂载与重复标签不重复计数", () => {
    const data = buildProjectTreeData(
      project,
      new Map([
        [1, { ...item(1, [3]), tags: ["阅读"], updateTime: 2 }],
        [2, item(2, [3])],
        [3, { ...item(3, []), tags: ["阅读", "阅读", "图画书"], updateTime: 5 }],
        [99, { ...item(99, []), tags: ["其他项目"], updateTime: 9 }],
      ])
    );
    expect(countProjectTags(data)).toEqual([
      { tag: "阅读", count: 2, lastUsedAt: 5 },
      { tag: "图画书", count: 1, lastUsedAt: 5 },
    ]);
  });

  it("筛选深层标签保留所有挂载的父链，隐藏无关兄弟且保留原始操作位置", () => {
    const data = buildProjectTreeData(
      project,
      new Map([
        [1, item(1, [4, 3])],
        [2, item(2, [3])],
        [3, item(3, [5])],
        [4, item(4, [])],
        [5, { ...item(5, []), tags: ["图画书"] }],
      ])
    );
    const rows = visibleProjectTreeRows(
      data,
      () => true,
      undefined,
      projectTagNodeIds(data, "图画书")
    );
    expect(rows.map(row => [row.node.item.id, row.ancestors])).toEqual([
      [1, []],
      [3, [1]],
      [5, [1, 3]],
      [2, []],
      [3, [2]],
      [5, [2, 3]],
    ]);
    const shared = rows.find(row => row.node.item.id === 3);
    if (!shared) throw new Error("缺少命中的挂载路径");
    expect(shared.node).toBe(data.itemNodeMap.get(3)?.[0]);
    expect(shared.node.path).toEqual([0, 1]);
    expect(shared.node.parentChildren).toEqual([4, 3]);
  });

  it("父文档命中不带出无标签子树，标签按完整名称匹配", () => {
    const data = buildProjectTreeData(
      project,
      new Map([
        [1, { ...item(1, [3]), tags: ["阅读"] }],
        [2, { ...item(2, []), tags: ["阅读/图画书"] }],
        [3, item(3, [])],
      ])
    );
    expect(
      visibleProjectTreeRows(data, () => true, undefined, projectTagNodeIds(data, "阅读")).map(
        row => row.node.item.id
      )
    ).toEqual([1]);
    expect(
      visibleProjectTreeRows(data, () => true, undefined, projectTagNodeIds(data, "未使用"))
    ).toEqual([]);
    expect(visibleProjectTreeRows(data, () => false).map(row => row.node.item.id)).toEqual([1, 2]);
  });

  it("折叠只移除该挂载路径的后代，其他挂载位置继续可见", () => {
    const rows = visibleProjectTreeRows(tree(), node => node.item.id === 2);
    expect(rows.map(row => row.node.item.id)).toEqual([1, 2, 3]);
    expect(rows.find(row => row.node.item.id === 3)?.ancestors).toEqual([2]);
  });
  it("同一条目的不同挂载位置保持独立身份，回顾标记位于其子树之后", () => {
    const rows = visibleProjectTreeRows(
      tree(),
      () => true,
      id => id === 1
    );
    const shared = rows.filter(row => row.node.item.id === 3);
    expect(shared[0].key).not.toBe(shared[1].key);
    expect(rows.map(row => [row.kind, row.node.item.id])).toEqual([
      ["item", 1],
      ["item", 3],
      ["review", 1],
      ["item", 2],
      ["item", 3],
    ]);
  });

  it("兄弟排序变化保留每个逻辑挂载的身份，折叠中的操作行重新展开仍是同一行", () => {
    const original = tree();
    const before = visibleProjectTreeRows(original, () => true);
    const reordered = buildProjectTreeData({ ...project, children: [2, 1] }, original.itemMap);
    const after = visibleProjectTreeRows(reordered, () => true);
    const child = before.find(row => row.node.item.id === 3 && row.ancestors[0] === 1)!;
    const reopened = after.find(row => row.node.item.id === 3 && row.ancestors[0] === 1)!;
    expect(reopened.key).toBe(child.key);
    const previous = new Map([[child.key, child]]);
    const collapsed = visibleProjectTreeRows(reordered, () => false);
    const pinned = retainPinnedProjectTreeRows(
      previous,
      collapsed,
      new Map(collapsed.map(row => [row.key, row])),
      new Set([child.key]),
      reordered.nodeMap
    );
    expect(pinned.rows.find(row => row.key === child.key)?.node).toBe(reopened.node);
    expect(pinned.hidden.has(child.key)).toBe(true);
    const restored = retainPinnedProjectTreeRows(
      pinned.retained,
      after,
      new Map(after.map(row => [row.key, row])),
      new Set([child.key]),
      reordered.nodeMap
    );
    expect(restored.rows.filter(row => row.key === child.key)).toHaveLength(1);
    expect(restored.hidden.size).toBe(0);
  });

  it("交互结束或挂载删除后释放折叠行，不累积失效正文与组件", () => {
    const data = tree();
    const row = visibleProjectTreeRows(data, () => true).find(row => row.ancestors[0] === 1)!;
    const previous = new Map([[row.key, row]]);
    const collapsed = visibleProjectTreeRows(data, () => false);
    const desired = new Map(collapsed.map(row => [row.key, row]));
    expect(
      retainPinnedProjectTreeRows(previous, collapsed, desired, new Set(), data.nodeMap).rows
    ).toBe(collapsed);
    const deleted = buildProjectTreeData({ ...project, children: [2] }, data.itemMap);
    const retained = retainPinnedProjectTreeRows(
      previous,
      collapsed,
      desired,
      new Set([row.key]),
      deleted.nodeMap
    );
    expect(retained.retained.size).toBe(0);
    expect(retained.rows.some(candidate => candidate.key === row.key)).toBe(false);
  });

  it("较新的目录标题不被正文时间戳遮住，合并标题时保留准备好的正文", () => {
    const prepared = {
      ...item(1, []),
      title: "旧标题",
      updateTime: 100,
      metadataUpdateTime: 2,
      content: [
        {
          type: "paragraph" as const,
          children: [{ type: "formatted" as const, text: "正在显示的正文" }],
        },
      ],
    };
    const metadata = projectTreeItem({ ...prepared, title: "新标题", metadataUpdateTime: 3 });
    expect(metadata.updateTime).toBe(3);
    const merged = preparedProjectTreeItem(metadata, prepared);
    expect(merged.title).toBe("新标题");
    expect(merged.content).toBe(prepared.content);
    expect(preparedProjectTreeItem({ ...metadata, title: "过期标题", updateTime: 1 }, merged)).toBe(
      merged
    );
  });
});
