import type {
  Board,
  IBoardPlugin,
  BoardElement,
  Selection,
  EHandlerPosition,
  Point,
  CustomOffset,
} from "../types";
import { isRectIntersect, selectAreaToRect, getResizedBBox } from "../utils/common";
import { PathUtil } from "../utils/PathUtil";
import { BoardUtil } from "../utils/BoardUtil";
import { ARROW_CONNECT_ID } from "../constants/arrow";
import { SelectTransforms } from "../transforms/SelectTransforms";
import {
  boxCenter,
  builtinRotation,
  hitTilted,
  keepAnchor,
  rotatePoint,
  tiltedBounds,
} from "../utils/tilt";
import { EHandlerPosition as HandlerPosition } from "../types/resize";

/** 缩放手柄在框上的位置（与 PointUtil.getResizePointFromRect 一致；这里不引 PointUtil 以免循环依赖） */
function handleOf(
  box: { x: number; y: number; width: number; height: number },
  position: HandlerPosition
) {
  const left = box.x,
    right = box.x + box.width,
    top = box.y,
    bottom = box.y + box.height,
    middleX = box.x + box.width / 2,
    middleY = box.y + box.height / 2;
  switch (position) {
    case HandlerPosition.TopLeft:
      return { x: left, y: top };
    case HandlerPosition.Top:
      return { x: middleX, y: top };
    case HandlerPosition.TopRight:
      return { x: right, y: top };
    case HandlerPosition.Left:
      return { x: left, y: middleY };
    case HandlerPosition.Right:
      return { x: right, y: middleY };
    case HandlerPosition.BottomLeft:
      return { x: left, y: bottom };
    case HandlerPosition.Bottom:
      return { x: middleX, y: bottom };
    case HandlerPosition.BottomRight:
      return { x: right, y: bottom };
  }
}

const OPPOSITE: Record<HandlerPosition, HandlerPosition> = {
  [HandlerPosition.TopLeft]: HandlerPosition.BottomRight,
  [HandlerPosition.TopRight]: HandlerPosition.BottomLeft,
  [HandlerPosition.BottomLeft]: HandlerPosition.TopRight,
  [HandlerPosition.BottomRight]: HandlerPosition.TopLeft,
  [HandlerPosition.Top]: HandlerPosition.Bottom,
  [HandlerPosition.Bottom]: HandlerPosition.Top,
  [HandlerPosition.Left]: HandlerPosition.Right,
  [HandlerPosition.Right]: HandlerPosition.Left,
};

export type CommonElement = BoardElement & {
  x: number;
  y: number;
  width: number;
  height: number;
};

interface ResizeConstraints {
  minWidth?: number;
  maxWidth?: number;
  height?: number;
}

export abstract class CommonPlugin implements IBoardPlugin {
  abstract name: string;

  originResizeElement: CommonElement | null = null;

  constructor() {
    this.onResizeStart = this.onResizeStart.bind(this);
    this.onResize = this.onResize.bind(this);
    this.onResizeEnd = this.onResizeEnd.bind(this);
  }

  /**
   * 判断元素是否可以 resize
   * @param element 元素
   * @returns 是否可以 resize，默认 true
   */
  static isResizable(element: BoardElement): boolean {
    return element.resizable !== false;
  }

  /**
   * 判断元素是否高度自适应
   * @param element 元素
   * @returns 是否高度自适应，默认 false
   */
  static isAutoHeight(element: BoardElement): boolean {
    return element.autoHeight === true;
  }

  static getArrowConnectPoints(element: CommonElement) {
    const { x, y, width, height } = element;
    return [
      {
        connectId: ARROW_CONNECT_ID.TOP,
        point: {
          x: x + 0.5 * width,
          y,
        },
      },
      {
        connectId: ARROW_CONNECT_ID.BOTTOM,
        point: {
          x: x + 0.5 * width,
          y: y + height,
        },
      },
      {
        connectId: ARROW_CONNECT_ID.LEFT,
        point: {
          x,
          y: y + 0.5 * height,
        },
      },
      {
        connectId: ARROW_CONNECT_ID.RIGHT,
        point: {
          x: x + width,
          y: y + 0.5 * height,
        },
      },
      {
        connectId: ARROW_CONNECT_ID.CENTER,
        point: {
          x: x + 0.5 * width,
          y: y + 0.5 * height,
        },
      },
    ];
  }

  /**
   * extend：向外扩展距离，长度为 CSS 像素
   */
  static getArrowConnectExtendPoints(element: CommonElement, extend = 20) {
    const { x, y, width, height } = element;
    return [
      {
        connectId: ARROW_CONNECT_ID.TOP,
        point: {
          x: x + 0.5 * width,
          y: y - extend,
        },
      },
      {
        connectId: ARROW_CONNECT_ID.BOTTOM,
        point: {
          x: x + 0.5 * width,
          y: y + height + extend,
        },
      },
      {
        connectId: ARROW_CONNECT_ID.LEFT,
        point: {
          x: x - extend,
          y: y + 0.5 * height,
        },
      },
      {
        connectId: ARROW_CONNECT_ID.RIGHT,
        point: {
          x: x + width + extend,
          y: y + 0.5 * height,
        },
      },
      {
        connectId: ARROW_CONNECT_ID.CENTER,
        point: {
          x: x + 0.5 * width,
          y: y + 0.5 * height,
        },
      },
    ];
  }

  // 自定义连接点：按相对坐标 uv 重算绝对坐标，与 5 个固定点统一为 uv 模型，
  // 这样图形移动/缩放时连接点天然跟随（resize 时因 uv 不变而按比例缩放）。
  static getCustomBindPoint(element: CommonElement, customOffset: CustomOffset): Point {
    const { x, y, width, height } = element;
    return {
      x: x + customOffset.u * width,
      y: y + customOffset.v * height,
    };
  }

  /** 画布坐标转回元素未旋转时的坐标，供各类型按轴对齐的框做命中判断 */
  static toLocal(element: CommonElement, x: number, y: number): Point {
    const degrees = builtinRotation(element);
    return degrees ? rotatePoint({ x, y }, boxCenter(element), -degrees) : { x, y };
  }

  getRotation(_board: Board, element: CommonElement) {
    return builtinRotation(element);
  }

  getArrowBindPoint(
    board: Board,
    element: CommonElement,
    connectId: string,
    customOffset?: CustomOffset
  ) {
    const point = this.getLocalArrowBindPoint(board, element, connectId, customOffset);
    const degrees = builtinRotation(element);
    return point && degrees ? rotatePoint(point, boxCenter(element), degrees) : point;
  }

  /** 元素未旋转时的连接点；旋转由 getArrowBindPoint 统一换算 */
  protected getLocalArrowBindPoint(
    _board: Board,
    element: CommonElement,
    connectId: string,
    customOffset?: CustomOffset
  ) {
    const { x, y, width, height } = element;

    if (connectId === ARROW_CONNECT_ID.CUSTOM) {
      if (!customOffset) return null;
      return CommonPlugin.getCustomBindPoint(element, customOffset);
    }

    if (connectId === ARROW_CONNECT_ID.LEFT) {
      return {
        x: x,
        y: y + 0.5 * height,
      };
    } else if (connectId === ARROW_CONNECT_ID.RIGHT) {
      return {
        x: x + width,
        y: y + 0.5 * height,
      };
    } else if (connectId === ARROW_CONNECT_ID.TOP) {
      return {
        x: x + 0.5 * width,
        y: y,
      };
    } else if (connectId === ARROW_CONNECT_ID.BOTTOM) {
      return {
        x: x + 0.5 * width,
        y: y + height,
      };
    } else if (connectId === ARROW_CONNECT_ID.CENTER) {
      return {
        x: x + 0.5 * width,
        y: y + 0.5 * height,
      };
    }

    return null;
  }

  isHit(_board: Board, element: CommonElement, x: number, y: number) {
    const degrees = builtinRotation(element);
    if (degrees) return hitTilted(element, degrees, { x, y });
    const { x: left, y: top, width, height } = element;

    return x >= left && x <= left + width && y >= top && y <= top + height;
  }

  moveElement(_board: Board, element: CommonElement, dx: number, dy: number): BoardElement | null {
    return {
      ...element,
      x: element.x + dx,
      y: element.y + dy,
    };
  }

  getBounds(_board: Board, element: CommonElement) {
    const degrees = builtinRotation(element);
    if (degrees) return tiltedBounds(element, degrees);
    const { x = 0, y = 0, width = 0, height = 0 } = element;
    return {
      minX: x,
      minY: y,
      maxX: x + width,
      maxY: y + height,
    };
  }

  isElementSelected(
    board: Board,
    element: CommonElement,
    selectArea: Selection["selectArea"] = board.selection.selectArea
  ) {
    if (!selectArea) return false;
    const selectRect = selectAreaToRect(selectArea);
    const degrees = builtinRotation(element);
    if (!degrees) return isRectIntersect(element, selectRect);
    const bounds = tiltedBounds(element, degrees);
    return isRectIntersect(
      {
        x: bounds.minX,
        y: bounds.minY,
        width: bounds.maxX - bounds.minX,
        height: bounds.maxY - bounds.minY,
      },
      selectRect
    );
  }

  /**
   * 旋转元素在自身方向上缩放：指针转回局部坐标算出新框，再平移让对侧手柄在画布上不动。
   * 角度为 0 时同样修正等比缩放与越过对侧时的锚点。
   */
  static rotatedResizeBox(
    origin: CommonElement,
    position: EHandlerPosition,
    startPoint: Point,
    endPoint: Point,
    isPreserveRatio: boolean,
    degrees: number,
    constraints?: ResizeConstraints
  ) {
    const center = boxCenter(origin);
    const start = rotatePoint(startPoint, center, -degrees);
    const end = rotatePoint(endPoint, center, -degrees);
    const box = getResizedBBox(origin, position, start, end, isPreserveRatio);
    box.width = Math.max(
      constraints?.minWidth ?? 0,
      Math.min(constraints?.maxWidth ?? Infinity, box.width)
    );
    if (constraints?.height !== undefined) box.height = constraints.height;
    const anchor = handleOf(origin, OPPOSITE[position]);
    const handle = handleOf(origin, position);
    // 等比缩放和越过对侧时，新框对应的锚点不一定仍在旧的局部坐标上。
    const nextAnchor = {
      x:
        handle.x === anchor.x
          ? box.x + box.width / 2
          : handle.x + end.x - start.x < anchor.x
            ? box.x + box.width
            : box.x,
      y:
        handle.y === anchor.y
          ? box.y + box.height / 2
          : handle.y + end.y - start.y < anchor.y
            ? box.y + box.height
            : box.y,
    };
    return keepAnchor(origin, box, anchor, nextAnchor, degrees);
  }

  /** 本次缩放的新框：未旋转时沿用轴对齐算法，旋转时在元素自身方向上缩放 */
  protected resizedBox(
    position: EHandlerPosition,
    startPoint: Point,
    endPoint: Point,
    isPreserveRatio = false,
    constraints?: ResizeConstraints
  ) {
    const origin = this.originResizeElement;
    if (!origin) return null;
    const degrees = builtinRotation(origin);
    return degrees || constraints
      ? CommonPlugin.rotatedResizeBox(
          origin,
          position,
          startPoint,
          endPoint,
          isPreserveRatio,
          degrees,
          constraints
        )
      : getResizedBBox(origin, position, startPoint, endPoint, isPreserveRatio);
  }

  protected onResizeStart(element: CommonElement) {
    this.originResizeElement = element;
  }

  protected onResize(
    board: Board,
    element: CommonElement,
    position: EHandlerPosition,
    startPoint: Point,
    endPoint: Point,
    isPreserveRatio = false,
    isAdsorb = false
  ): void | CommonElement {
    const newBBox = this.resizedBox(position, startPoint, endPoint, isPreserveRatio);
    if (!newBBox) return;
    // 吸附参考线按轴对齐计算，旋转时不适用
    return this.applyResizedBBox(
      board,
      element,
      newBBox,
      position,
      isPreserveRatio,
      isAdsorb && !builtinRotation(element)
    );
  }

  /** 把算好的新框经吸附后写入当前节点（只 patch 几何字段）并更新选区。 */
  protected applyResizedBBox(
    board: Board,
    element: CommonElement,
    newBBox: { x: number; y: number; width: number; height: number },
    position: EHandlerPosition,
    isPreserveRatio: boolean,
    isAdsorb: boolean
  ): void | CommonElement {
    const newElement = {
      ...element,
      ...newBBox,
    };
    const path = PathUtil.getPathByElement(board, newElement);
    if (!path) return;

    const updateElement = board.snap.resize({
      element: newElement,
      bounds: newBBox,
      position,
      enabled: isAdsorb,
      preserveRatio: isPreserveRatio,
    });

    // 注意：容器类元素（Frame/Column 等）常带有 children。
    // 这里仅通过 set_node patch 更新 bbox 字段，避免把 children 一起写入操作历史。
    const buildBBoxPatch = (value: { x?: number; y?: number; width?: number; height?: number }) => {
      const patch: Record<string, number> = {};
      if (typeof value?.x === "number") patch.x = value.x;
      if (typeof value?.y === "number") patch.y = value.y;
      if (typeof value?.width === "number") patch.width = value.width;
      if (typeof value?.height === "number") patch.height = value.height;
      return patch;
    };

    const oldBBoxPatch = buildBBoxPatch(element);
    const newBBoxPatch = buildBBoxPatch(updateElement);

    newElement.x = updateElement.x;
    newElement.y = updateElement.y;
    newElement.width = updateElement.width;
    newElement.height = updateElement.height;
    board.apply(
      {
        type: "set_node",
        path,
        properties: oldBBoxPatch,
        newProperties: newBBoxPatch,
      },
      false
    );

    SelectTransforms.updateSelectArea(board, {
      selectArea: null,
      selectedElements: [newElement],
    });

    return newElement;
  }

  protected onResizeEnd(board: Board) {
    if (!this.originResizeElement) return;
    // 获取当前元素的 parent，如果 parent 是自适应容器（如 Frame），
    // 则按容器能力重算 bounds（Column 等有序容器由自身 relayout 管理）
    const parent = BoardUtil.getParent(board, this.originResizeElement);
    const capService = board.capabilityService;
    if (parent && capService.isContainer(parent)) {
      const newBounds = capService.calculateContainerBounds(parent);
      const parentPath = PathUtil.getPathByElement(board, parent);
      if (newBounds && parentPath) {
        board.apply([
          {
            type: "set_node",
            path: parentPath,
            properties: {
              x: parent.x,
              y: parent.y,
              width: parent.width,
              height: parent.height,
            },
            newProperties: {
              x: newBounds.x,
              y: newBounds.y,
              width: newBounds.width,
              height: newBounds.height,
            },
          },
        ]);
      }
    }
    this.originResizeElement = null;
    board.snap.end();
  }
}

export default CommonPlugin;
