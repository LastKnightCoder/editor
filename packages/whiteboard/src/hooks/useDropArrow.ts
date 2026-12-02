import { useMemoizedFn } from "ahooks";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ARROW_CONNECT_ID, ARROW_DROP_PROXIMITY_RADIUS } from "../constants";
import { CommonPlugin, type CommonElement } from "../plugins/CommonPlugin";
import { Point } from "../types";
import { resolveConnectPointOwner } from "../utils/ConnectPointOwner";
import { boxCenter, rotatePoint, tiltedBounds } from "../utils/tilt";
import { useBoard } from "./useBoard";
import { useBoardState } from "./useBoardState";

interface DropArrowOptions {
  /**
   * 容器元素（如 Frame）：内部空白让给子元素，仅靠近边框时成为连接目标；
   * 不提供居中连接点——中心位于内部空白区，按此规则无法到达且常被子元素覆盖
   */
  container?: boolean;
}

/** 注册元素为箭头连接目标（悬停连接点与拖动落点共用一份候选），并在拖动箭头时判定自己是否为落点 */
export const useDropArrow = (
  element: CommonElement,
  { container = false }: DropArrowOptions = {}
) => {
  const { x, y, width, height, id } = element;

  const [isMoveArrowClosing, setIsMoveArrowClosing] = useState(false);
  const [activeConnectId, setActiveConnectId] = useState("");
  const board = useBoard();
  const { connectPointOwnerStore } = useBoardState();
  const wasClosingRef = useRef(false);

  const [arrowConnectPoints, arrowConnectExtendPoints] = useMemo(() => {
    const withoutCenterIfContainer = <T extends { connectId: string }>(points: T[]) =>
      container ? points.filter(({ connectId }) => connectId !== ARROW_CONNECT_ID.CENTER) : points;
    return [
      withoutCenterIfContainer(CommonPlugin.getArrowConnectPoints(element)),
      withoutCenterIfContainer(CommonPlugin.getArrowConnectExtendPoints(element)),
    ];
  }, [container, element]);

  // 连接点按未倾斜的框求出、画在倾斜组内；交给落点判定与箭头吸附的要换成画布坐标
  const rotation = board.getRotation(element);
  const { ownerBounds, worldConnectPoints } = useMemo(() => {
    const box = { x, y, width, height };
    if (!rotation) return { ownerBounds: box, worldConnectPoints: arrowConnectPoints };
    const center = boxCenter(box);
    const bounds = tiltedBounds(box, rotation);
    return {
      ownerBounds: {
        x: bounds.minX,
        y: bounds.minY,
        width: bounds.maxX - bounds.minX,
        height: bounds.maxY - bounds.minY,
      },
      worldConnectPoints: arrowConnectPoints.map(item => ({
        ...item,
        point: rotatePoint(item.point, center, rotation),
      })),
    };
  }, [arrowConnectPoints, height, rotation, width, x, y]);

  useLayoutEffect(() => {
    if (!connectPointOwnerStore) return;
    return connectPointOwnerStore.register(id, { bounds: ownerBounds, container });
  }, [connectPointOwnerStore, container, id, ownerBounds]);

  const handleArrowMove = useMemoizedFn((data: { currentPoint: Point }) => {
    const { currentPoint } = data;
    const ownerId = connectPointOwnerStore
      ? connectPointOwnerStore.resolveAt(currentPoint, ARROW_DROP_PROXIMITY_RADIUS)
      : resolveConnectPointOwner(
          [[id, { bounds: ownerBounds, container }]],
          currentPoint,
          ARROW_DROP_PROXIMITY_RADIUS
        );
    const isDropTarget = ownerId === id;
    const wasClosing = wasClosingRef.current;
    wasClosingRef.current = isDropTarget;
    setIsMoveArrowClosing(isDropTarget);
    if (isDropTarget) {
      board.emit("tau.arrow.add-closing-elements", {
        element,
        connectPoints: worldConnectPoints,
        rotation,
      });
    } else if (wasClosing) {
      board.emit("tau.arrow.remove-closing-elements", {
        element,
        connectPoints: worldConnectPoints,
      });
      setActiveConnectId("");
    }
  });

  const handleArrowMoveEnd = useMemoizedFn(() => {
    wasClosingRef.current = false;
    setIsMoveArrowClosing(false);
    setActiveConnectId("");
  });

  const handleArrowDroped = useMemoizedFn(
    ({ elementId, connectId }: { elementId: string; connectId: string }) => {
      if (!isMoveArrowClosing || id !== elementId) {
        setActiveConnectId("");
        return;
      }
      setActiveConnectId(connectId);
    }
  );

  useEffect(() => {
    board.on("tau.arrow.update", handleArrowMove);
    board.on("tau.arrow.move-end", handleArrowMoveEnd);
    board.on("tau.arrow.drop", handleArrowDroped);

    return () => {
      board.off("tau.arrow.update", handleArrowMove);
      board.off("tau.arrow.move-end", handleArrowMoveEnd);
      board.off("tau.arrow.drop", handleArrowDroped);
    };
  }, [handleArrowMove, handleArrowMoveEnd, handleArrowDroped, board]);

  return {
    isMoveArrowClosing,
    activeConnectId,
    arrowConnectPoints,
    arrowConnectExtendPoints,
  };
};
