import { allowsElementInteraction } from "../../constants/tools";
import type Board from "../../Board";
import { BoardElement, Operation } from "../../types";
import {
  BoardUtil,
  PointUtil,
  PathUtil,
  isValid,
  expandSelectionByGroup,
  isPointInAnySelectedGroupBounds,
  isLockedOnBoard,
} from "../../utils";
import { getElementDropDestinations } from "../../utils/ElementDropUtil";
import {
  buildCoMovedArrowWaypointOps,
  collectCoMovedArrowSnapshots,
  type CoMovedArrowSnapshot,
} from "../../utils/orthogonalWaypoints";
import type { InteractionState } from "../InteractionState";
import { hasSnapBounds, unionBounds } from "../../utils/snap/SnapGeometry";

/**
 * 元素拖拽状态（原 MovePlugin 的指针手势部分）。
 * 由 InteractionManager 在 pointerdown 广播未被插件中断后裁决进入，
 * pointerup 提交移动（含容器拖入/拖出）后销毁。
 */
export class DraggingState implements InteractionState {
  readonly name = "dragging";
  isFinished = false;

  private moveElements: BoardElement[] | null = null;
  private coMovedArrows: CoMovedArrowSnapshot[] = [];
  private startPoint: { x: number; y: number } | null = null;
  private isHitSelected = false;
  private isMoved = false;
  private frameTarget?: { id: string; x: number; y: number };
  private frameTimer?: ReturnType<typeof setTimeout>;
  private frameEnded = false;
  /** 按下时按着 Alt：松手时原元素回到原位，在落点放副本 */
  private dropAsCopy = false;

  private constructor() {}

  /**
   * pointerdown 仲裁（原 MovePlugin.onPointerDown）。
   * 返回 null 表示本次按下不属于拖拽手势（未命中、多选点击、创建模式等）。
   */
  static tryStart(board: Board, e: PointerEvent): DraggingState | null {
    if (
      e.button !== 0 ||
      !allowsElementInteraction(board.activeTool) ||
      board.presentationManager.isPresentationMode
    ) {
      return null;
    }

    const startPoint = PointUtil.screenToViewPort(board, e.clientX, e.clientY);
    if (!startPoint) return null;

    const selectedElements = expandSelectionByGroup(board, board.selection.selectedElements);
    const rawHits = BoardUtil.getHitElements(board, startPoint.x, startPoint.y);
    // 最上层是锁定元素时按空白处处理：不拖动，交给框选
    const topHit = rawHits[rawHits.length - 1];
    const hitElements = topHit && isLockedOnBoard(board, topHit) ? [] : rawHits;
    const isHitSelectedElement = hitElements.some(element =>
      selectedElements.find(selectedElement => selectedElement.id === element.id)
    );
    const isHitSelectedGroupBounds =
      !board.enteredGroupId &&
      !topHit &&
      hitElements.length === 0 &&
      selectedElements.length > 0 &&
      isPointInAnySelectedGroupBounds(board, selectedElements, startPoint.x, startPoint.y);
    const isHitSelected = isHitSelectedElement || isHitSelectedGroupBounds;
    // 如果有选中元素，并且点击到其中之一，则移动所有选中的元素，
    // 否则没有选中元素，但是有点击到元素，则移动选中的元素，
    //    经过广度优先遍历，选最后一个是最上面的
    // 否则没有选中元素，也没有点击到元素，则不移动任何元素
    // 注意：需要获取最新的元素状态（因为可能被 relayout 更新了位置）
    let moveElements: BoardElement[] | null;
    if (selectedElements.length > 0 && isHitSelected) {
      moveElements = selectedElements.map(el => BoardUtil.getElementById(board, el.id) || el);
    } else if (hitElements.length > 0) {
      const hitElement = hitElements[hitElements.length - 1];
      const candidates = expandSelectionByGroup(board, [hitElement]);
      moveElements = candidates.map(
        element => BoardUtil.getElementById(board, element.id) || element
      );
    } else {
      moveElements = null;
    }

    // 锁定元素不随拖动移动
    moveElements = moveElements?.filter(element => !isLockedOnBoard(board, element)) ?? null;

    // ctrl/meta 点击交给点选逻辑处理多选，不开启拖拽
    const isMultiSelect = e.ctrlKey || e.metaKey;
    if (!moveElements?.length || isMultiSelect) return null;

    // 找到所有的容器元素（如 frame/column），如果移动集合包含容器的子元素，
    // 把这些子元素从 moveElements 中移除（它们随容器整体移动）
    if (moveElements.length > 1) {
      const capService = board.capabilityService;
      const containers = moveElements.filter(el => capService.shouldMoveWithChildren(el));
      containers.forEach(container => {
        const memberIds = new Set(
          capService.collectMoveSubtree(container).map(member => member.id)
        );
        moveElements =
          moveElements?.filter(el => el.id === container.id || !memberIds.has(el.id)) || null;
      });
      if (!moveElements) return null;
    }

    const state = new DraggingState();
    state.moveElements = moveElements;
    state.coMovedArrows = collectCoMovedArrowSnapshots(board, moveElements);
    state.startPoint = startPoint;
    state.isHitSelected = isHitSelected || Boolean(board.enteredGroupId);
    state.dropAsCopy = e.altKey;

    if (!isEditableEventTarget(e.target)) {
      e.preventDefault();
      window.getSelection?.()?.removeAllRanges();
    }
    // 拖拽期间隐藏选中态，pointerup 时恢复（点选恢复由选择逻辑负责）
    board.apply(
      {
        type: "set_selection",
        preserveEnteredGroup: true,
        properties: board.selection,
        newProperties: {
          selectedElements: [],
        },
      },
      false
    );
    if (moveElements.length === 1 && moveElements[0].type === "frame") {
      board.framePresentation.begin(moveElements[0]);
      if (board.framePresentation.isMoving())
        board.framePresentation.setFlush(() => state.flushFrame(board));
    }
    return state;
  }

  // 这里需要处理吸附后元素位置问题
  private getUpdatedInfo(e: PointerEvent, board: Board): { movedElements: BoardElement[] } {
    let movedElements: BoardElement[] = [];
    const moveElements = this.moveElements,
      startPoint = this.startPoint;

    if (!moveElements || !startPoint) {
      board.snap.end();
      return {
        movedElements,
      };
    }

    const endPoint = PointUtil.screenToViewPort(board, e.clientX, e.clientY);
    if (!endPoint) {
      board.snap.end();
      return {
        movedElements,
      };
    }

    const rawOffsetX = endPoint.x - startPoint.x;
    const rawOffsetY = endPoint.y - startPoint.y;
    const moveAll = (dx: number, dy: number) =>
      moveElements.map(element => board.moveElement(element, dx, dy)).filter(isValid);

    movedElements = moveAll(rawOffsetX, rawOffsetY);

    // 以参与吸附元素的并集包围盒求一次偏移，再整体回放到全部运动元素，保证选区内相对位置不变
    const capService = board.capabilityService;
    const snapBounds = unionBounds(
      movedElements
        .filter(
          me => capService.shouldElementSnap(me) && capService.shouldParticipateInRefLines(me)
        )
        .filter(hasSnapBounds)
        .map(element => {
          const bounds = board.getRotation(element) ? board.getBounds(element) : null;
          return bounds
            ? {
                x: bounds.minX,
                y: bounds.minY,
                width: bounds.maxX - bounds.minX,
                height: bounds.maxY - bounds.minY,
              }
            : element;
        })
    );
    if (!snapBounds) {
      board.snap.end();
      return { movedElements };
    }

    // 拖动中按住 ⌘ / Ctrl 临时关闭吸附
    const { dx, dy } = board.snap.move({
      elements: moveElements,
      bounds: snapBounds,
      enabled: !(e.metaKey || e.ctrlKey),
    });
    if (dx !== 0 || dy !== 0) {
      movedElements = moveAll(rawOffsetX + dx, rawOffsetY + dy);
    }

    return {
      movedElements,
    };
  }

  /** 遍历可见容器，内层优先；折叠内容不参与拖放。 */
  private getDragContainers(board: Board): BoardElement[] {
    const capService = board.capabilityService;
    const containers: BoardElement[] = [];
    const visit = (elements: BoardElement[]) => {
      for (const element of elements) {
        const caps = capService.getContainmentCapability(element.type);
        if (typeof caps.isElementInContainer === "function") containers.push(element);
        visit(capService.getVisibleChildren(element, element.children ?? []));
      }
    };
    visit(board.children);
    return containers.reverse();
  }

  /**
   * 获取参与拖入/拖出判定的容器：排除正随拖动集合移动的容器自身。
   * 运动中的容器与鼠标的相对位置恒定（如全选拖动时从 Column 内部按下），
   * "鼠标在容器内"是拖动集合自身造成的伪状态，会把集合外的元素误判为拖入。
   */
  private getDropTargetContainers(board: Board, movedElements: BoardElement[]): BoardElement[] {
    const movingIds = new Set(
      movedElements.flatMap(element => {
        const ids: string[] = [];
        const visit = (node: BoardElement) => {
          ids.push(node.id);
          node.children?.forEach(visit);
        };
        visit(element);
        return ids;
      })
    );
    return this.getDragContainers(board).filter(container => !movingIds.has(container.id));
  }

  /**
   * 找到管理该元素布局的有序容器（如 Column）：拖拽中子元素的位置更新
   * 转交容器反馈，不直接提交位置。
   */
  private findManagedChildContainer(board: Board, element: BoardElement): BoardElement | null {
    const parent = BoardUtil.getParent(board, element);
    return parent && board.capabilityService.hasOrderedChildren(parent) ? parent : null;
  }

  private framePosition(event: PointerEvent, board: Board) {
    const root = this.moveElements?.[0];
    if (
      !root ||
      this.moveElements?.length !== 1 ||
      root.type !== "frame" ||
      !this.startPoint ||
      !board.framePresentation.isMoving()
    )
      return;
    const point = PointUtil.screenToViewPort(board, event.clientX, event.clientY);
    if (!point) return;
    const x = root.x + point.x - this.startPoint.x,
      y = root.y + point.y - this.startPoint.y;
    const snap = board.snap.move({
      elements: this.moveElements,
      bounds: { x, y, width: root.width, height: root.height },
      enabled: !(event.metaKey || event.ctrlKey),
    });
    return { id: root.id, x: x + snap.dx, y: y + snap.dy };
  }

  private flushFrame(board: Board) {
    if (this.frameTimer !== undefined) clearTimeout(this.frameTimer);
    this.frameTimer = undefined;
    const target = this.frameTarget;
    this.frameTarget = undefined;
    if (!target || this.frameEnded || !board.framePresentation.isMoving()) return;
    if (!board.captureSubmission()()) {
      board.interactions.cancel();
      return;
    }
    const node = board.document?.previewFramePosition?.(target.id, target.x, target.y);
    if (node && !this.frameEnded) board.emit("element:move", [node]);
  }

  onPointerMove(e: PointerEvent, board: Board) {
    if (!this.moveElements || !this.startPoint || board.presentationManager.isPresentationMode)
      return;
    if (!isEditableEventTarget(e.target)) {
      e.preventDefault();
      window.getSelection?.()?.removeAllRanges();
    }
    const endPoint = PointUtil.screenToViewPort(board, e.clientX, e.clientY);
    if (!endPoint) return;
    const offsetX = endPoint.x - this.startPoint.x;
    const offsetY = endPoint.y - this.startPoint.y;

    if (!this.isMoved) {
      const diffL = Math.hypot(offsetX, offsetY);
      if (diffL > 5) {
        this.isMoved = true;
      }
    }
    if (!this.isMoved) return;

    const frame = this.framePosition(e, board);
    if (frame) {
      this.frameTarget = frame;
      board.framePresentation.move(frame.x, frame.y);
      if (this.frameTarget && this.frameTimer === undefined)
        this.frameTimer = setTimeout(() => {
          try {
            this.flushFrame(board);
          } catch (error) {
            board.interactions.cancel();
            console.error("画框位移预览失败", error);
          }
        }, 50);
      return;
    }
    const operations: Operation[] = [];

    const { movedElements } = this.getUpdatedInfo(e, board);
    const capService = board.capabilityService;

    // 收集需要更新拖拽反馈的有序容器（如 Column 的拖拽位置指示）
    const childDragUpdates = new Map<
      string,
      {
        container: BoardElement;
        childId: string;
        position: { x: number; y: number };
      }
    >();

    movedElements.forEach(movedElement => {
      const element = this.moveElements?.find(element => element.id === movedElement.id);
      const path = PathUtil.getPathByElement(board, movedElement);
      if (!path || !element) return;

      // 有序容器的子元素：更新容器的拖拽反馈而不是元素位置
      const managedContainer = this.findManagedChildContainer(board, movedElement);
      if (managedContainer) {
        childDragUpdates.set(managedContainer.id, {
          container: managedContainer,
          childId: movedElement.id,
          position: { x: movedElement.x, y: movedElement.y },
        });
        return;
      }

      let current: BoardElement | null = null;
      try {
        current = PathUtil.getElementByPath(board, path);
      } catch {
        current = null;
      }
      if (!current) return;
      // 子树元素生成整树平移 ops，普通元素只 patch 变化字段（能力判定在 service 内）
      operations.push(...capService.buildElementMoveOps(current, movedElement, path));
    });

    // 更新有序容器的子元素拖拽反馈
    childDragUpdates.forEach(({ container, childId, position }) => {
      operations.push(...capService.buildChildDragFeedbackOps(container, childId, position));
    });

    if (operations.length > 0) {
      board.apply(operations, false);
    }

    // 统一容器拖拽检测（Frame 和 Column）
    // 传递鼠标位置用于判断是否进入容器
    const pointerPosition = PointUtil.screenToViewPort(board, e.clientX, e.clientY);
    this.updateContainerDragPreviewState(board, movedElements, pointerPosition ?? undefined);

    board.emit("element:move", movedElements);
  }

  onKeyDown(event: KeyboardEvent, board: Board): boolean {
    if (event.key !== "Escape") return false;
    event.preventDefault();
    board.interactions.cancel();
    return true;
  }

  onExit(board: Board): void {
    this.frameEnded = true;
    if (this.frameTimer !== undefined) clearTimeout(this.frameTimer);
    this.frameTimer = undefined;
    this.frameTarget = undefined;
    board.framePresentation.setFlush(undefined);
    board.framePresentation.end();
    if (!this.isFinished) {
      if (!board.document) {
        const restore: Operation[] = [];
        for (const origin of this.moveElements ?? []) {
          const current = BoardUtil.getElementById(board, origin.id);
          const path = current && PathUtil.getPathByElement(board, current);
          if (current && path)
            restore.push(...board.capabilityService.buildElementMoveOps(current, origin, path));
        }
        if (restore.length) board.apply(restore, false);
      }
      this.clearAllContainerDragState(board);
    }
  }

  /**
   * Alt 拖出副本：先取消本次拖动让原元素回到原位，再按落点位移创建副本，整次一步撤销。
   * 文档模式的创建副本是异步导入，不能在拖动中途生成，所以拖动时预览的是原元素。
   */
  private dropCopy(e: PointerEvent, board: Board) {
    const origins = this.moveElements ?? [];
    const root = origins[0];
    const frame = this.framePosition(e, board);
    const moved = frame ? null : this.getUpdatedInfo(e, board).movedElements;
    const target = frame ?? moved?.find(element => element.id === root?.id);
    const point = PointUtil.screenToViewPort(board, e.clientX, e.clientY);
    const destinations = point && moved ? getElementDropDestinations(board, moved, point) : [];
    const dx = root && target ? target.x - root.x : 0,
      dy = root && target ? target.y - root.y : 0;
    if (!board.document) {
      // 值模式的拖动预览不进历史，取消时手动把原元素放回
      const revert: Operation[] = [];
      origins.forEach(origin => {
        const current = BoardUtil.getElementById(board, origin.id);
        const path = current && PathUtil.getPathByElement(board, current);
        if (current && path)
          revert.push(...board.capabilityService.buildElementMoveOps(current, origin, path));
      });
      if (revert.length) board.apply(revert, false);
    }
    this.clearAllContainerDragState(board);
    board.snap.end();
    board.emit("element:move-end");
    board.interactions.cancel();
    if (!dx && !dy) return;
    void board.extensions
      ?.execute("tau.clipboard.duplicate", {
        elementIds: origins.map(element => element.id),
        offset: [dx, dy],
        destinations,
      })
      .catch(() => {});
  }

  /** 拖拽手势在 pointerup 后必然结束 */
  onPointerUp(e: PointerEvent, board: Board) {
    try {
      this.handlePointerUp(e, board);
    } finally {
      this.isFinished = true;
    }
  }

  private handlePointerUp(e: PointerEvent, board: Board) {
    const endPoint = PointUtil.screenToViewPort(board, e.clientX, e.clientY);
    if (
      !endPoint ||
      !this.startPoint ||
      !this.moveElements ||
      board.presentationManager.isPresentationMode
    ) {
      board.emit("element:move-end");
      return;
    }

    if (!this.isMoved) {
      // 如果没有移动，也要清除参考线
      board.snap.end();
      board.emit("element:move-end");
      return;
    }

    if (this.dropAsCopy) {
      this.dropCopy(e, board);
      return;
    }

    const frame = this.framePosition(e, board);
    if (frame) {
      const originFrame = this.moveElements[0];
      this.frameTarget = frame;
      board.framePresentation.move(frame.x, frame.y);
      this.flushFrame(board);
      board.document?.flushFramePosition?.();
      board.framePresentation.end();
      const coMovedOps = originFrame
        ? buildCoMovedArrowWaypointOps(
            board,
            this.coMovedArrows,
            frame.x - originFrame.x,
            frame.y - originFrame.y
          )
        : [];
      if (coMovedOps.length > 0) {
        board.apply(coMovedOps, true);
      }
      if (this.isHitSelected) {
        const node = BoardUtil.getElementById(board, frame.id);
        board.apply(
          {
            type: "set_selection",
            properties: board.selection,
            newProperties: { selectedElements: node ? [node] : [] },
          },
          false
        );
      }
      board.snap.end();
      board.emit("element:move-end");
      return;
    }
    const { movedElements } = this.getUpdatedInfo(e, board);
    const capService = board.capabilityService;

    // 先把移动本身写入 history（使用拖拽开始时的快照作为 oldProps），
    // 这样即便拖拽过程中是 apply(..., false)，Undo 也能还原位置。
    const commitOps: Operation[] = [];

    movedElements.forEach(movedElement => {
      const originElement = this.moveElements?.find(el => el.id === movedElement.id);
      const path = PathUtil.getPathByElement(board, movedElement);
      if (!path || !originElement) return;

      // 有序容器的子元素在拖拽中不直接更新位置，
      // 交给容器移动/relayout 处理，因此这里跳过
      if (this.findManagedChildContainer(board, movedElement)) return;

      // 子树元素生成整树平移 ops，普通元素只 patch 变化字段（能力判定在 service 内）
      commitOps.push(...capService.buildElementMoveOps(originElement, movedElement, path));
    });

    if (commitOps.length > 0) {
      board.apply(commitOps, true);
    }

    // 统一容器拖拽检测（Frame 和 Column）- 执行实际移动
    // 注意：这是同步调用，异步的高度测量会在内部处理
    // 传递鼠标位置用于判断是否进入容器
    const rigidIds = this.commitContainerDragMove(board, movedElements, endPoint);
    const reference = movedElements.find(
      node => node.type !== "arrow" && typeof node.x === "number" && typeof node.y === "number"
    );
    const origin = reference && this.moveElements.find(node => node.id === reference.id);
    if (reference && origin) {
      const snapshots = this.coMovedArrows.filter(snapshot => {
        const arrow = BoardUtil.getElementById(board, snapshot.id);
        return arrow && rigidIds.has(arrow.source?.bindId) && rigidIds.has(arrow.target?.bindId);
      });
      const waypointOps = buildCoMovedArrowWaypointOps(
        board,
        snapshots,
        reference.x - origin.x,
        reference.y - origin.y
      );
      if (waypointOps.length) board.apply(waypointOps, true);
    }

    const operations: Operation[] = [];

    if (this.isHitSelected) {
      operations.push({
        type: "set_selection",
        properties: board.selection,
        newProperties: {
          selectedElements: movedElements
            .map(me => {
              const path = PathUtil.getPathByElement(board, me);
              if (!path) return;
              const newestMe = PathUtil.getElementByPath(board, path);
              if (!newestMe) return;
              // 使用 movedElement 的位置，因为 newestMe 是操作应用前的状态
              return {
                ...newestMe,
                x: me.x,
                y: me.y,
              };
            })
            .filter(isValid),
        },
      });
    }

    // 确保清除参考线
    board.snap.end();

    if (operations.length > 0) {
      // selection 等 UI 状态不应进入 history
      board.apply(operations, false);
    }

    board.emit("element:move-end");
  }

  /**
   * 放下时提交容器结构移动（move_node）
   * 用于 onPointerUp 中立即执行容器移动。
   */
  private commitContainerDragMove(
    board: Board,
    movedElements: BoardElement[],
    pointerPosition?: { x: number; y: number }
  ): Set<string> {
    const rigidIds = new Set<string>();
    const collectRigid = (node: BoardElement) => {
      rigidIds.add(node.id);
      node.children?.forEach(collectRigid);
    };
    if (!movedElements || movedElements.length === 0) return rigidIds;

    const capService = board.capabilityService;

    // 使用能力检测获取所有容器元素（Frame/Column 等），排除随拖动集合移动的容器
    const containers = this.getDropTargetContainers(board, movedElements);
    if (containers.length === 0) {
      movedElements.forEach(collectRigid);
      this.clearAllContainerDragState(board);
      return rigidIds;
    }

    const moveInfos: Array<{
      element: BoardElement;
      currentContainer: BoardElement | null;
      targetContainer: BoardElement | null;
    }> = [];

    // 批量收集所有元素的移动信息
    movedElements.forEach(element => {
      // 使用能力检测：跳过不能被包含的元素
      const canBeContained = capService.canBeContained(element);

      if (!canBeContained) return;

      let targetContainer: BoardElement | null = null;
      let currentContainer: BoardElement | null = null;

      // 使用能力检测：找到元素当前所在的容器
      for (const container of containers) {
        const parent = BoardUtil.getParent(board, element);
        if (parent?.id === container.id) {
          currentContainer = container;
          break;
        }
      }

      // 优化：如果容器已有激活的拖拽悬停反馈，优先信任该状态
      // 避免在 pointerup 时重新计算导致性能问题
      for (const container of containers) {
        if (
          capService.isDropFeedbackActive(container) &&
          capService.canContain(container, element) &&
          capService.isElementInContainer(container, element, pointerPosition)
        ) {
          targetContainer = container;
          break;
        }
      }

      // 如果没有找到有拖拽状态的容器，才进行完整判断
      if (!targetContainer) {
        for (const container of containers) {
          const isInContainer = capService.isElementInContainer(
            container,
            element,
            pointerPosition
          );
          if (isInContainer && capService.canContain(container, element)) {
            targetContainer = container;
            break;
          }
        }
      }

      moveInfos.push({
        element,
        currentContainer,
        targetContainer,
      });
    });

    // 有序布局内的重排和落入不构成刚性平移；拖出到自由布局则保留本次落点位移。
    for (const moved of movedElements) {
      const info = moveInfos.find(item => item.element.id === moved.id);
      if (info?.targetContainer && capService.hasOrderedChildren(info.targetContainer)) continue;
      collectRigid(moved);
    }

    // 按容器分组计算最终状态
    // 收集需要移动的元素信息
    const elementsToMove: Array<{
      element: BoardElement;
      currentContainer: BoardElement | null;
      targetContainer: BoardElement | null;
    }> = [];

    // 收集同一有序容器内重排序的操作
    const reorderOperations: Operation[] = [];

    moveInfos.forEach(({ element, currentContainer, targetContainer }) => {
      const isSameContainer =
        currentContainer && targetContainer && currentContainer.id === targetContainer.id;

      // 场景1：同一有序容器（如 Column）内重排序
      if (isSameContainer && capService.hasOrderedChildren(currentContainer)) {
        const oldPath = PathUtil.getPathByElement(board, element);
        if (!oldPath || !pointerPosition) return;

        // 使用鼠标 Y 位置计算插入索引
        const newIndex = capService.getDropIndex(currentContainer, pointerPosition.y, element.id);
        const currentIndex = oldPath[oldPath.length - 1];

        if (newIndex !== currentIndex) {
          const containerPath = PathUtil.getPathByElement(board, currentContainer);
          if (containerPath) {
            reorderOperations.push({
              type: "move_node",
              path: oldPath,
              newPath: [...containerPath, newIndex],
            });
          }
        }
        return;
      }

      // 场景2：容器发生变化
      if (currentContainer !== targetContainer) {
        // 记录需要移动的元素（包含 currentContainer 信息）
        elementsToMove.push({ element, currentContainer, targetContainer });
      }
    });

    // 生成元素移动操作
    const elementMoveOperations: Operation[] = [];

    // 先处理从有序容器移出的元素的位置更新（保留在容器中调整过的宽高）
    elementsToMove.forEach(({ element, currentContainer, targetContainer }) => {
      // 如果从有序容器（如 Column）移出到画布或其他容器，
      // 需要先按拖拽落点更新元素位置（保留容器中调整过的宽高）
      const isMovingOutOfManagedContainer =
        currentContainer !== null &&
        capService.hasOrderedChildren(currentContainer) &&
        (!targetContainer || targetContainer.id !== currentContainer.id);
      if (isMovingOutOfManagedContainer) {
        const elementPath = PathUtil.getPathByElement(board, element);
        if (elementPath) {
          const currentElement = PathUtil.getElementByPath(board, elementPath);
          if (currentElement) {
            elementMoveOperations.push(
              ...BoardUtil.diffNodePatchOnly(
                currentElement,
                { ...currentElement, x: element.x, y: element.y },
                elementPath
              )
            );
          }
        }
      }
    });

    elementsToMove.forEach(({ element, targetContainer }) => {
      const oldPath = PathUtil.getPathByElement(board, element);
      let newPath: number[] | null = null;

      if (targetContainer) {
        if (!capService.canContain(targetContainer, element)) {
          // 不允许放入容器，路径回落到根层
          newPath = [board.children.length];
        } else {
          const targetContainerPath = PathUtil.getPathByElement(board, targetContainer);
          if (targetContainerPath && pointerPosition) {
            // 使用鼠标 Y 位置获取插入位置
            const dropIndex = capService.getDropIndex(targetContainer, pointerPosition.y);
            newPath = [...targetContainerPath, dropIndex];
          }
        }
      } else {
        newPath = [board.children.length];
      }
      if (oldPath && newPath) {
        elementMoveOperations.push({
          type: "move_node",
          path: oldPath,
          newPath,
        });
      }
    });

    // 先应用重排序操作
    if (reorderOperations.length > 0) {
      board.apply(reorderOperations, true);
    }

    // 再应用跨容器移动操作
    if (elementMoveOperations.length > 0) {
      board.apply(elementMoveOperations, true);
    }

    // 重排会重建文档投影，须先记录反馈清理，避免手势提交重放旧占位。
    this.clearAllContainerDragState(board);

    // 触发容器的回调（如 autoResize、relayout 等）
    // 注意：由于 board.apply 使用不可变数据结构，moveInfos 中的容器引用可能已过期
    // 需要通过 ID 重新获取最新的容器对象
    for (const { element, currentContainer, targetContainer } of moveInfos) {
      if (currentContainer && currentContainer !== targetContainer) {
        // 重新获取最新的容器引用
        const latestCurrentContainer = BoardUtil.getElementById(board, currentContainer.id);
        if (latestCurrentContainer) {
          // 传递被移除的元素，以便容器可以恢复其属性
          capService.notifyChildRemoved(latestCurrentContainer, element);
        }
      }
      if (targetContainer && targetContainer !== currentContainer) {
        // 重新获取最新的容器引用
        const latestTargetContainer = BoardUtil.getElementById(board, targetContainer.id);
        if (latestTargetContainer) {
          capService.notifyChildInserted(latestTargetContainer);
        }
      }
      // 同一容器内移动也需要触发 relayout（例如 Column 内部重排序）
      if (currentContainer && currentContainer === targetContainer) {
        const latestContainer = BoardUtil.getElementById(board, currentContainer.id);
        if (latestContainer) {
          capService.notifyChildInserted(latestContainer);
        }
      }
    }
    return rigidIds;
  }

  /**
   * 容器拖拽预览态检测
   * 只更新视觉状态（例如 Column 的 dropIndex、Frame 的 isChildMoveIn），不做结构移动。
   */
  private updateContainerDragPreviewState(
    board: Board,
    movedElements: BoardElement[],
    pointerPosition?: { x: number; y: number }
  ) {
    if (!movedElements || movedElements.length === 0) return;

    const capService = board.capabilityService;

    // 获取所有容器元素（Frame/Column 等），排除随拖动集合移动的容器
    const containers = this.getDropTargetContainers(board, movedElements);

    if (containers.length === 0) {
      return;
    }

    const moveInfos: Array<{
      element: BoardElement;
      currentContainer: BoardElement | null;
      targetContainer: BoardElement | null;
    }> = [];

    // 批量收集所有元素的移动信息
    movedElements.forEach(element => {
      // 跳过不能被包含的元素（如 arrow、frame）
      if (!capService.canBeContained(element)) return;

      let targetContainer: BoardElement | null = null;
      let currentContainer: BoardElement | null = null;

      // 找到元素当前所在的容器
      for (const container of containers) {
        if (BoardUtil.getParent(board, element)?.id === container.id) {
          currentContainer = container;
          break;
        }
      }

      // 找到元素现在应该进入的容器（使用鼠标位置判断）
      for (const container of containers) {
        if (
          capService.isElementInContainer(container, element, pointerPosition) &&
          capService.canContain(container, element)
        ) {
          targetContainer = container;
          break;
        }
      }

      moveInfos.push({
        element,
        currentContainer,
        targetContainer,
      });
    });

    // 拖拽中：只更新视觉状态
    this.updateContainerDragState(board, containers, moveInfos, pointerPosition);
  }

  /**
   * 更新容器拖拽状态（视觉反馈）
   * @param pointerPosition 鼠标位置，用于计算插入索引
   */
  private updateContainerDragState(
    board: Board,
    containers: BoardElement[],
    moveInfos: Array<{
      element: BoardElement;
      currentContainer: BoardElement | null;
      targetContainer: BoardElement | null;
    }>,
    pointerPosition?: { x: number; y: number }
  ) {
    const capService = board.capabilityService;
    const ops: Operation[] = [];

    // 收集目标容器和当前容器
    const targetContainerIds = new Set<string>();
    const currentContainerIds = new Set<string>();
    const draggingElements = new Map<string, BoardElement>(); // containerId -> draggingElement
    const hoveringElements = new Map<string, BoardElement>(); // containerId -> hoveringElement

    moveInfos.forEach(({ element, currentContainer, targetContainer }) => {
      if (targetContainer) {
        targetContainerIds.add(targetContainer.id);
        if (!hoveringElements.has(targetContainer.id)) {
          hoveringElements.set(targetContainer.id, element);
        }
      }
      if (currentContainer) {
        currentContainerIds.add(currentContainer.id);
        // 记录正在从该容器拖出的元素（不管是否移到其他容器）
        // 这样可以保持拖拽预览显示
        draggingElements.set(currentContainer.id, element);
      }
    });

    // 拖拽中：只更新视觉状态，反馈字段的映射由各容器插件实现
    for (const container of containers) {
      ops.push(
        ...capService.buildDragFeedbackOps(container, {
          isTarget: targetContainerIds.has(container.id),
          isCurrent: currentContainerIds.has(container.id),
          draggingElement: draggingElements.get(container.id) ?? null,
          hoveringElement: hoveringElements.get(container.id) ?? null,
          pointer: pointerPosition,
        })
      );
    }

    if (ops.length > 0) {
      board.apply(ops, false);
    }
  }

  /**
   * 清除所有容器的拖拽状态
   */
  private clearAllContainerDragState(board: Board) {
    const capService = board.capabilityService;
    const containers = this.getDragContainers(board);

    const ops: Operation[] = [];

    for (const container of containers) {
      ops.push(...capService.buildDragFeedbackOps(container, null));
    }

    if (ops.length > 0) {
      board.apply(ops, false);
    }
  }
}

const isEditableEventTarget = (target: EventTarget | null): boolean => {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  if (!element) return false;

  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    return true;
  }

  return Boolean(
    (element instanceof HTMLElement && element.isContentEditable) ||
    element.closest('[contenteditable="true"]') ||
    element.closest("[data-slate-editor]") ||
    element.closest("input") ||
    element.closest("textarea")
  );
};
