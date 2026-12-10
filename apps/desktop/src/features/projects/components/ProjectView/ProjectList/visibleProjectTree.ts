import type { ProjectTreeData, ProjectTreeNode } from "@/utils/projectTree";

export interface VisibleProjectTreeRow {
  key: string;
  node: ProjectTreeNode;
  kind: "item" | "review";
  ancestors: readonly number[];
}

export function visibleProjectTreeRows(
  tree: ProjectTreeData,
  isOpen: (node: ProjectTreeNode) => boolean,
  hasReview: (itemId: number) => boolean = () => false,
  includedNodeIds?: ReadonlySet<string>
): VisibleProjectTreeRow[] {
  const rows: VisibleProjectTreeRow[] = [];
  const visit = (nodes: readonly ProjectTreeNode[], ancestors: readonly number[]) => {
    for (const node of nodes) {
      if (includedNodeIds && !includedNodeIds.has(node.nodeId)) continue;
      rows.push({ key: node.mountKey, node, kind: "item", ancestors });
      if (isOpen(node)) visit(node.children, [...ancestors, node.item.id]);
      if (hasReview(node.item.id)) {
        rows.push({ key: `${node.mountKey}:review`, node, kind: "review", ancestors });
      }
    }
  };
  visit(tree.nodes, []);
  return rows;
}

export function retainPinnedProjectTreeRows(
  previous: ReadonlyMap<string, VisibleProjectTreeRow>,
  rendered: VisibleProjectTreeRow[],
  desired: ReadonlyMap<string, VisibleProjectTreeRow>,
  pinned: ReadonlySet<string>,
  nodes: ReadonlyMap<string, ProjectTreeNode>
) {
  const retained = new Map<string, VisibleProjectTreeRow>();
  for (const key of pinned) {
    const row = desired.get(key) ?? previous.get(key);
    if (!row) continue;
    const candidate = nodes.get(row.node.nodeId);
    const node =
      candidate?.mountKey === row.node.mountKey
        ? candidate
        : [...nodes.values()].find(node => node.mountKey === row.node.mountKey);
    if (node) retained.set(key, node === row.node ? row : { ...row, node });
  }
  const hidden = new Set([...retained.keys()].filter(key => !desired.has(key)));
  if (!hidden.size) return { rows: rendered, retained, hidden };
  const mounted = new Set(rendered.map(row => row.key));
  const extra = [...retained.values()].filter(row => hidden.has(row.key) && !mounted.has(row.key));
  return { rows: extra.length ? [...rendered, ...extra] : rendered, retained, hidden };
}
