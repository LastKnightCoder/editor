import { memo, useState, useRef, useEffect, useMemo } from "react";
import { useMemoizedFn } from "ahooks";

import {
  EHandlerPosition,
  Point,
  Board,
  FrameElement,
  FRAME_DEFAULT_BORDER_STYLE,
  FRAME_DEFAULT_STYLES,
} from "../../types";
import { useBoard, useSelectState, useDropArrow, useSketch, useIsLowZoom } from "../../hooks";
import { FrameUtil, PathUtil, PointUtil } from "../../utils";
import ResizeCircle from "../ResizeCircle";
import ArrowConnectPointGroup from "../ArrowConnectPointGroup";
import ArrowDropConnectPoint from "../ArrowDropConnectPoint";
import FrameBorder from "./FrameBorder";
import { If as If } from "@tau/ui";
import { cn as classnames } from "@tau/ui";
import { type EditTextHandle } from "@tau/ui";
import { FieldText } from "../FieldText";

import {
  SELECT_RECT_STROKE,
  SELECT_RECT_STROKE_WIDTH,
  SELECT_RECT_FILL_OPACITY,
  RESIZE_CIRCLE_FILL,
  RESIZE_CIRCLE_RADIUS,
} from "../../constants";
import { handTextClass } from "../../utils/sketch";
import { inkSize, WOBBLE_AMPLITUDE } from "../../utils/sketch/levels";

const parseColorRgb = (color: string): [number, number, number] | null => {
  const trimmed = color.trim();
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ];
    }
    if (hex.length === 6 || hex.length === 8) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
    return null;
  }
  const rgbMatch = trimmed.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i
  );
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  return null;
};

const getReadableTextColor = (color: string): string => {
  const rgb = parseColorRgb(color);
  if (!rgb || rgb.some(Number.isNaN)) return "#ffffff";
  const [r, g, b] = rgb.map(v => v / 255);
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const lum = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return lum > 0.45 ? "#1f2937" : "#ffffff";
};

interface FrameProps {
  element: FrameElement;
  hideSelection?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
  onResizeStart?: (element: FrameElement, startPoint: Point) => void;
  onResize: (
    board: Board,
    element: FrameElement,
    position: EHandlerPosition,
    startPoint: Point,
    endPoint: Point,
    isPreserveRatio?: boolean,
    isAdsorb?: boolean
  ) => void;
  onResizeEnd?: (
    board: Board,
    element: FrameElement,
    position: EHandlerPosition,
    startPoint: Point,
    endPoint: Point
  ) => void;
  onResizeCommit?: (board: Board, element: FrameElement, historyGroup?: string) => void;
}

const Frame = memo(
  ({
    element,
    hideSelection = false,
    onClick,
    onDoubleClick,
    onResize,
    onResizeStart,
    onResizeEnd,
    onResizeCommit,
  }: FrameProps) => {
    const board = useBoard();
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const titleRef = useRef<EditTextHandle>(null);
    const frameRef = useRef<SVGGElement>(null);

    const {
      x,
      y,
      width,
      height,
      title,
      borderStyle = FRAME_DEFAULT_BORDER_STYLE,
      isChildMoveIn,
    } = element;
    const defaultStyle = FRAME_DEFAULT_STYLES[0];
    const borderColor =
      typeof element.borderColor === "string" && element.borderColor.trim()
        ? element.borderColor
        : defaultStyle.borderColor;
    const backgroundColor = element.backgroundColor ?? defaultStyle.backgroundColor;
    const borderWidth = element.borderWidth ?? defaultStyle.borderWidth;
    const borderRadius = element.borderRadius ?? defaultStyle.borderRadius;

    const { isSelected } = useSelectState(element.id);
    const isLowZoom = useIsLowZoom();
    const isFrameSelected = isSelected && !hideSelection;
    const useSimplifiedTitle = isLowZoom && !isEditingTitle && !isFrameSelected;
    const selectionMounted = useRef(false);
    selectionMounted.current ||= isFrameSelected;
    const sketch = useSketch(element);
    const { isMoveArrowClosing, activeConnectId, arrowConnectPoints, arrowConnectExtendPoints } =
      useDropArrow(element, { container: true });

    const [resizePoints] = useMemo(() => {
      const resizePoints = PointUtil.getResizePointFromRect({
        x,
        y,
        width,
        height,
      });
      return [resizePoints];
    }, [x, y, width, height]);

    const handleTitleBlur = () => {
      setIsEditingTitle(false);
      titleRef.current?.blur();
      if (board.document || element.locked || board.readonly) return;
      const newTitle = titleRef.current?.getValue() || "";
      const framePath = PathUtil.getPathByElement(board, element);
      if (framePath) {
        board.apply([
          {
            type: "set_node",
            path: framePath,
            properties: { title: element.title },
            newProperties: { title: newTitle },
          },
        ]);
      }
    };

    const handleFrameClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      onClick?.(e);
    };

    const handleFrameDoubleClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      onDoubleClick?.(e);
    };

    const handleOnResizeStart = useMemoizedFn((startPoint: Point) => {
      onResizeStart?.(element, startPoint);
    });

    const handleOnResize = useMemoizedFn(
      (
        position: EHandlerPosition,
        startPoint: Point,
        endPoint: Point,
        isPreserveRatio?: boolean,
        isAdsorb?: boolean
      ) => {
        onResize(board, element, position, startPoint, endPoint, isPreserveRatio, isAdsorb);
      }
    );

    const handleOnResizeEnd = useMemoizedFn(
      (position: EHandlerPosition, startPoint: Point, endPoint: Point) => {
        onResizeEnd?.(board, element, position, startPoint, endPoint);
      }
    );

    const handleAfterResizeCommit = useMemoizedFn((historyGroup: string) => {
      onResizeCommit?.(board, element, historyGroup);
    });

    useEffect(() => {
      if (isEditingTitle && titleRef.current) {
        titleRef.current.focus();
      }
    }, [isEditingTitle]);

    const isInlineTitle = element.titlePosition === "inline";
    const borderInset = borderWidth / 2;
    // 内嵌标题盖住所在那段边框：手绘时还要盖住墨迹宽度与抖动
    const titleCover = sketch.enabled
      ? inkSize(borderWidth) / 2 + WOBBLE_AMPLITUDE.neat
      : borderInset;
    const INLINE_TITLE_HEIGHT = FrameUtil.INLINE_TITLE_HEIGHT;
    const titleTextColor = getReadableTextColor(borderColor);
    const titleHeight = isInlineTitle
      ? INLINE_TITLE_HEIGHT + borderInset + titleCover
      : FrameUtil.TITLE_HEIGHT;
    const titleY = isInlineTitle ? y - titleCover : FrameUtil.getTitleY(element);
    const titleObjectX = isInlineTitle ? x - titleCover : x;

    return (
      <g ref={frameRef}>
        <rect
          className="cursor-move"
          x={x}
          y={y}
          width={width}
          height={height}
          fill={backgroundColor}
          stroke="transparent"
          strokeWidth={borderWidth}
          rx={borderRadius}
          ry={borderRadius}
          onClick={handleFrameClick}
          onDoubleClick={handleFrameDoubleClick}
        />
        <FrameBorder
          x={x}
          y={y}
          width={width}
          height={height}
          radius={borderRadius}
          color={borderColor}
          borderWidth={borderWidth}
          borderStyle={borderStyle}
          dropping={!!isChildMoveIn}
          sketchEnabled={sketch.enabled}
          sketchSeed={sketch.seed}
        />

        {/* 标题区域 - 移到选中状态之前，避免遮挡箭头连接点；低缩放下使用纯 SVG 标题块 */}
        {useSimplifiedTitle ? (
          <g className="pointer-events-none">
            <rect
              x={titleObjectX}
              y={titleY}
              width={Math.min(width, Math.max(64, (title || "Frame").length * 11 + 20))}
              height={titleHeight}
              rx={isInlineTitle ? borderRadius : 8}
              ry={isInlineTitle ? borderRadius : 8}
              fill={borderColor}
            />
            <text
              x={titleObjectX + 10}
              y={titleY + titleHeight / 2}
              dominantBaseline="central"
              fill={titleTextColor}
              fontSize={isInlineTitle ? 12 : 14}
              fontWeight={isInlineTitle ? 600 : 500}
              className="select-none"
            >
              {(title || "Frame").slice(0, 24)}
            </text>
          </g>
        ) : (
          <foreignObject
            x={titleObjectX}
            y={titleY}
            width={width}
            height={titleHeight}
            className="border-none"
            style={{ pointerEvents: isInlineTitle ? "none" : undefined }}
          >
            <div
              className="pointer-events-auto flex h-full w-fit items-center"
              data-whiteboard-group-entry-ignore=""
              onPointerDown={e => {
                e.stopPropagation();
              }}
              onWheel={e => {
                if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
              }}
              onDoubleClick={e => {
                e.stopPropagation();
                if (element.locked || board.readonly) return;
                setIsEditingTitle(true);
                // 这里提前设置为 true，这样才能 focus，通过 React 状态同步就晚了
                titleRef.current?.setContentEditable(true);
                titleRef.current?.focusEnd();
              }}
            >
              <FieldText
                elementId={element.id}
                field="title"
                id={`frame-title-${element.id}`}
                ref={titleRef}
                defaultValue={title || "Frame"}
                className={classnames(
                  isInlineTitle
                    ? "flex h-full w-fit min-w-5 cursor-pointer select-none items-center pr-3 text-center text-xs font-semibold tracking-wide outline-none hover:opacity-95"
                    : "flex h-full w-fit min-w-5 cursor-pointer select-none items-center rounded-lg px-2 py-1 text-center text-sm font-medium outline-none hover:opacity-90",
                  handTextClass(sketch)
                )}
                style={{
                  background: borderColor,
                  color: titleTextColor,
                  borderRadius: isInlineTitle
                    ? `${borderRadius + titleCover}px 0px 6px 0px`
                    : undefined,
                  paddingLeft: isInlineTitle ? 10 + borderInset + titleCover : undefined,
                  textShadow:
                    titleTextColor === "#ffffff"
                      ? "0 1px 1px rgba(0,0,0,0.25)"
                      : "0 1px 1px rgba(255,255,255,0.25)",
                }}
                contentEditable={isEditingTitle && !element.locked && !board.readonly}
                onBlur={handleTitleBlur}
                onPressEnter={handleTitleBlur}
              />
            </div>
          </foreignObject>
        )}

        {/* 选中时的边框高亮 */}
        <If condition={selectionMounted.current}>
          <g visibility={isFrameSelected ? undefined : "hidden"}>
            <rect
              className="pointer-events-none"
              x={x}
              y={y}
              width={width}
              height={height}
              fillOpacity={SELECT_RECT_FILL_OPACITY}
              stroke={SELECT_RECT_STROKE}
              strokeWidth={SELECT_RECT_STROKE_WIDTH}
            />
            {Object.entries(resizePoints).map(([position, point]) => (
              <ResizeCircle
                key={position}
                cx={(point as Point).x}
                cy={(point as Point).y}
                r={RESIZE_CIRCLE_RADIUS}
                fill={RESIZE_CIRCLE_FILL}
                position={position as EHandlerPosition}
                onResizeStart={handleOnResizeStart}
                onResize={handleOnResize}
                onResizeEnd={handleOnResizeEnd}
                afterResizeCommit={handleAfterResizeCommit}
              />
            ))}
          </g>
        </If>
        <ArrowConnectPointGroup
          element={element}
          points={arrowConnectExtendPoints}
          isSelected={isFrameSelected}
          disabled={isMoveArrowClosing}
        />

        {/* 箭头连接点 */}
        <If condition={isMoveArrowClosing}>
          {arrowConnectPoints.map(point => (
            <ArrowDropConnectPoint
              key={point.connectId}
              cx={point.point.x}
              cy={point.point.y}
              isActive={activeConnectId === point.connectId}
            />
          ))}
        </If>
      </g>
    );
  }
);

Frame.displayName = "Frame";

export default Frame;
