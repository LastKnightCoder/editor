import { Board, EHandlerPosition, Point, BBox } from "../types";

export class PointUtil {
  /** 指针热路径坐标转换：走 Board 的容器矩形缓存，避免每次 pointermove 强制整文档重排 */
  static screenToViewPort(board: Board, x: number, y: number) {
    const rect = board.getContainerRect();
    if (!rect) return null;
    const { viewPort } = board;
    const offsetX = x - rect.x;
    const offsetY = y - rect.y;
    const { minX, minY, zoom } = viewPort;

    return {
      x: offsetX / zoom + minX,
      y: offsetY / zoom + minY,
    };
  }

  /** screenToViewPort 的反向：画布坐标 → 屏幕（client）坐标；容器未挂载返回 null */
  static viewPortToScreen(board: Board, x: number, y: number) {
    const rect = board.getContainerRect();
    if (!rect) return null;
    const { minX, minY, zoom } = board.viewPort;

    return {
      x: (x - minX) * zoom + rect.x,
      y: (y - minY) * zoom + rect.y,
    };
  }

  static getResizePointFromRect(rect: BBox) {
    const { x, y } = rect;
    // 获取矩形的 8 个可 resize 的圆点，保证圆心在线上
    return {
      [EHandlerPosition.TopLeft]: { x, y },
      [EHandlerPosition.Top]: { x: x + rect.width / 2, y },
      [EHandlerPosition.TopRight]: { x: x + rect.width, y },
      [EHandlerPosition.Left]: { x, y: y + rect.height / 2 },
      [EHandlerPosition.Right]: { x: x + rect.width, y: y + rect.height / 2 },
      [EHandlerPosition.BottomLeft]: { x, y: y + rect.height },
      [EHandlerPosition.Bottom]: { x: x + rect.width / 2, y: y + rect.height },
      [EHandlerPosition.BottomRight]: { x: x + rect.width, y: y + rect.height },
    };
  }

  static getResizedBBox(bbox: BBox, position: EHandlerPosition, anchor: Point, focus: Point): BBox {
    const { x: left, y: top, width, height } = bbox;
    const moveX = focus.x - anchor.x;
    const moveY = focus.y - anchor.y;
    let newX = left;
    let newY = top;
    let newWidth = width;
    let newHeight = height;
    // 还需要考虑拖拽超出了另一边，比如拖拽左边，超出了右边，那么 x, y 和 width, height 的值需要调整
    if (
      [EHandlerPosition.Left, EHandlerPosition.BottomLeft, EHandlerPosition.TopLeft].includes(
        position
      )
    ) {
      newX = left + moveX;
      newWidth = width - moveX;
      if (newWidth < 0) {
        newX = left + width;
        newWidth = moveX - width;
      }
    }
    if (
      [EHandlerPosition.Right, EHandlerPosition.BottomRight, EHandlerPosition.TopRight].includes(
        position
      )
    ) {
      newWidth = width + moveX;
      if (newWidth < 0) {
        newWidth = Math.abs(width + moveX);
        newX = left + width + moveX;
      }
    }
    if (
      [EHandlerPosition.Top, EHandlerPosition.TopLeft, EHandlerPosition.TopRight].includes(position)
    ) {
      newY = top + moveY;
      newHeight = height - moveY;
      if (newHeight < 0) {
        newY = top + height;
        newHeight = moveY - height;
      }
    }
    if (
      [EHandlerPosition.Bottom, EHandlerPosition.BottomLeft, EHandlerPosition.BottomRight].includes(
        position
      )
    ) {
      newHeight = height + moveY;
      if (newHeight < 0) {
        newHeight = Math.abs(moveY + height);
        newY = top + height + moveY;
      }
    }

    return {
      x: newX,
      y: newY,
      width: newWidth,
      height: newHeight,
    };
  }

  static getResizeCursor(position: EHandlerPosition, rotation = 0) {
    const ring: readonly [EHandlerPosition, string][] = [
      [EHandlerPosition.Top, "n-resize"],
      [EHandlerPosition.TopRight, "ne-resize"],
      [EHandlerPosition.Right, "e-resize"],
      [EHandlerPosition.BottomRight, "se-resize"],
      [EHandlerPosition.Bottom, "s-resize"],
      [EHandlerPosition.BottomLeft, "sw-resize"],
      [EHandlerPosition.Left, "w-resize"],
      [EHandlerPosition.TopLeft, "nw-resize"],
    ];
    const index = ring.findIndex(([pos]) => pos === position);
    if (index === -1) return "move";
    const steps = Math.round(rotation / 45);
    const rotatedIndex = (((index + steps) % ring.length) + ring.length) % ring.length;
    return ring[rotatedIndex][1];
  }
}
