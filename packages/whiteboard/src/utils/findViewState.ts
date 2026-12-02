import type Board from "../Board";
import type { BoardElement } from "../types/element";
import { BoardUtil } from "./BoardUtil";

export const FIND_VIEW_EVENT = "internal:find-view";

interface FindView {
  revision: number;
  reveals: Map<string, Set<string>>;
  source?: BoardElement[];
  children?: BoardElement[];
}

const views = new WeakMap<Board, FindView>();

export function getBoardFindViewRevision(board: Board): number {
  return views.get(board)?.revision ?? 0;
}

export function revealBoardFindView(board: Board, containerId: string, descendantId: string) {
  let view = views.get(board);
  if (!view) {
    view = { revision: 0, reveals: new Map() };
    views.set(board, view);
  }
  const targets = view.reveals.get(containerId) ?? new Set<string>();
  if (targets.has(descendantId)) return;
  targets.add(descendantId);
  view.reveals.set(containerId, targets);
  view.revision++;
  view.source = undefined;
  board.emit(FIND_VIEW_EVENT);
}

/** 只读查找展开只参与渲染，不进入文档快照、协作提交或历史。 */
export function getBoardFindViewChildren(board: Board, source = board.children): BoardElement[] {
  const view = views.get(board);
  if (!board.readonly || !view) return source;
  if (view.source === source && view.children) return view.children;
  const visit = (element: BoardElement): BoardElement => {
    const children = element.children?.map(visit);
    let next =
      children && children.some((child, index) => child !== element.children?.[index])
        ? { ...element, children }
        : element;
    for (const target of view.reveals.get(element.id) ?? []) {
      next = board.capabilityService.revealDescendant(next, target) ?? next;
    }
    return next === element ? element : board.capabilityService.layoutContainer(next);
  };
  view.source = source;
  view.children = source.map(visit);
  return view.children;
}

export function getBoardFindElement(board: Board, id: string): BoardElement | null {
  const children = getBoardFindViewChildren(board);
  if (children === board.children) return BoardUtil.getElementById(board, id);
  const visit = (nodes: BoardElement[]): BoardElement | null => {
    for (const node of nodes) {
      if (node.id === id) return node;
      const child = node.children && visit(node.children);
      if (child) return child;
    }
    return null;
  };
  return visit(children);
}
