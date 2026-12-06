import { memo, useRef, useEffect } from "react";
import { useMemoizedFn } from "ahooks";
import { ArrowElement, Point } from "../../types";
import { useBoard, useMoveArrow } from "../../hooks";

interface ArrowActivePointProps {
  arrowElement: ArrowElement;
  point: Point;
  innerSize?: number;
  innerFill?: string;
  outerSize?: number;
  outerFill?: string;
  index: number;
}

const ArrowActivePoint = memo((props: ArrowActivePointProps) => {
  const {
    point,
    innerSize = 3,
    innerFill = "#FFFFFF",
    outerSize = 5,
    outerFill,
    index,
    arrowElement,
  } = props;
  const board = useBoard();
  const isMoved = useRef(false);
  const currentPoint = useRef<Point | null>(null);
  const cancelRef = useRef<(() => void) | undefined>(undefined);
  const { getUpdateArrowElement, setAltMode } = useMoveArrow({ isMoved, currentPoint });
  useEffect(() => () => cancelRef.current?.(), [board]);

  const handlePointerDown = useMemoizedFn((event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    cancelRef.current = board.interactions.startArrowEdit(event.nativeEvent, arrowElement, {
      update: (_original, last, _start, point, input) => {
        isMoved.current = true;
        currentPoint.current = point;
        setAltMode(input.altKey);
        board.emit("tau.arrow.update", { arrow: last, currentPoint: point });
        return getUpdateArrowElement(last, point, index);
      },
      onEnd: () => {
        cancelRef.current = undefined;
        isMoved.current = false;
        currentPoint.current = null;
        board.emit("tau.arrow.move-end");
      },
    });
  });

  return (
    <g onPointerDown={handlePointerDown}>
      <circle cx={point.x} cy={point.y} r={outerSize} fill={outerFill} />
      <circle cx={point.x} cy={point.y} r={innerSize} fill={innerFill} />
    </g>
  );
});

export default ArrowActivePoint;
