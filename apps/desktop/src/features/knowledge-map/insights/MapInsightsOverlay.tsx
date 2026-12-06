/**
 * 洞见视图叠在地图上的那一层：标记按顺序画出来（呼应蓝弧线、问了没写黄虚线圈「?」、重复灰点线、
 * 矛盾红波浪线、缺一环链 + 虚线空位、同一思路淡紫圈、还缺主题名下的淡注），全局层有发现的主题名后一个小点。
 *
 * 选中一处时其余标记降淡，涉及的每篇笔记加一圈强调并在旁边标出标题。
 *
 * 落在节点上的圈与点按节点此刻的半径缩放（放大地图时跟着变大）；地图放大到自己画节点标题时，
 * 涉及笔记的标题签不再重复画。
 *
 * 坐标随地图平移缩放：订阅 LinkGraph 的每帧回调，按帧重新算一遍（每层最多 6 处，开销可以忽略）。
 * 容器不接指针事件，只有标记与主题名的点击区接。
 */

import { useEffect, useState, type CSSProperties } from "react";
import { cn } from "@tau/ui";
import type { GraphOverlayApi } from "@/components/LinkGraph";
import type { KnowledgeMark } from "@/types/knowledge-insights";
import { MARK_META, endpointKey, markGeometry, topicLabelPoint, type Point } from "./model";

import { useMapInsightsI18n } from "./i18n";

/** 每处标记依次出现的间隔 */
export const DRAW_STAGGER_MS = 320;
const DRAW_LEAD_MS = 250;

export interface OverlayTopic {
  topicId: number;
  label: string;
}

export interface OverlayMarkEntry {
  key: string;
  topicId: number | null;
  mark: KnowledgeMark;
}

export interface MapInsightsOverlayProps {
  api: GraphOverlayApi;
  /** 要在画布上画出的标记列表（支持全局 + 多主题平铺展示，key 唯一） */
  entries: OverlayMarkEntry[];
  topicByLabel: (label: string) => number | null;
  /** 有发现的主题（点击可过滤右侧清单） */
  topics: OverlayTopic[];
  current: string | null;
  /** 变了就重新播放画出的动画 */
  revealKey: number;
  onPick(key: string): void;
  onPickTopic(topicId: number): void;
}

/** 订阅地图重绘：一帧里多次回调只渲染一次 */
function useFrame(api: GraphOverlayApi) {
  const [, setTick] = useState(0);
  useEffect(() => {
    let raf = 0;
    const unsubscribe = api.subscribeFrame(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setTick(tick => tick + 1);
      });
    });
    return () => {
      unsubscribe();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [api]);
}

/** 节点中心的实心点：节点画大时跟着变大，至少 base */
const dotRadius = (point: Point, base: number) => Math.max(base, (point.r ?? 0) * 0.35);
/** 套在节点外的圈：比节点大一圈，至少 base */
const ringRadius = (point: Point, base: number) => Math.max(base, (point.r ?? 0) + 4);

const delay = (index: number): CSSProperties => ({
  animationDelay: `${DRAW_LEAD_MS + index * DRAW_STAGGER_MS}ms`,
});

export function MapInsightsOverlay({
  api,
  entries,
  topicByLabel,
  topics,
  current,
  revealKey,
  onPick,
  onPickTopic,
}: MapInsightsOverlayProps) {
  const { t } = useMapInsightsI18n();
  useFrame(api);
  const gapCountByTopic = new Map<number, number>();
  const askedCountByTopic = new Map<string, number>();
  const shapes = entries.map(entry => {
    const { mark, topicId } = entry;
    let gapIndex = 0;
    if (mark.kind === "gap" && topicId !== null) {
      gapIndex = gapCountByTopic.get(topicId) ?? 0;
      gapCountByTopic.set(topicId, gapIndex + 1);
    }
    let askedIndex = 0;
    if (mark.kind === "asked") {
      const key = mark.topicLabel ?? "";
      askedIndex = askedCountByTopic.get(key) ?? 0;
      askedCountByTopic.set(key, askedIndex + 1);
    }
    return {
      entry,
      mark,
      shape: markGeometry(mark, api, {
        topicId,
        topicByLabel,
        gapIndex,
        askedIndex,
      }),
    };
  });
  const currentMark = shapes.find(item => item.entry.key === current);
  const graphShowsTitles = api.scale() >= api.nodeLabelScale;
  const involved = (currentMark?.mark.ends ?? []).flatMap(end => {
    const at = api.project(endpointKey(end));
    return at ? [{ key: endpointKey(end), title: end.title, at }] : [];
  });

  return (
    <div className="absolute inset-0" data-map-insights>
      <svg key={revealKey} className="absolute inset-0 h-full w-full overflow-visible">
        {shapes.map(({ entry, mark, shape }, index) => {
          if (!shape) return null;
          const meta = MARK_META[mark.kind];
          const linked = mark.status === "linked";
          const dim = current !== null && current !== entry.key;
          const active = current === entry.key;
          const common = cn(
            "pointer-events-auto cursor-pointer transition-opacity duration-200",
            dim && "opacity-20"
          );
          const pick = () => onPick(entry.key);
          const strokeColor = linked ? "var(--tau-ok)" : meta.stroke;
          const glow = active
            ? { filter: "drop-shadow(0 0 3px var(--tau-accent-soft))" }
            : undefined;
          switch (shape.kind) {
            case "curve":
            case "line":
            case "wave":
              return (
                <g key={entry.key} className={common} onClick={pick} data-map-mark={mark.id}>
                  {/* 宽的透明描边当点击区 */}
                  <path d={shape.d} fill="none" stroke="transparent" strokeWidth={14} />
                  <path
                    d={shape.d}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={
                      active ? 2.4 : shape.kind === "line" ? 2 : shape.kind === "wave" ? 1.4 : 1.8
                    }
                    strokeLinecap="round"
                    pathLength={1}
                    strokeDasharray={
                      linked ? undefined : shape.kind === "line" ? "0.012 0.02" : "1"
                    }
                    className={shape.kind === "line" ? "animate-fadeIn" : "animate-insight-stroke"}
                    style={{ ...delay(index), ...glow }}
                  />
                  {shape.ends.map((point, i) => (
                    <circle
                      key={i}
                      cx={point.x}
                      cy={point.y}
                      r={dotRadius(point, shape.kind === "curve" ? 4.5 : 3)}
                      fill={strokeColor}
                      className="animate-fadeIn"
                      style={delay(index)}
                    />
                  ))}
                </g>
              );
            case "chain":
              return (
                <g key={entry.key} className={common} onClick={pick} data-map-mark={mark.id}>
                  <path d={shape.d} fill="none" stroke="transparent" strokeWidth={14} />
                  <path
                    d={shape.d}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={active ? 2 : 1.4}
                    pathLength={1}
                    strokeDasharray="1"
                    className="animate-insight-stroke"
                    style={{ ...delay(index), ...glow }}
                  />
                  {shape.dots.map((point, i) => (
                    <circle
                      key={i}
                      cx={point.x}
                      cy={point.y}
                      r={dotRadius(point, 3)}
                      fill="var(--tau-ink-2)"
                    />
                  ))}
                  <circle
                    cx={shape.ghost.x}
                    cy={shape.ghost.y}
                    r={Math.max(7, (shape.ghost.r ?? 0) * 0.8)}
                    fill="var(--tau-bg-surface)"
                    stroke="var(--tau-accent)"
                    strokeWidth={1.4}
                    strokeDasharray="3 2.5"
                    className="animate-insight-ring origin-center [transform-box:fill-box]"
                    style={delay(index)}
                  />
                </g>
              );
            case "rings":
              return (
                <g key={entry.key} className={common} onClick={pick} data-map-mark={mark.id}>
                  {shape.rings.map((point, i) => (
                    <g key={i}>
                      <circle
                        cx={point.x}
                        cy={point.y}
                        r={ringRadius(point, 10) + 4}
                        fill="transparent"
                      />
                      <circle
                        cx={point.x}
                        cy={point.y}
                        r={ringRadius(point, 10)}
                        fill="none"
                        stroke={strokeColor}
                        strokeWidth={active ? 2.2 : 1.5}
                        className="animate-insight-ring origin-center [transform-box:fill-box]"
                        style={{
                          animationDelay: `${DRAW_LEAD_MS + index * DRAW_STAGGER_MS + i * 150}ms`,
                          ...glow,
                        }}
                      />
                    </g>
                  ))}
                </g>
              );
            case "pin":
              return (
                <g key={entry.key} className={common} onClick={pick} data-map-mark={mark.id}>
                  <g className="animate-fadeIn" style={delay(index)}>
                    <circle
                      cx={shape.at.x}
                      cy={shape.at.y}
                      r={active ? 15 : 13}
                      fill="var(--tau-bg-surface)"
                      stroke={strokeColor}
                      strokeWidth={active ? 2 : 1.5}
                      strokeDasharray={linked ? undefined : "4 3"}
                      className="animate-insight-breathe origin-center [transform-box:fill-box]"
                      style={glow}
                    />
                    <text
                      x={shape.at.x}
                      y={shape.at.y + 5}
                      textAnchor="middle"
                      fontSize={13}
                      fontWeight={600}
                      fill={strokeColor}
                    >
                      {linked ? "✓" : "?"}
                    </text>
                  </g>
                </g>
              );
            case "note":
              return (
                <g key={entry.key} className={common} onClick={pick} data-map-mark={mark.id}>
                  <text
                    x={shape.at.x}
                    y={shape.at.y}
                    textAnchor="middle"
                    fontSize={12.5}
                    fill={active ? "var(--tau-accent-text)" : "var(--tau-ink-3)"}
                    stroke="var(--tau-bg-surface)"
                    strokeWidth={3}
                    paintOrder="stroke"
                    className="animate-fadeIn hover:fill-[var(--tau-accent-text)]"
                    style={delay(index)}
                  >
                    ＋ {mark.text}
                  </text>
                </g>
              );
          }
        })}
        {involved.map(item => (
          <circle
            key={item.key}
            cx={item.at.x}
            cy={item.at.y}
            r={ringRadius(item.at, 7)}
            fill="none"
            stroke="var(--tau-accent)"
            strokeWidth={2}
            className="animate-insight-ring origin-center [transform-box:fill-box]"
          />
        ))}
      </svg>

      {!graphShowsTitles &&
        involved.map(item => (
          <div
            key={item.key}
            className="bg-surface shadow-float text-ink-1 animate-fadeIn absolute max-w-[180px] -translate-x-1/2 -translate-y-full truncate rounded-full px-2 py-px text-[12px]"
            style={{ left: item.at.x, top: item.at.y - ringRadius(item.at, 7) - 4 }}
            data-map-involved={item.key}
          >
            {item.title}
          </div>
        ))}

      {/* 全局层：有发现的主题名可以点，名字后一个小点 */}
      {topics.map(topic => {
        const at = topicLabelPoint(api, topic.topicId);
        if (!at) return null;
        const width = Math.max(48, topic.label.length * 15 + 16);
        return (
          <button
            key={topic.topicId}
            type="button"
            title={t("insights.topicFindings", { label: topic.label })}
            onClick={() => onPickTopic(topic.topicId)}
            className="hover:bg-accent-soft/60 rounded-tau-sm pointer-events-auto absolute h-7"
            style={{ left: at.x - width / 2, top: at.y - 14, width }}
            data-map-topic={topic.topicId}
          >
            <i className="bg-accent absolute top-1/2 -right-2 size-[5px] -translate-y-1/2 rounded-full opacity-80" />
          </button>
        );
      })}
    </div>
  );
}
