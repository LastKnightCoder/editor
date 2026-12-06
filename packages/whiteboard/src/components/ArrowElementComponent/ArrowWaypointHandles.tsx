import { memo, useEffect, useMemo, useRef } from "react";
import { useMemoizedFn } from "ahooks";
import { isEqual } from "lodash";
import { useBoard, useZoom } from "../../hooks";
import { ArrowElement, EArrowLineType, Point } from "../../types";
import { ArrowUtil, BoardUtil, PathUtil } from "../../utils";
import { getOrthogonalEdgeNormal } from "../../utils/ArrowUtil";
import {
  dragOrthogonalSegment,
  getDraggableOrthogonalSegments,
} from "../../utils/orthogonalWaypoints";

interface ArrowWaypointHandlesProps {
  arrowElement: ArrowElement;
  resolvedPoints: readonly Point[];
  sourceRotation: number;
  targetRotation: number;
}

const ArrowWaypointHandles = memo((props: ArrowWaypointHandlesProps) => {
  const { arrowElement, resolvedPoints, sourceRotation, targetRotation } = props;
  const board = useBoard();
  const zoom = useZoom();
  const cancelRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancelRef.current?.(), [board]);

  const handleSegmentPointerDown = useMemoizedFn(
    (segIndex: number, _orientation: string, event: React.PointerEvent) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      const arrow = BoardUtil.getElementById(board, arrowElement.id) as ArrowElement | null;
      if (!arrow || arrow.type !== "arrow") return;
      const find = (id: string) => BoardUtil.getElementById(board, id);
      const basePoints = ArrowUtil.getCachedOrthogonalPoints(board, find, arrow);
      const rotations = ArrowUtil.getBoundRotations(board, find, arrow);
      const flags = ArrowUtil.getOrthogonalStubFlags(arrow, rotations);
      const a = basePoints[segIndex],
        b = basePoints[segIndex + 1];
      if (!a || !b) return;
      const horizontal = Math.abs(a.y - b.y) <= 0.5;
      const baseCoord = horizontal ? a.y : a.x;
      const interior = basePoints.slice(flags.hasTiltedStart ? 2 : 1, flags.hasTiltedEnd ? -2 : -1);
      cancelRef.current = board.interactions.startArrowEdit(event.nativeEvent, arrow, {
        update: (original, last, start, point, input) => {
          const next = dragOrthogonalSegment({
            basePoints,
            segIndex,
            targetCoord: baseCoord + (horizontal ? point.y - start.y : point.x - start.x),
            ...flags,
            sourceNormal: flags.hasTiltedStart
              ? null
              : getOrthogonalEdgeNormal(arrow.source.connectId, arrow.source.customOffset),
            targetNormal: flags.hasTiltedEnd
              ? null
              : getOrthogonalEdgeNormal(arrow.target.connectId, arrow.target.customOffset),
            zoom: board.viewPort.zoom,
            skipSnap: input.altKey,
          });
          return {
            ...last,
            points: original.points,
            waypoints: isEqual(next ?? [], interior) ? original.waypoints : next,
          };
        },
        onEnd: () => {
          cancelRef.current = undefined;
        },
      });
    }
  );

  const handleResetRoute = useMemoizedFn((event: React.MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    const arrow = BoardUtil.getElementById(board, arrowElement.id) as ArrowElement | null;
    if (!arrow || arrow.locked || !board.captureSubmission(arrow)() || !arrow.waypoints?.length)
      return;
    const path = PathUtil.getPathByElement(board, arrow);
    if (path)
      board.apply({
        type: "set_node",
        path,
        properties: { waypoints: arrow.waypoints },
        newProperties: { waypoints: undefined },
      });
  });

  const segments = useMemo(() => {
    if (arrowElement.lineType !== EArrowLineType.ORTHOGONAL || arrowElement.points.length !== 2)
      return [];
    return getDraggableOrthogonalSegments(resolvedPoints, {
      ...ArrowUtil.getOrthogonalStubFlags(arrowElement, { sourceRotation, targetRotation }),
      zoom,
    });
  }, [arrowElement, resolvedPoints, sourceRotation, targetRotation, zoom]);

  if (segments.length === 0) return null;

  const invScale = 1 / (Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
  const longSize = 16 * invScale;
  const shortSize = 6 * invScale;
  const hitLong = 24 * invScale;
  const hitShort = 16 * invScale;
  const radius = 3 * invScale;
  const strokeWidth = 1.5 * invScale;

  return (
    <g>
      {segments.map(seg => {
        const isHorizontal = seg.orientation === "horizontal";
        const width = isHorizontal ? longSize : shortSize;
        const height = isHorizontal ? shortSize : longSize;
        const hitW = isHorizontal ? hitLong : hitShort;
        const hitH = isHorizontal ? hitShort : hitLong;

        return (
          <g
            key={seg.segIndex}
            data-waypoint-handle=""
            data-seg-index={seg.segIndex}
            style={{ cursor: isHorizontal ? "ns-resize" : "ew-resize" }}
            onPointerDown={e => handleSegmentPointerDown(seg.segIndex, seg.orientation, e)}
            onClick={e => e.stopPropagation()}
            onDoubleClick={handleResetRoute}
          >
            <rect
              x={seg.midpoint.x - hitW / 2}
              y={seg.midpoint.y - hitH / 2}
              width={hitW}
              height={hitH}
              fill="transparent"
            />
            <rect
              x={seg.midpoint.x - width / 2}
              y={seg.midpoint.y - height / 2}
              width={width}
              height={height}
              rx={radius}
              ry={radius}
              fill="var(--tau-bg-surface)"
              stroke="var(--tau-accent)"
              strokeWidth={strokeWidth}
            />
          </g>
        );
      })}
    </g>
  );
});

export default ArrowWaypointHandles;
