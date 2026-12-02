import { memo, useEffect, useState, useReducer } from "react";
import type Board from "../../Board";
import { getBoardFindElement } from "../../utils/findViewState";
import {
  FIND_HIGHLIGHT_EVENT,
  getBoardFindHighlight,
  type BoardFindHighlightState,
} from "../../utils/findHighlightState";

/**
 * 画布内查找外框高亮层：
 * - 普通命中：淡琥珀描边 + 轻底
 * - 当前命中：暖陶土橙强调描边（--tau-accent）
 * 与 CSS.highlights 字级高亮配合，兜底低缩放骨架态、刚展开的折叠节点与公式源码命中。
 */
const FindHighlightLayer = memo(({ board, zoom }: { board: Board; zoom: number }) => {
  const [state, setState] = useState<BoardFindHighlightState>(() => getBoardFindHighlight(board));
  const [, refresh] = useReducer((value: number) => value + 1, 0);

  useEffect(() => {
    const sync = () => setState(getBoardFindHighlight(board));
    sync();
    board.on(FIND_HIGHLIGHT_EVENT, sync);
    const onChange = () => {
      if (getBoardFindHighlight(board).matchedIds.size) refresh();
    };
    board.on("value:change", onChange);
    return () => {
      board.off(FIND_HIGHLIGHT_EVENT, sync);
      board.off("value:change", onChange);
    };
  }, [board]);

  if (state.matchedIds.size === 0) return null;

  const invZoom = 1 / Math.max(zoom, 0.15);
  const pad = 4 * invZoom;
  const radius = 8 * invZoom;

  return (
    <g data-layer="find-highlights" data-export-ignore="true" pointerEvents="none">
      {[...state.matchedIds].map(id => {
        const element = getBoardFindElement(board, id);
        if (!element) return null;
        const bounds = board.getBounds(element);
        if (!bounds) return null;
        const isCurrent = id === state.currentId;
        const width = Math.max(1, bounds.maxX - bounds.minX);
        const height = Math.max(1, bounds.maxY - bounds.minY);
        return (
          <rect
            key={id}
            data-find-highlight-id={id}
            data-find-current={isCurrent ? "true" : undefined}
            x={bounds.minX - pad}
            y={bounds.minY - pad}
            width={width + pad * 2}
            height={height + pad * 2}
            rx={radius}
            ry={radius}
            fill={isCurrent ? "var(--tau-accent-soft)" : "var(--tau-tag-4-soft)"}
            fillOpacity={isCurrent ? 0.35 : 0.22}
            stroke={isCurrent ? "var(--tau-accent)" : "var(--tau-tag-4)"}
            strokeWidth={(isCurrent ? 2.5 : 1.75) * invZoom}
          />
        );
      })}
    </g>
  );
});

FindHighlightLayer.displayName = "FindHighlightLayer";

export default FindHighlightLayer;
