import {
  WHITEBOARD_EDITING_STYLE_KEYS,
  type TransferElement,
  type WhiteboardTransfer,
} from "@tau/collaboration";
import type { Board, BoardElement, Point } from "../types";
import { BoardUtil } from "./BoardUtil";
import { dropSelectedDescendants } from "./ElementEditUtil";
import { sanitizeOrthogonalWaypoints } from "./orthogonalWaypoints";

const isKnown = (board: Board, element: { id: string }) =>
  !board.document || board.document.supportsElement?.(element.id) === true;

export function getDuplicateTargets(board: Board, elements: BoardElement[]) {
  const roots = dropSelectedDescendants(board, elements);
  const ids = new Set<string>();
  const collect = (node: BoardElement) => {
    ids.add(node.id);
    node.children?.forEach(collect);
  };
  roots.forEach(collect);
  const targets = roots.filter(
    node =>
      node.type !== "arrow" ||
      !isKnown(board, node) ||
      [node.source?.bindId, node.target?.bindId].every(id => !id || ids.has(id))
  );
  BoardUtil.dfs(board, node => {
    if (
      node.type === "arrow" &&
      isKnown(board, node) &&
      !ids.has(node.id) &&
      ids.has(node.source?.bindId) &&
      ids.has(node.target?.bindId)
    )
      targets.push(node);
  });
  return targets;
}

const shiftPoint = (point: unknown, dx: number, dy: number) => {
  if (
    !point ||
    typeof point !== "object" ||
    !("x" in point) ||
    !("y" in point) ||
    typeof point.x !== "number" ||
    typeof point.y !== "number"
  )
    throw new Error("连线路径坐标无效");
  return { ...point, x: point.x + dx, y: point.y + dy };
};
const shiftPoints = (points: readonly unknown[], dx: number, dy: number) =>
  points.map(point => shiftPoint(point, dx, dy));

/** 副本平移不受原元素的拖动限制，也不修改插件返回的冻结对象。 */
export function translateDuplicateElements(
  board: Board,
  elements: BoardElement[],
  dx: number,
  dy: number
): BoardElement[] {
  const move = (node: BoardElement) => {
    if (typeof node.x === "number") node.x += dx;
    if (typeof node.y === "number") node.y += dy;
    if (node.type === "arrow" && isKnown(board, node)) {
      node.points = shiftPoints(node.points, dx, dy);
      if (node.midPoint) node.midPoint = shiftPoint(node.midPoint, dx, dy);
      if (Array.isArray(node.waypoints))
        node.waypoints = shiftPoints(sanitizeOrthogonalWaypoints(node.waypoints), dx, dy);
    }
    delete node.locked;
    if (node.style) delete node.style[WHITEBOARD_EDITING_STYLE_KEYS.locked];
    node.children?.forEach(move);
  };
  const copies = structuredClone(elements);
  copies.forEach(move);
  return copies;
}

export function shiftDuplicateTransfer(
  board: Board,
  bundle: WhiteboardTransfer,
  dx: number,
  dy: number
) {
  const move = (node: { -readonly [K in keyof TransferElement]: TransferElement[K] }) => {
    node.geometry = { ...node.geometry, x: node.geometry.x + dx, y: node.geometry.y + dy };
    const data = { ...node.data };
    if (bundle.contracts[node.contractId]?.owner === "host.whiteboard" && isKnown(board, node)) {
      delete data.locked;
      if (node.type === "arrow") {
        if (!Array.isArray(data.points)) throw new Error("连线路径无效");
        const points = shiftPoints(data.points, dx, dy);
        data.points = points;
        if (data.midPoint) data.midPoint = shiftPoint(data.midPoint, dx, dy);
        if (Array.isArray(data.waypoints))
          data.waypoints = shiftPoints(sanitizeOrthogonalWaypoints(data.waypoints), dx, dy);
        const xs = points.map(point => point.x),
          ys = points.map(point => point.y);
        node.geometry = {
          ...node.geometry,
          x: Math.min(...xs),
          y: Math.min(...ys),
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        };
      }
    }
    node.data = data;
    const style = { ...node.style };
    delete style[WHITEBOARD_EDITING_STYLE_KEYS.locked];
    node.style = style;
    node.children.forEach(move);
  };
  bundle.pages.forEach(page => page.elements.forEach(move));
}

export function getDuplicateAnchor(board: Board, elements: BoardElement[]): Point | null {
  const bounds = elements.map(element => board.getBounds(element)).filter(box => box !== null);
  if (!bounds.length) return null;
  return {
    x: Math.min(...bounds.map(box => box.minX)),
    y: Math.min(...bounds.map(box => box.minY)),
  };
}
