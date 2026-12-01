import type { Board, BoardElement, Point, Operation } from "../types";
import { BoardUtil } from "./BoardUtil";
import { PathUtil } from "./PathUtil";

export interface ElementDropDestination {
  containerId: string;
  index: number;
  elementIds: readonly string[];
}

/** 与拖动收纳相同：可见容器从内向外判定，运动中的子树不作为落点。 */
export function getElementDropDestinations(
  board: Board,
  elements: BoardElement[],
  point: Point
): ElementDropDestination[] {
  const cap = board.capabilityService;
  const excluded = new Set<string>();
  const collect = (node: BoardElement) => {
    excluded.add(node.id);
    node.children?.forEach(collect);
  };
  elements.forEach(collect);
  const containers: BoardElement[] = [];
  const visit = (nodes: BoardElement[]) =>
    nodes.forEach(node => {
      if (cap.getContainmentCapability(node.type).isElementInContainer) containers.push(node);
      visit(cap.getVisibleChildren(node, node.children ?? []));
    });
  visit(board.children);
  const ordered = containers.reverse();
  const destinations = new Map<string, ElementDropDestination>();
  for (const element of elements) {
    const container = ordered.find(
      node =>
        !excluded.has(node.id) &&
        cap.canBeContained(element) &&
        cap.canContain(node, element) &&
        cap.isElementInContainer(node, element, point)
    );
    if (!container) continue;
    const previous = destinations.get(container.id);
    destinations.set(container.id, {
      containerId: container.id,
      index: cap.getDropIndex(container, point.y),
      elementIds: [...(previous?.elementIds ?? []), element.id],
    });
  }
  return [...destinations.values()];
}

/** 值模式的插入与容器排版一次提交，避免副本和收纳分成两步撤销。 */
export function buildCopyInsertion(
  board: Board,
  copies: BoardElement[],
  destinations: readonly ElementDropDestination[] = []
): Operation[] {
  const operations: Operation[] = [];
  const placed = new Set<string>();
  for (const destination of destinations) {
    const container = BoardUtil.getElementById(board, destination.containerId);
    const path = container && PathUtil.getPathByElement(board, container);
    if (!container || !path) throw new Error("副本落点已失效");
    const contained = copies.filter(
      copy =>
        destination.elementIds.includes(copy.id) &&
        board.capabilityService.canBeContained(copy) &&
        board.capabilityService.canContain(container, copy)
    );
    if (!contained.length) continue;
    contained.forEach(copy => placed.add(copy.id));
    const children = [...(container.children ?? [])];
    children.splice(Math.min(destination.index, children.length), 0, ...contained);
    const next = board.capabilityService.layoutContainer({ ...container, children });
    operations.push(...BoardUtil.diffNode(container, next, path));
  }
  const outside = copies.filter(copy => !placed.has(copy.id));
  outside.forEach((node, index) =>
    operations.push({ type: "insert_node", path: [board.children.length + index], node })
  );
  return operations;
}
