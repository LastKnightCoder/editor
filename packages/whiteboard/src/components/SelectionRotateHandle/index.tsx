import { memo, useRef, useState, useSyncExternalStore } from "react";
import { SELECT_RECT_STROKE, SELECT_RECT_STROKE_WIDTH } from "../../constants";
import { SELECT_TOOL_ID } from "../../constants/tools";
import {
  useActiveTool,
  useBoard,
  useBoardState,
  usePresentationState,
  useReadonly,
  useSelection,
  useZoom,
} from "../../hooks";
import { useResize } from "../../hooks/useResize";
import { PathUtil, getRotateTargets, getWholeGroupId } from "../../utils";
import {
  boxCenter,
  builtinRotation,
  normalizeDegrees,
  rotateBoxAround,
  rotatePoint,
  snapRotation,
} from "../../utils/tilt";
import type Board from "../../Board";
import type { BoardElement, Operation, Point } from "../../types";
import type { BBox } from "../../types/resize";

// 手柄离选框上沿的距离、半径与角度标签字号（屏幕像素）
const HANDLE_OFFSET_PX = 26;
const HANDLE_RADIUS_PX = 6;
const LABEL_PX = 11;

type Box = BBox & { rotation: number };

const angleOf = (point: Point, center: Point) =>
  (Math.atan2(point.y - center.y, point.x - center.x) * 180) / Math.PI;

/** 多选的外接框：按各元素旋转后的包围盒取并集 */
function unionBox(board: Board, elements: readonly BoardElement[]): Box | null {
  const boxes = elements.flatMap(element => {
    const bounds = board.getBounds(element);
    return bounds ? [bounds] : [];
  });
  if (boxes.length === 0) return null;
  const minX = Math.min(...boxes.map(box => box.minX)),
    minY = Math.min(...boxes.map(box => box.minY));
  return {
    x: minX,
    y: minY,
    width: Math.max(...boxes.map(box => box.maxX)) - minX,
    height: Math.max(...boxes.map(box => box.maxY)) - minY,
    rotation: 0,
  };
}

interface RotateSession {
  pivot: Point;
  startAngle: number;
  starts: BoardElement[];
  /** 多选时旋转开始那一刻的外接框，拖动中随角度整体转动 */
  frame: Box | null;
}

/**
 * 选区上方的旋转手柄：单选画在元素自身方向的上沿，多选与整组画在外接框上沿并画出外接框。
 * 拖动复用缩放手势（预览只写 set_node，松手合成一步撤销）。
 */
const SelectionRotateHandle = memo(() => {
  const board = useBoard();
  const selection = useSelection();
  const zoom = useZoom();
  const activeTool = useActiveTool();
  const readonly = useReadonly();
  const { isPresentationMode } = usePresentationState();
  const { movingStore } = useBoardState();
  const moving = useSyncExternalStore(movingStore.subscribe, movingStore.getBoardMoving);
  const handleRef = useRef<SVGGElement>(null);
  const session = useRef<RotateSession | null>(null);
  const [rotating, setRotating] = useState<{ angle: number; delta: number } | null>(null);

  const onResizeStart = (start: Point) => {
    const targets = getRotateTargets(board, board.selection.selectedElements);
    if (targets.length === 0) return;
    const frame = targets.length > 1 ? unionBox(board, targets) : null;
    const pivot = frame ? boxCenter(frame) : boxCenter(targets[0] as BoardElement & BBox);
    session.current = { pivot, startAngle: angleOf(start, pivot), starts: targets, frame };
    setRotating({ angle: frame ? 0 : builtinRotation(targets[0]), delta: 0 });
  };

  const onResize = (_start: Point, end: Point, stepped?: boolean) => {
    const current = session.current;
    if (!current) return;
    let delta = normalizeDegrees(angleOf(end, current.pivot) - current.startAngle);
    if (current.frame) delta = snapRotation(delta, !!stepped);
    else {
      const from = builtinRotation(current.starts[0]);
      delta = snapRotation(from + delta, !!stepped) - from;
    }
    const nextElements = current.starts.map(element =>
      rotateBoxAround(
        element as BoardElement & BBox,
        current.pivot,
        delta,
        builtinRotation(element)
      )
    );
    const ops: Operation[] = [];
    nextElements.forEach(next => {
      const path = PathUtil.getPathByElement(board, next);
      const node = path && PathUtil.getElementByPath(board, path);
      if (!path || !node) return;
      ops.push({
        type: "set_node",
        path,
        properties: { x: node.x, y: node.y, rotation: node.rotation },
        newProperties: { x: next.x, y: next.y, rotation: next.rotation },
      });
    });
    const nextById = new Map(nextElements.map(element => [element.id, element as BoardElement]));
    ops.push({
      type: "set_selection",
      properties: board.selection,
      newProperties: {
        selectArea: null,
        selectedElements: board.selection.selectedElements.map(
          element => nextById.get(element.id) ?? element
        ),
      },
    });
    board.apply(ops, false);
    setRotating({
      angle: current.frame ? normalizeDegrees(delta) : nextElements[0].rotation,
      delta,
    });
  };

  const onResizeEnd = () => {
    session.current = null;
    setRotating(null);
  };

  useResize({ ref: handleRef, onResizeStart, onResize, onResizeEnd });

  const targets = selection ? getRotateTargets(board, selection.selectedElements) : [];
  const visible =
    targets.length > 0 &&
    !moving &&
    !readonly &&
    activeTool === SELECT_TOOL_ID &&
    board.isEditingElements.length === 0 &&
    !isPresentationMode;

  // 单选：元素自身方向；多选：旋转中沿用开始时的外接框并整体转动，否则取当前外接框
  const frame: Box | null = !visible
    ? null
    : targets.length === 1
      ? { ...(targets[0] as BoardElement & BBox), rotation: builtinRotation(targets[0]) }
      : session.current?.frame
        ? { ...session.current.frame, rotation: rotating?.delta ?? 0 }
        : unionBox(board, targets);
  const center = frame ? boxCenter(frame) : { x: 0, y: 0 };
  const offset = HANDLE_OFFSET_PX / zoom;
  const radius = HANDLE_RADIUS_PX / zoom;
  const topCenter = frame ? { x: center.x, y: frame.y } : center;
  const handle = frame
    ? rotatePoint({ x: center.x, y: frame.y - offset }, center, frame.rotation)
    : center;
  const stem = frame ? rotatePoint(topCenter, center, frame.rotation) : center;
  const showFrame = !!frame && targets.length > 1 && !getWholeGroupId(board, targets);

  return (
    <g data-export-ignore="true">
      {showFrame && frame && (
        <rect
          x={frame.x}
          y={frame.y}
          width={frame.width}
          height={frame.height}
          fill="transparent"
          stroke={SELECT_RECT_STROKE}
          strokeWidth={SELECT_RECT_STROKE_WIDTH}
          transform={`rotate(${frame.rotation} ${center.x} ${center.y})`}
          style={{ pointerEvents: "none" }}
        />
      )}
      {frame && (
        <line
          x1={stem.x}
          y1={stem.y}
          x2={handle.x}
          y2={handle.y}
          stroke={SELECT_RECT_STROKE}
          strokeWidth={SELECT_RECT_STROKE_WIDTH}
          style={{ pointerEvents: "none" }}
        />
      )}
      {/* 手柄常驻挂载，手势监听只在挂载时绑定一次；不可旋转时隐藏 */}
      <g
        ref={handleRef}
        data-rotate-handle
        aria-hidden={!frame}
        style={{ display: frame ? undefined : "none", cursor: rotating ? "grabbing" : "grab" }}
      >
        <circle cx={handle.x} cy={handle.y} r={radius * 2} fill="transparent" />
        <circle
          cx={handle.x}
          cy={handle.y}
          r={radius}
          fill="var(--tau-bg-surface)"
          stroke={SELECT_RECT_STROKE}
          strokeWidth={SELECT_RECT_STROKE_WIDTH}
        />
      </g>
      {rotating && frame && (
        <text
          x={handle.x}
          y={handle.y - radius * 2}
          textAnchor="middle"
          fill="var(--tau-accent)"
          fontSize={LABEL_PX / zoom}
          style={{ pointerEvents: "none", fontVariantNumeric: "tabular-nums" }}
        >
          {`${Math.round(rotating.angle)}°`}
        </text>
      )}
    </g>
  );
});

export default SelectionRotateHandle;
