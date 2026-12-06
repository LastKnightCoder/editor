import type Board from "../../Board";
import { isEqual } from "lodash";
import type { BoardElement, Operation } from "../../types";
import { SnapBehavior } from "../../types/capabilities";
import { BoardUtil, PathUtil, isLockedOnBoard } from "../../utils";
import {
  buildCoMovedArrowWaypointOps,
  collectCoMovedArrowSnapshots,
  type CoMovedArrowSnapshot,
} from "../../utils/orthogonalWaypoints";
import { ContinuousArrowMoveState } from "./ContinuousArrowMoveState";

let nextKeyboardGesture = 0;

/**
 * 键盘方向键连续移动选中元素（原 MovePlugin 的键盘部分）。
 * 存在选中元素时按方向键进入（分界由 InteractionManager 单点裁决）。
 */
export class KeyboardMoveState extends ContinuousArrowMoveState {
  readonly name = "keyboard-move";
  private origins = new Map<string, BoardElement>();
  private arrows = new Map<string, CoMovedArrowSnapshot>();
  private committed = false;
  private readonly group = `keyboard-move:${++nextKeyboardGesture}`;

  protected navigate(board: Board, offsetX: number, offsetY: number): boolean {
    if (!board.captureSubmission()()) {
      board.interactions.cancel();
      return false;
    }
    return this.moveSelectedElementsByOffset(board, offsetX, offsetY);
  }

  protected onMoveEnd(board: Board): void {
    const operations = this.historyOperations(board, false);
    if (board.document) {
      if (!operations.length) board.document.endGesture(false);
    } else board.recordHistory(operations, this.group);
    this.committed = true;
    board.emit("element:move-end");
  }

  onExit(board?: Board) {
    super.onExit();
    if (board && !board.document && !this.committed)
      board.apply(this.historyOperations(board, true), false);
  }

  private historyOperations(board: Board, reverse: boolean): Operation[] {
    const operations: Operation[] = [];
    for (const origin of this.origins.values()) {
      const current = BoardUtil.getElementById(board, origin.id);
      const path = current && PathUtil.getPathByElement(board, current);
      if (!current || !path) continue;
      operations.push(
        ...board.capabilityService.buildElementMoveOps(
          reverse ? current : origin,
          reverse ? origin : current,
          path
        )
      );
    }
    for (const origin of this.arrows.values()) {
      const current = BoardUtil.getElementById(board, origin.id);
      const path = current && PathUtil.getPathByElement(board, current);
      if (!current || !path) continue;
      if (isEqual(current.points, origin.points) && isEqual(current.waypoints, origin.waypoints))
        continue;
      operations.push({
        type: "set_node",
        path,
        properties: {
          points: reverse ? current.points : origin.points,
          waypoints: reverse ? current.waypoints : origin.waypoints,
        },
        newProperties: {
          points: reverse ? origin.points : current.points,
          waypoints: reverse ? origin.waypoints : current.waypoints,
        },
      });
    }
    return operations;
  }

  // 执行元素移动 - 为键盘方向键移动服务
  private moveSelectedElementsByOffset(board: Board, offsetX: number, offsetY: number) {
    const selectedElements = board.selection.selectedElements;
    // 锁定元素不随方向键移动，但留在选区里
    const movable = selectedElements.filter(element => {
      const parent = BoardUtil.getParent(board, element);
      return (
        !isLockedOnBoard(board, element) &&
        !(parent && board.capabilityService.hasOrderedChildren(parent))
      );
    });
    if (movable.length === 0) return false;

    const capService = board.capabilityService;
    const operations: Operation[] = [];
    const movedElements: BoardElement[] = [];
    const movedOrigins: BoardElement[] = [];

    movable.forEach(element => {
      // 使用 board.moveElement 方法获取移动后的元素位置
      const movedElement = board.moveElement(element, offsetX, offsetY);
      if (movedElement) {
        const path = PathUtil.getPathByElement(board, movedElement);
        if (path) {
          // 子树元素生成整树平移 ops，普通元素只 patch 变化字段（能力判定在 service 内）
          operations.push(...capService.buildElementMoveOps(element, movedElement, path));
          movedElements.push(movedElement);
          movedOrigins.push(element);

          // 对于 RootOnly 吸附类型的元素（如 mind-node 根），
          // 子树成员也要进入 movedElements（用于选区同步）
          const snapCap = capService.getSnapCapability(movedElement.type);
          if (snapCap.behavior === SnapBehavior.RootOnly && snapCap.isRoot?.(movedElement)) {
            movedElements.push(...capService.collectMoveSubtree(movedElement).slice(1));
          }
        }
      }
    });

    if (movedOrigins.length > 0) {
      const coMovedSnapshots = collectCoMovedArrowSnapshots(board, movedOrigins);
      for (const origin of movedOrigins)
        if (!this.origins.has(origin.id)) this.origins.set(origin.id, origin);
      for (const arrow of coMovedSnapshots)
        if (!this.arrows.has(arrow.id)) this.arrows.set(arrow.id, arrow);
      operations.push(...buildCoMovedArrowWaypointOps(board, coMovedSnapshots, offsetX, offsetY));
    }

    if (operations.length > 0) {
      // 应用操作更新元素
      board.apply(operations, false);

      // 更新selection中的选中元素，确保使用最新位置
      board.apply(
        {
          type: "set_selection",
          properties: board.selection,
          newProperties: {
            selectArea: board.selection.selectArea,
            selectedElements: [
              ...selectedElements.filter(element => isLockedOnBoard(board, element)),
              ...movedElements,
            ],
          },
        },
        false
      );

      board.emit("element:move", movedElements);
      return true;
    }

    return false;
  }
}
