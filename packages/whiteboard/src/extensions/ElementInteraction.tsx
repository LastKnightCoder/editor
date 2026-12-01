import { useCallback, useContext, useSyncExternalStore } from "react";
import { StaticSelectionContext } from "../context";
import { CommonPlugin, type CommonElement } from "../plugins/CommonPlugin";
import type { WhiteboardElementDefinition } from "./api";
import { useBoard } from "../hooks/useBoard";
import { useSelectState } from "../hooks/useSelectState";
import { useDropArrow } from "../hooks/useDropArrow";
import { PointUtil } from "../utils/PointUtil";
import { EHandlerPosition } from "../types/resize";
import type { Point } from "../types/point";
import type Board from "../Board";
import { getResizedBBox } from "../utils/common";
import { boxCenter, keepAnchor, rotatePoint } from "../utils/tilt";
import ResizeCircle from "../components/ResizeCircle";
import ArrowConnectPointGroup from "../components/ArrowConnectPointGroup";
import ArrowDropConnectPoint from "../components/ArrowDropConnectPoint";
import {
  SELECT_RECT_STROKE,
  SELECT_RECT_STROKE_WIDTH,
  RESIZE_CIRCLE_FILL,
  RESIZE_CIRCLE_RADIUS,
} from "../constants";

const OPPOSITE: Record<EHandlerPosition, EHandlerPosition> = {
  [EHandlerPosition.TopLeft]: EHandlerPosition.BottomRight,
  [EHandlerPosition.TopRight]: EHandlerPosition.BottomLeft,
  [EHandlerPosition.BottomLeft]: EHandlerPosition.TopRight,
  [EHandlerPosition.BottomRight]: EHandlerPosition.TopLeft,
  [EHandlerPosition.Top]: EHandlerPosition.Bottom,
  [EHandlerPosition.Bottom]: EHandlerPosition.Top,
  [EHandlerPosition.Left]: EHandlerPosition.Right,
  [EHandlerPosition.Right]: EHandlerPosition.Left,
};

/** 内部适配器仅复用矩形算法；作者只能声明交互选项，拿不到此实例。 */
export class ElementInteraction extends CommonPlugin {
  constructor(
    readonly name: string,
    private readonly tiltOf: (element: CommonElement) => number = () => 0
  ) {
    super();
  }
  start = this.onResizeStart;
  end = this.onResizeEnd;
  /** 倾斜元素在自身方向上缩放：指针转回局部坐标，算出新框后平移，让对侧手柄在画布上不动。 */
  resize = (
    board: Board,
    element: CommonElement,
    position: EHandlerPosition,
    startPoint: Point,
    endPoint: Point,
    isPreserveRatio = false,
    isAdsorb = false
  ) => {
    const origin = this.originResizeElement;
    const degrees = origin ? this.tiltOf(origin) : 0;
    if (!origin || (!degrees && !isPreserveRatio))
      return this.onResize(
        board,
        element,
        position,
        startPoint,
        endPoint,
        isPreserveRatio,
        isAdsorb
      );
    const center = boxCenter(origin);
    const start = rotatePoint(startPoint, center, -degrees);
    const end = rotatePoint(endPoint, center, -degrees);
    const box = getResizedBBox(origin, position, start, end, isPreserveRatio);
    const points = PointUtil.getResizePointFromRect(origin);
    const anchor = points[OPPOSITE[position]];
    const handle = points[position];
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
    // 吸附参考线按轴对齐计算，倾斜时不适用
    return this.applyResizedBBox(
      board,
      element,
      keepAnchor(origin, box, anchor, nextAnchor, degrees),
      position,
      isPreserveRatio,
      !degrees && isAdsorb
    );
  };
}
const corners = new Set([
  EHandlerPosition.TopLeft,
  EHandlerPosition.TopRight,
  EHandlerPosition.BottomLeft,
  EHandlerPosition.BottomRight,
]);

export function ElementControls({
  element,
  options,
  adapter,
}: {
  element: CommonElement;
  options: NonNullable<WhiteboardElementDefinition["interaction"]>;
  adapter: ElementInteraction;
}) {
  const board = useBoard();
  const isolated = useContext(StaticSelectionContext);
  const { isSelected } = useSelectState(element.id);
  const subscribe = useCallback(
    (notify: () => void) => {
      board.on("readonly:change", notify);
      return () => board.off("readonly:change", notify);
    },
    [board]
  );
  const readonly = useSyncExternalStore(subscribe, () => board.readonly);
  if (isolated || ![element.x, element.y, element.width, element.height].every(Number.isFinite))
    return null;
  const points = PointUtil.getResizePointFromRect(element);
  return (
    <g data-element-controls={element.id}>
      {isSelected && (
        <rect
          x={element.x}
          y={element.y}
          width={element.width}
          height={element.height}
          fill="none"
          stroke={SELECT_RECT_STROKE}
          strokeWidth={SELECT_RECT_STROKE_WIDTH}
          pointerEvents="none"
        />
      )}
      {isSelected &&
        !readonly &&
        element.resizable !== false &&
        options.resize &&
        Object.entries(points)
          .filter(
            ([position]) =>
              options.resize?.handles !== "corners" || corners.has(position as EHandlerPosition)
          )
          .map(([position, point]) => (
            <g key={position} data-resize-handle={position}>
              <ResizeCircle
                cx={point.x}
                cy={point.y}
                r={RESIZE_CIRCLE_RADIUS}
                fill={RESIZE_CIRCLE_FILL}
                position={position as EHandlerPosition}
                onResizeStart={() => adapter.start(element)}
                onResize={(handle, start, end, preserve, snap) =>
                  adapter.resize(
                    board,
                    element,
                    handle,
                    start,
                    end,
                    options.resize?.preserveAspectRatio || preserve,
                    snap
                  )
                }
                onResizeEnd={() => adapter.end(board)}
              />
            </g>
          ))}
      {options.connect && !readonly && <Connections element={element} selected={isSelected} />}
    </g>
  );
}

function Connections({ element, selected }: { element: CommonElement; selected: boolean }) {
  const { isMoveArrowClosing, activeConnectId, arrowConnectPoints, arrowConnectExtendPoints } =
    useDropArrow(element);
  return (
    <>
      <ArrowConnectPointGroup
        element={element}
        points={arrowConnectExtendPoints}
        isSelected={selected}
        disabled={isMoveArrowClosing}
      />
      {isMoveArrowClosing &&
        arrowConnectPoints.map(point => (
          <ArrowDropConnectPoint
            key={point.connectId}
            cx={point.point.x}
            cy={point.point.y}
            isActive={activeConnectId === point.connectId}
          />
        ))}
    </>
  );
}
