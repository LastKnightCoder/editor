import type { ProjectTreeData, ProjectTreeNode } from "@/utils/projectTree";
import { countTags } from "@/utils/tags";

export function countProjectTags(tree: ProjectTreeData) {
  return countTags(
    [...tree.itemNodeMap.values()].map(nodes => ({
      tags: nodes[0].item.tags ?? [],
      usedAt: nodes[0].item.updateTime,
    }))
  );
}

export function projectTagNodeIds(tree: ProjectTreeData, tag: string): ReadonlySet<string> {
  const included = new Set<string>();
  const visit = (node: ProjectTreeNode): boolean => {
    let matches = node.item.tags?.includes(tag) ?? false;
    for (const child of node.children) {
      if (visit(child)) matches = true;
    }
    if (matches) included.add(node.nodeId);
    return matches;
  };
  for (const node of tree.nodes) visit(node);
  return included;
}
