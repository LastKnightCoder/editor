import { IBoardPlugin, Board } from "../types";
import { BOARD_TO_CONTAINER, MIN_ZOOM, MAX_ZOOM } from "../constants";
import { ViewPortTransforms } from "../transforms";
import { computeWheelZoom, getWheelPixelDelta, isWheelZoomGesture } from "../utils/wheelGesture";

/**
 * 视口的滚轮缩放/平移与右键菜单默认行为：
 * 缩放/全览快捷键已迁入 tau.interaction 扩展（extensions/interactionCommands.ts），
 * 右键拖拽平移已迁入交互内核（interactions/states/PanningState），
 * 方向键平移已迁入 interactions/states/ViewportMoveState。
 */
export class ViewPortPlugin implements IBoardPlugin {
  name = "viewport-plugin";

  onContextMenu(e: MouseEvent) {
    e.preventDefault();
  }

  onWheel(e: WheelEvent, board: Board) {
    if (board.interactions.isCreateGestureActive() || board.presentationManager.isPresentationMode)
      return;

    // 获取当前鼠标的位置
    const container = BOARD_TO_CONTAINER.get(board);
    if (!container) return;
    const { x, y } = { x: e.clientX, y: e.clientY };
    const containerRect = container.getBoundingClientRect();

    // 检查鼠标是否在白板区域内
    const isInBoard =
      x >= containerRect.left &&
      x <= containerRect.right &&
      y >= containerRect.top &&
      y <= containerRect.bottom;

    if (!isInBoard) return;

    // 阻止默认行为
    e.preventDefault();

    if (isWheelZoomGesture(e)) {
      if (e.deltaY === 0) return;

      // 保持指针下方的画布坐标不动，连续指数缩放以适配 60fps 触控板捏合与 ⌘/Ctrl 滚轮
      const boardX = x - containerRect.left;
      const boardY = y - containerRect.top;
      const newZoom = computeWheelZoom(board.viewPort.zoom, e, MIN_ZOOM, MAX_ZOOM);
      if (newZoom !== board.viewPort.zoom) {
        ViewPortTransforms.updateZoom(board, newZoom, [boardX, boardY]);
      }
    } else {
      const delta = getWheelPixelDelta(e, container);
      const { minX, minY, zoom } = board.viewPort;
      ViewPortTransforms.moveViewPort(board, minX + delta.x / zoom, minY + delta.y / zoom);
    }
  }
}
