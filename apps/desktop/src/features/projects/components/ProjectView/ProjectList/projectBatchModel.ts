/**
 * 项目文档树批量选择的纯状态推导：
 * - 按最小根节点集合归并直接勾选与级联子孙（避免父子重复删除）；
 * - 选择身份使用真实挂载边；工具栏按本地目录提示风险，最终影响由主进程预演确认。
 */

import { EProjectItemType, type Project, type ProjectTreeItem } from "@/types";
import {
  isProjectRefAsset,
  projectItemPlacementKey,
} from "../../../../../../shared/project-item-removal";
import type { ProjectTreeData, ProjectTreeNode } from "@/utils/projectTree";

export interface ProjectTreeBatchAnalysis {
  /** 最小移除根节点集合（已剔除被选中祖先覆盖的后代） */
  roots: ProjectTreeNode[];
  rootNodeIds: ReadonlySet<string>;
  /** 随选中祖先连带覆盖的后代节点 id */
  inheritedNodeIds: ReadonlySet<string>;
  /** 受影响的所有树节点 id（roots ∪ inherited） */
  affectedNodeIds: ReadonlySet<string>;
  /** 每个直接选中根节点下包含的后代节点数（折叠态行尾角标用） */
  descendantCounts: ReadonlyMap<string, number>;
  /** 受影响的去重条目 id 集合 */
  affectedItemIds: ReadonlySet<number>;
  /** 仅属本项目的文档（永久删除） */
  permanentDocs: ProjectTreeItem[];
  /** 仅属本项目的非文档条目（专属白板 / 网页 / 表格等，永久删除） */
  permanentOther: ProjectTreeItem[];
  /** 跨项目共用文档（仅解除本项目挂载） */
  sharedProjectItems: ProjectTreeItem[];
  /** 在本项目其他目录仍有挂载的条目（仅移除当前挂载位置） */
  multiMountItems: ProjectTreeItem[];
  /** 关联资料库资产（PDF / 音视频 / 关联白板 / 关联卡片或文章，保留原资产） */
  refAssetItems: ProjectTreeItem[];
  /** 连带覆盖的后代数量 */
  cascadeCount: number;
  /** 本次操作是否包含不可恢复的永久删除 */
  hasPermanentDelete: boolean;
}

function collectSubtreeNodes(node: ProjectTreeNode, out: ProjectTreeNode[]): void {
  for (const child of node.children) {
    out.push(child);
    collectSubtreeNodes(child, out);
  }
}

export function projectNodeSelectionKey(node: ProjectTreeNode): string {
  return projectItemPlacementKey({
    parentId: node.isRoot ? 0 : node.parentId,
    itemId: node.item.id,
  });
}

export function analyzeProjectTreeSelection(
  treeData: ProjectTreeData,
  projectId: number,
  directNodeIds: ReadonlySet<string>
): ProjectTreeBatchAnalysis {
  const validDirect = new Set<string>();
  for (const node of treeData.nodeMap.values()) {
    if (directNodeIds.has(projectNodeSelectionKey(node))) validDirect.add(node.nodeId);
  }

  // 最小根节点：若某节点的任一祖先已被直接勾选，则由祖先覆盖，不作为独立根删除
  const roots: ProjectTreeNode[] = [];
  const rootNodeIds = new Set<string>();
  const rootEdges = new Set<string>();
  for (const nodeId of validDirect) {
    const node = treeData.nodeMap.get(nodeId);
    if (!node) continue;
    let covered = false;
    let parentNodeId = node.parentNodeId;
    while (parentNodeId) {
      if (validDirect.has(parentNodeId)) {
        covered = true;
        break;
      }
      parentNodeId = treeData.nodeMap.get(parentNodeId)?.parentNodeId;
    }
    if (!covered) {
      const edge = projectItemPlacementKey({
        parentId: node.isRoot ? 0 : node.parentId,
        itemId: node.item.id,
      });
      if (!rootEdges.has(edge)) roots.push(node);
      rootEdges.add(edge);
      rootNodeIds.add(node.nodeId);
    }
  }

  const inheritedNodeIds = new Set<string>();
  const affectedNodeIds = new Set<string>();
  const affectedNodes: ProjectTreeNode[] = [];
  const descendantCounts = new Map<string, number>();

  const projections = [...treeData.nodeMap.values()].filter(node =>
    rootEdges.has(
      projectItemPlacementKey({ parentId: node.isRoot ? 0 : node.parentId, itemId: node.item.id })
    )
  );
  for (const root of projections) {
    rootNodeIds.add(root.nodeId);
    affectedNodeIds.add(root.nodeId);
    affectedNodes.push(root);
    const descendants: ProjectTreeNode[] = [];
    collectSubtreeNodes(root, descendants);
    descendantCounts.set(root.nodeId, descendants.length);
    for (const desc of descendants) {
      inheritedNodeIds.add(desc.nodeId);
      affectedNodeIds.add(desc.nodeId);
      affectedNodes.push(desc);
    }
  }

  const affectedItemIds = new Set<number>();
  const uniqueItems: ProjectTreeItem[] = [];
  for (const node of affectedNodes) {
    if (affectedItemIds.has(node.item.id)) continue;
    affectedItemIds.add(node.item.id);
    uniqueItems.push(node.item);
  }

  const permanentDocs: ProjectTreeItem[] = [];
  const permanentOther: ProjectTreeItem[] = [];
  const sharedProjectItems: ProjectTreeItem[] = [];
  const multiMountItems: ProjectTreeItem[] = [];
  const refAssetItems: ProjectTreeItem[] = [];

  for (const item of uniqueItems) {
    const mountsInProject = treeData.itemNodeMap.get(item.id) ?? [];
    const hasSurvivingMountInProject = mountsInProject.some(
      mount => !affectedNodeIds.has(mount.nodeId)
    );
    const sourceProjects = new Set<number>([projectId]);
    for (const root of roots) {
      if (!root.isRoot) {
        for (const pid of treeData.itemMap.get(root.parentId)?.projects ?? [])
          sourceProjects.add(pid);
      }
    }
    const sharedAcrossProjects = item.projects.some(pid => !sourceProjects.has(pid));

    if (isProjectRefAsset(item)) {
      refAssetItems.push(item);
    } else if (sharedAcrossProjects) {
      sharedProjectItems.push(item);
    } else if (hasSurvivingMountInProject) {
      multiMountItems.push(item);
    } else if (item.projectItemType === EProjectItemType.Document) {
      permanentDocs.push(item);
    } else {
      permanentOther.push(item);
    }
  }

  return {
    roots,
    rootNodeIds: new Set([...rootNodeIds].filter(id => !inheritedNodeIds.has(id))),
    inheritedNodeIds,
    affectedNodeIds,
    descendantCounts,
    affectedItemIds,
    permanentDocs,
    permanentOther,
    sharedProjectItems,
    multiMountItems,
    refAssetItems,
    cascadeCount: inheritedNodeIds.size,
    hasPermanentDelete: permanentDocs.length + permanentOther.length > 0,
  };
}

/** 当前打开的文档被本次移除覆盖时，挑选最近的存活文档作为落点（无存活文档则返回 undefined） */
export function findFallbackProjectItemId(
  project: Pick<Project, "children">,
  remainingItemIds: readonly number[],
  activeItemId?: number
): number | undefined {
  if (activeItemId == null) return undefined;
  if (remainingItemIds.includes(activeItemId)) return activeItemId;
  return project.children.find(id => remainingItemIds.includes(id));
}
