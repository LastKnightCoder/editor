import { flipTransform } from "../../utils/tilt";
import { useTextExtension } from "../../extensions/text";
import { useEditingElementCleanup } from "../../hooks/useEditingElementCleanup";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { useMemoizedFn } from "ahooks";
import { Descendant, Element as SlateElement, Text as SlateText } from "slate";
import { cn as classnames } from "@tau/ui";

import { If as If } from "@tau/ui";
import { Editor, EditorRef, EditorThemeOverride } from "@tau/editor";
import type { IHotKeyConfig } from "@tau/editor";
import ResizeCircle from "../ResizeCircle";
import ArrowConnectPointGroup from "../ArrowConnectPointGroup";
import ArrowDropConnectPoint from "../ArrowDropConnectPoint";
import GeometryRenderer from "./GeometryRenderer";
import SketchGeometry from "./SketchGeometry";

import { Board, EHandlerPosition, Point } from "../../types";
import { PathUtil, PointUtil } from "../../utils";
import { useBoard, useSelectState, useDropArrow, useSketch, useIsLowZoom } from "../../hooks";
import { GeometryElement } from "../../plugins";
import {
  SELECT_RECT_STROKE,
  SELECT_RECT_STROKE_WIDTH,
  SELECT_RECT_FILL_OPACITY,
  RESIZE_CIRCLE_FILL,
  RESIZE_CIRCLE_RADIUS,
} from "../../constants";
import { registerGeometryRenderers } from "./registerGeometryRenderers";
import { handTextClass } from "../../utils/sketch";
import { fontScaleStyle, resolveFontScale } from "../../utils/fontScale";
const styles = {
  textContainer: "box-border flex size-full items-center justify-center p-3 text-center",
  left: "justify-start text-left",
  right: "justify-end text-right",
  center: "justify-center text-center",
  readonly: "pointer-events-none select-none",
  svgContainer: "overflow-visible",
};

interface GeometryProps {
  element: GeometryElement;
  onResizeStart?: (element: GeometryElement, startPoint: Point) => void;
  onResize: (
    board: Board,
    element: GeometryElement,
    position: EHandlerPosition,
    startPoint: Point,
    endPoint: Point,
    isPreserveRatio?: boolean,
    isAdsorb?: boolean
  ) => void;
  onResizeEnd?: (
    board: Board,
    element: GeometryElement,
    position: EHandlerPosition,
    startPoint: Point,
    endPoint: Point
  ) => void;
}

registerGeometryRenderers();

const Geometry = memo((props: GeometryProps) => {
  const { element, onResize, onResizeStart, onResizeEnd } = props;

  const {
    id,
    x,
    y,
    width,
    height,
    fillOpacity,
    fill,
    stroke,
    strokeWidth,
    strokeOpacity,
    text,
    color,
    theme,
  } = element;

  const [isEditing, setIsEditing] = useState(false);

  const board = useBoard();
  const isLowZoom = useIsLowZoom();
  const { isSelected } = useSelectState(id);
  const emptyLabel = useMemo(
    () =>
      text.content.every(
        node =>
          SlateElement.isElement(node) &&
          node.type === "paragraph" &&
          node.children.every(
            leaf =>
              SlateText.isText(leaf) &&
              leaf.text === "" &&
              (leaf.type === undefined || leaf.type === "formatted")
          )
      ),
    [text.content]
  );
  const useSimplifiedLabel = isLowZoom && !isEditing && !isSelected;
  const showEditor = !useSimplifiedLabel && (isEditing || !emptyLabel);
  const collaborativeDocument = showEditor ? board.document?.textDocument(element.id) : undefined;
  useEditingElementCleanup(id);
  const textBinding = useTextExtension();
  const sketch = useSketch(element);
  const geometryRef = useRef<SVGGElement>(null);
  const textRef = useRef<EditorRef>(null);
  const [textContent] = useState(text.content);

  const { isMoveArrowClosing, activeConnectId, arrowConnectPoints, arrowConnectExtendPoints } =
    useDropArrow(element);

  const [resizePoints] = useMemo(() => {
    const resizePoints = PointUtil.getResizePointFromRect({
      x,
      y,
      width,
      height,
    });

    return [resizePoints];
  }, [x, y, width, height]);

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

  const addEditingElement = useMemoizedFn(() => {
    board.isEditingElements = [...board.isEditingElements.filter(eid => eid !== id), id];
  });

  const removeEditingElement = useMemoizedFn(() => {
    board.isEditingElements = board.isEditingElements.filter(eid => eid !== id);
  });

  const finishEditing = useMemoizedFn(() => {
    setIsEditing(false);
    removeEditingElement();
    textRef.current?.deselect();
    board.apply(
      [
        {
          type: "set_selection",
          properties: board.selection,
          newProperties: {
            selectArea: null,
            selectedElements: [element],
          },
        },
      ],
      false
    );
  });

  const handleOnFocus = useMemoizedFn(() => {
    board.document?.splitHistory();
    setIsEditing(true);
    addEditingElement();
  });

  const handleOnBlur = useMemoizedFn(() => {
    board.document?.splitHistory();
    // 延迟设为 readonly
    setTimeout(() => {
      setIsEditing(false);
      removeEditingElement();
      textRef.current?.deselect();
    }, 100);
  });

  const handleDbClick = useMemoizedFn((e: MouseEvent) => {
    // 锁定的形状不进入文字编辑，双击交给画布（如进入组）
    if (element.locked) return;
    e.stopPropagation();
    setIsEditing(true);
    addEditingElement();
    setTimeout(() => {
      textRef.current?.focus();
    });
    board.apply(
      [
        {
          type: "set_selection",
          properties: board.selection,
          newProperties: {
            selectArea: null,
            selectedElements: [],
          },
        },
      ],
      false
    );
  });

  const handlePointerDown = useMemoizedFn((e: MouseEvent) => {
    // 禁止移动元素，需要选中文字
    if (isEditing) {
      e.stopPropagation();
    }
  });

  const handleTextContentChange = useMemoizedFn((content: Descendant[]) => {
    if (element.locked || board.readonly) return;
    const path = PathUtil.getPathByElement(board, element);
    if (!path) return;
    const nextText = {
      ...text,
      content,
    };
    board.apply(
      [
        {
          type: "set_node",
          path,
          properties: { text: element.text },
          newProperties: { text: nextText },
        },
      ],
      false
    );
  });

  const geometryHotkeyConfigs = useMemo<IHotKeyConfig[]>(
    () => [
      {
        hotKey: "enter",
        action: (_editor, event) => {
          if (!isEditing) return;
          if (event.nativeEvent.isComposing) return;
          if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;

          event.preventDefault();
          event.stopPropagation();
          finishEditing();
        },
      },
    ],
    [finishEditing, isEditing]
  );

  useEffect(() => {
    const container = geometryRef.current;
    if (!container) return;

    container.addEventListener("dblclick", handleDbClick);
    container.addEventListener("pointerdown", handlePointerDown);

    return () => {
      if (container) {
        container.removeEventListener("dblclick", handleDbClick);
        container.removeEventListener("pointerdown", handlePointerDown);
      }
    };
  }, [handleDbClick, handlePointerDown]);

  return (
    <g ref={geometryRef}>
      <svg
        className={styles.svgContainer}
        key={id}
        x={x}
        y={y}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
      >
        {/* 翻转只镜像轮廓，文字在下方的 foreignObject 里保持正向 */}
        <g transform={flipTransform(element, { x: 0, y: 0, width, height })}>
          {sketch.enabled ? (
            <SketchGeometry element={element} width={width} height={height} sketch={sketch} />
          ) : (
            <GeometryRenderer
              element={element}
              width={width}
              height={height}
              fill={fill}
              fillOpacity={fillOpacity}
              stroke={stroke}
              strokeWidth={strokeWidth}
              strokeOpacity={strokeOpacity}
            />
          )}
        </g>
      </svg>
      {useSimplifiedLabel && !emptyLabel && width > 28 && height > 20 && (
        <rect
          x={x + width * 0.22}
          y={y + height / 2 - 4}
          width={width * 0.56}
          height={8}
          rx={4}
          fill={color && color !== "currentColor" ? color : "var(--tau-ink-1)"}
          opacity={0.25}
          className="pointer-events-none"
        />
      )}
      {showEditor && (
        <foreignObject x={x} y={y} width={width} height={height} className="border-none">
          <div
            className={classnames(
              styles.textContainer,
              styles[text.align],
              {
                [styles.readonly]: !isEditing,
              },
              handTextClass(sketch)
            )}
            style={{ color, ...fontScaleStyle(resolveFontScale(element)) }}
          >
            {/* 图形可单独指定文字明暗（深色填充配浅色字），未指定时跟随宿主 */}
            <EditorThemeOverride mode={theme}>
              <Editor
                document={collaborativeDocument}
                showDragHandle={false}
                kit={textBinding.kit()}
                ref={textRef}
                initValue={textContent}
                onFocus={handleOnFocus}
                onBlur={handleOnBlur}
                readonly={
                  !isEditing ||
                  element.locked ||
                  board.readonly ||
                  Boolean(board.document && !collaborativeDocument)
                }
                onChange={board.document ? undefined : handleTextContentChange}
                hotkeyConfigs={geometryHotkeyConfigs}
              />
            </EditorThemeOverride>
          </div>
        </foreignObject>
      )}
      <If condition={isSelected}>
        <g>
          <rect
            x={x}
            y={y}
            width={width}
            height={height}
            fillOpacity={SELECT_RECT_FILL_OPACITY}
            stroke={SELECT_RECT_STROKE}
            strokeWidth={SELECT_RECT_STROKE_WIDTH}
            style={{ pointerEvents: "none" }}
          />
          {Object.entries(resizePoints).map(([position, point]) => (
            <ResizeCircle
              key={position}
              cx={point.x}
              cy={point.y}
              r={RESIZE_CIRCLE_RADIUS}
              fill={RESIZE_CIRCLE_FILL}
              position={position as EHandlerPosition}
              onResizeStart={handleOnResizeStart}
              onResize={handleOnResize}
              onResizeEnd={handleOnResizeEnd}
            />
          ))}
        </g>
      </If>
      <ArrowConnectPointGroup
        element={element}
        points={arrowConnectExtendPoints}
        isSelected={isSelected}
        disabled={isMoveArrowClosing}
      />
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
});

export default Geometry;
