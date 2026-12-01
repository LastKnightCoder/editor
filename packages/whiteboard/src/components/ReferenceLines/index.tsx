import { memo, useSyncExternalStore } from "react";
import type Board from "../../Board";
import type { SnapGuide } from "../../utils/snap/SnapGeometry";
import GradientLine from "../GradientLine";

// 等距测距线两端短横的长度（屏幕像素）
const GAP_TICK_PX = 8;
// 间距数字的字号与离线距离（屏幕像素）
const GAP_LABEL_PX = 11;
const GAP_LABEL_OFFSET_PX = 6;

/** 等距测距线：沿间距方向的实线，两端各一条垂直短横，旁边标出间距（画布单位，取整） */
const GapGuide = ({
  guide,
  tick,
  strokeWidth,
  zoom,
}: {
  guide: SnapGuide;
  tick: number;
  strokeWidth: number;
  zoom: number;
}) => {
  const half = tick / 2;
  const isHorizontal = guide.axis === "x";
  const ends = [
    [guide.x1, guide.y1],
    [guide.x2, guide.y2],
  ];
  const length = Math.round(Math.abs(isHorizontal ? guide.x2 - guide.x1 : guide.y2 - guide.y1));
  const offset = GAP_LABEL_OFFSET_PX / zoom;
  const label = isHorizontal
    ? { x: (guide.x1 + guide.x2) / 2, y: guide.y1 - offset, anchor: "middle" as const }
    : { x: guide.x1 + offset, y: (guide.y1 + guide.y2) / 2, anchor: "start" as const };
  return (
    <g stroke="var(--tau-accent)" strokeWidth={strokeWidth}>
      <line x1={guide.x1} y1={guide.y1} x2={guide.x2} y2={guide.y2} />
      <text
        x={label.x}
        y={label.y}
        textAnchor={label.anchor}
        dominantBaseline={isHorizontal ? "auto" : "middle"}
        fill="var(--tau-accent)"
        stroke="none"
        fontSize={GAP_LABEL_PX / zoom}
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        {length}
      </text>
      {ends.map(([x, y], index) =>
        isHorizontal ? (
          <line key={index} x1={x} y1={y - half} x2={x} y2={y + half} />
        ) : (
          <line key={index} x1={x - half} y1={y} x2={x + half} y2={y} />
        )
      )}
    </g>
  );
};

interface ReferenceLinesProps {
  board: Board;
  zoom: number;
}

/**
 * 渲染吸附参考线：直接订阅 board.snap，避免参考线变化带动整块画板重渲染
 */
const ReferenceLines = memo((props: ReferenceLinesProps) => {
  const { board, zoom } = props;
  const guides = useSyncExternalStore(board.snap.subscribe, board.snap.getGuides);

  if (guides.length === 0) {
    return null;
  }

  const tick = GAP_TICK_PX / zoom;

  return (
    <g>
      {guides.map(guide =>
        guide.kind === "gap" ? (
          <GapGuide key={guide.key} guide={guide} tick={tick} strokeWidth={1 / zoom} zoom={zoom} />
        ) : (
          <GradientLine
            key={guide.key}
            gradientId={`snap-guide-${guide.key}`}
            x1={guide.x1}
            y1={guide.y1}
            x2={guide.x2}
            y2={guide.y2}
            startColor="var(--tau-accent)"
            stopColor="var(--tau-accent)"
            strokeWidth={2 / zoom}
            strokeDasharray={`${5 / zoom}, ${5 / zoom}`}
          />
        )
      )}
    </g>
  );
});

export default ReferenceLines;
