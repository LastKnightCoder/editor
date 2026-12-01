import { memo, useCallback, useMemo, useSyncExternalStore } from "react";
import { SELECT_RECT_STROKE, SELECT_RECT_STROKE_WIDTH } from "../../constants";
import { useBoard, useSelection } from "../../hooks";
import {
  collectGroupMembers,
  getSelectedGroupBounds,
  GroupSelectionBounds as GroupBounds,
} from "../../utils";

/** 进入组时组范围框向外留的距离（画布单位） */
const ENTERED_PADDING = 6;

const GroupSelectionBounds = memo(() => {
  const board = useBoard();
  const selection = useSelection();
  const subscribe = useCallback(
    (notify: () => void) => {
      board.on("internal:entered-group-change", notify);
      return () => board.off("internal:entered-group-change", notify);
    },
    [board]
  );
  const enteredGroupId = useSyncExternalStore(subscribe, () => board.enteredGroupId);

  const groupRects = useMemo(() => {
    if (!selection) return [] as GroupBounds[];
    return getSelectedGroupBounds(board, selection.selectedElements);
  }, [board, selection]);

  // 进入组后仍画出组的范围，提示当前在组内编辑；随选区一起更新
  const enteredRect = useMemo(() => {
    const groupId = selection ? enteredGroupId : null;
    if (!groupId) return null;
    const boxes = collectGroupMembers(board, groupId).flatMap(member => {
      const box = board.getBounds(member);
      return box ? [box] : [];
    });
    if (boxes.length === 0) return null;
    return {
      groupId,
      minX: Math.min(...boxes.map(box => box.minX)),
      minY: Math.min(...boxes.map(box => box.minY)),
      maxX: Math.max(...boxes.map(box => box.maxX)),
      maxY: Math.max(...boxes.map(box => box.maxY)),
    };
  }, [board, selection, enteredGroupId]);

  if (groupRects.length === 0 && !enteredRect) return null;

  return (
    <g style={{ pointerEvents: "none" }}>
      {groupRects.map(rect => (
        <rect
          key={rect.groupId}
          x={rect.minX}
          y={rect.minY}
          width={Math.max(1, rect.maxX - rect.minX)}
          height={Math.max(1, rect.maxY - rect.minY)}
          fill={"transparent"}
          stroke={SELECT_RECT_STROKE}
          strokeWidth={SELECT_RECT_STROKE_WIDTH}
          strokeDasharray={"8 5"}
          rx={4}
          ry={4}
        />
      ))}
      {enteredRect && (
        <rect
          x={enteredRect.minX - ENTERED_PADDING}
          y={enteredRect.minY - ENTERED_PADDING}
          width={Math.max(1, enteredRect.maxX - enteredRect.minX + ENTERED_PADDING * 2)}
          height={Math.max(1, enteredRect.maxY - enteredRect.minY + ENTERED_PADDING * 2)}
          fill="transparent"
          stroke={SELECT_RECT_STROKE}
          strokeWidth={SELECT_RECT_STROKE_WIDTH}
          strokeDasharray="4 4"
          strokeOpacity={0.6}
          rx={6}
          ry={6}
        />
      )}
    </g>
  );
});

export default GroupSelectionBounds;
