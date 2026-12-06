/**
 * 知识地图洞见视图的纯逻辑：每一层画哪些标记、逐条看的顺序、标记的几何（画布坐标）、聊一聊的提问。
 * 不碰 React 与 DOM，单测直接喂数据。
 */

import {
  isMapMacroKind,
  type KnowledgeInsightNode,
  type KnowledgeEndpoint,
  type KnowledgeInsightsPayload,
  type KnowledgeMark,
  type KnowledgeMarkKind,
} from "@/types/knowledge-insights";

export const MARK_META: Record<KnowledgeMarkKind, { dot: string; stroke: string }> = {
  bridge: { dot: "bg-info", stroke: "var(--tau-info)" },
  asked: { dot: "bg-warn", stroke: "var(--tau-warn)" },
  dup: { dot: "bg-ink-3", stroke: "var(--tau-ink-3)" },
  conflict: { dot: "bg-danger", stroke: "var(--tau-danger)" },
  chain: { dot: "bg-accent", stroke: "var(--tau-ink-2)" },
  pattern: { dot: "bg-tag-3", stroke: "var(--tau-tag-3)" },
  gap: { dot: "bg-ink-3", stroke: "var(--tau-ink-3)" },
  belong: { dot: "bg-accent", stroke: "var(--tau-accent)" },
  thin: { dot: "bg-ink-3", stroke: "var(--tau-ink-3)" },
};

/** 报告与清单里宏观洞见的排序（dup / conflict 已收敛到单篇内容洞见） */
export const KIND_ORDER: KnowledgeMarkKind[] = ["bridge", "asked", "pattern", "chain", "gap"];

/** 知识地图右侧清单的一条展开项（聚合全局与全部主题，无需两级下钻） */
export interface MapFinding {
  /** 跨节点唯一键（全局与主题各自的 mark.id 可能重名） */
  key: string;
  nodeId: number;
  /** 全局层为 null；主题层为地图主题 id */
  topicId: number | null;
  topicLabel: string;
  mark: KnowledgeMark;
}

export const findingKey = (nodeId: number, markId: string) => `${nodeId}:${markId}`;

/** 汇总全局与所有主题的宏观洞见（已过滤 dup / conflict 与 dismissed） */
export function allMapFindings(data: KnowledgeInsightsPayload | null): MapFinding[] {
  if (!data) return [];
  const items: MapFinding[] = [];
  if (data.global) {
    for (const mark of data.global.result.marks) {
      if (!isMapMacroKind(mark.kind) || mark.status === "dismissed") continue;
      items.push({
        key: findingKey(data.global.id, mark.id),
        nodeId: data.global.id,
        topicId: null,
        topicLabel: mark.topicLabel || "跨主题",
        mark,
      });
    }
  }
  for (const topic of data.topics) {
    if (topic.topicId === null) continue;
    for (const mark of topic.result.marks) {
      if (!isMapMacroKind(mark.kind) || mark.status === "dismissed") continue;
      items.push({
        key: findingKey(topic.id, mark.id),
        nodeId: topic.id,
        topicId: topic.topicId,
        topicLabel: topic.label,
        mark,
      });
    }
  }
  const rank = (kind: KnowledgeMarkKind) => {
    const idx = KIND_ORDER.indexOf(kind);
    return idx < 0 ? KIND_ORDER.length : idx;
  };
  return items.sort((a, b) => rank(a.mark.kind) - rank(b.mark.kind));
}

/** 洞见视图当前在哪一层：全局，或某个主题（地图主题 id） */
export type MapLevel = { kind: "global" } | { kind: "topic"; topicId: number };

export const endpointKey = (end: KnowledgeEndpoint) => `${end.ref.kind}:${end.ref.id}`;

/** 页面参数 insight：打开地图时直接点亮的那一处 */
export function parseInsightParam(
  raw: string | undefined
): { level: MapLevel; markId: string | null } | null {
  if (!raw) return null;
  const [scope, first, second] = raw.split(":");
  if (scope === "global" && first) return { level: { kind: "global" }, markId: first };
  const topicId = Number(first);
  if (scope === "topic" && Number.isSafeInteger(topicId)) {
    return { level: { kind: "topic", topicId }, markId: second || null };
  }
  return null;
}

export const insightParam = (level: MapLevel, markId?: string) =>
  level.kind === "global"
    ? `global:${markId ?? ""}`
    : `topic:${level.topicId}${markId ? `:${markId}` : ""}`;

export const openMarks = (node: KnowledgeInsightNode | null) =>
  (node?.result.marks ?? []).filter(mark => isMapMacroKind(mark.kind) && mark.status === "open");

/** 有还没处理发现的主题（全局层主题名后的小点、数量签「有发现的主题」） */
export function topicsWithFindings(data: KnowledgeInsightsPayload | null) {
  return (data?.topics ?? []).filter(topic => topic.topicId !== null && openMarks(topic).length);
}

export interface FindingTopic {
  topicId: number;
  label: string;
  /** 还没处理的发现数 */
  open: number;
}

/** 切换主题的菜单：有发现的主题按还剩几处从多到少，同数保持原顺序 */
export function findingTopicList(data: KnowledgeInsightsPayload | null): FindingTopic[] {
  return topicsWithFindings(data)
    .flatMap(topic =>
      topic.topicId !== null
        ? [{ topicId: topic.topicId, label: topic.label, open: openMarks(topic).length }]
        : []
    )
    .sort((a, b) => b.open - a.open);
}

/** 有还没看的：按钮上的小点 */
export function hasUnseen(data: KnowledgeInsightsPayload | null) {
  return Boolean(
    (data?.global && openMarks(data.global).length) || topicsWithFindings(data).length
  );
}

export const stripGapPrefix = (text: string) => text.replace(/^(还缺|这里还薄)[:：]\s*/, "");

/** 聊一聊预填提问的摘要，与提问正文使用同一套语言。 */
export function markSummary(mark: KnowledgeMark): string {
  const [a, b] = mark.ends.map(end => `《${end.title}》`);
  switch (mark.kind) {
    case "bridge":
      return mark.text ? `${a}和${b}说的是同一个道理：${mark.text}` : `${a}和${b}遥相呼应`;
    case "dup":
      return `${a}和${b}写的几乎是同一件事`;
    case "conflict":
      return `${a}和${b}在同一件事上说法相反`;
    case "chain": {
      const index = mark.missing?.index ?? 1;
      const from = mark.ends[index - 1];
      const to = mark.ends[index];
      const missing = mark.missing?.text ? `「${mark.missing.text}」` : "一环";
      return from && to
        ? `从《${from.title}》到《${to.title}》之间少了${missing}`
        : `这条线上少了${missing}`;
    }
    case "pattern":
      return `这 ${mark.ends.length} 篇都用了「${mark.text ?? ""}」这个思路`;
    case "asked":
      return `你问过 ${mark.prompts?.length ?? 0} 次「${mark.text ?? ""}」，还没写成笔记`;
    case "gap":
    case "thin":
      return `这个主题还缺：${stripGapPrefix(mark.text ?? "")}`;
    default:
      return mark.text || mark.why;
  }
}

/** 矛盾「聊一聊」的预填提问 */
export function discussPrompt(mark: KnowledgeMark): string {
  const [a, b] = mark.ends;
  return [
    `${markSummary(mark)}。`,
    mark.claims && a && b ? `《${a.title}》：${mark.claims[0]}` : "",
    mark.claims && a && b ? `《${b.title}》：${mark.claims[1]}` : "",
    mark.why,
    "帮我想想哪个对，或者各自成立的条件。",
  ]
    .filter(Boolean)
    .join("\n");
}

// ───────────────────────── 几何（画布坐标） ─────────────────────────

export interface Point {
  x: number;
  y: number;
  /** 节点此刻画出来的半径；标记的圈随它缩放（非节点处的点没有） */
  r?: number;
}

export interface Circle extends Point {
  radius: number;
}

/** 覆盖层需要的坐标换算（LinkGraph 的 GraphOverlayApi 的子集） */
export interface Projector {
  project(key: string): Point | null;
  topicShape(topicId: number): Circle | null;
  scale(): number;
  subtopicLabelScale: number;
}

export type MarkGeometry =
  | { kind: "curve"; d: string; ends: Point[]; anchor: Point }
  | { kind: "line"; d: string; ends: Point[]; anchor: Point }
  | { kind: "wave"; d: string; ends: Point[]; anchor: Point }
  | { kind: "chain"; d: string; dots: Point[]; ghost: Point; anchor: Point }
  | { kind: "rings"; rings: Point[]; anchor: Point }
  | { kind: "pin"; at: Point; anchor: Point }
  | { kind: "note"; at: Point; anchor: Point };

const mid = (a: Point, b: Point): Point => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
  ...(a.r !== undefined && b.r !== undefined ? { r: (a.r + b.r) / 2 } : {}),
});

/** 二次曲线：控制点在中垂线上，弯度随两端距离走，两端靠得近时也看得出是一道弧 */
export function curvePath(a: Point, b: Point, bend = 0.22): { d: string; apex: Point } {
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = -(b.y - a.y) / length;
  const ny = (b.x - a.x) / length;
  const offset = Math.max(24, length * bend);
  const control = { x: (a.x + b.x) / 2 + nx * offset, y: (a.y + b.y) / 2 + ny * offset };
  const apex = { x: (a.x + 2 * control.x + b.x) / 4, y: (a.y + 2 * control.y + b.y) / 4 };
  return { d: `M${a.x} ${a.y} Q${control.x} ${control.y} ${b.x} ${b.y}`, apex };
}

/** 波浪线：每 6px 一个折点，振幅 2px */
export function wavePath(a: Point, b: Point): string {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 1) return `M${a.x} ${a.y}`;
  const steps = Math.max(4, Math.round(length / 6));
  const ux = (b.x - a.x) / length;
  const uy = (b.y - a.y) / length;
  let d = `M${a.x} ${a.y}`;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const off = i === steps ? 0 : i % 2 ? 2 : -2;
    d += ` L${(a.x + ux * length * t - uy * off).toFixed(1)} ${(a.y + uy * length * t + ux * off).toFixed(1)}`;
  }
  return d;
}

/** 主题名此刻画在哪：远景在岛中心，进入子主题层后挪到岛的上沿（与渲染器一致） */
export function topicLabelPoint(projector: Projector, topicId: number): Point | null {
  const shape = projector.topicShape(topicId);
  if (!shape) return null;
  if (projector.scale() >= projector.subtopicLabelScale) {
    return { x: shape.x, y: shape.y - shape.radius * 0.72 };
  }
  return { x: shape.x, y: shape.y };
}

/**
 * 一处标记此刻的几何；画不出来（涉及的笔记不在地图上）返回 null。
 * gapIndex：同一主题里第几条「还缺」，淡注往下排。
 */
export function markGeometry(
  mark: KnowledgeMark,
  projector: Projector,
  context: {
    topicId: number | null;
    topicByLabel: (label: string) => number | null;
    gapIndex: number;
    askedIndex?: number;
  }
): MarkGeometry | null {
  const points = mark.ends.map(end => projector.project(endpointKey(end)));
  const placed = points.filter((point): point is Point => point !== null);
  switch (mark.kind) {
    case "bridge":
    case "dup":
    case "conflict": {
      const [a, b] = points;
      if (!a || !b) return null;
      if (mark.kind === "bridge") {
        const { d, apex } = curvePath(a, b);
        return { kind: "curve", d, ends: [a, b], anchor: apex };
      }
      if (mark.kind === "dup") {
        return {
          kind: "line",
          d: `M${a.x} ${a.y} L${b.x} ${b.y}`,
          ends: [a, b],
          anchor: mid(a, b),
        };
      }
      return { kind: "wave", d: wavePath(a, b), ends: [a, b], anchor: mid(a, b) };
    }
    case "chain": {
      if (placed.length < 2) return null;
      const index = Math.min(Math.max(mark.missing?.index ?? 1, 1), placed.length - 1);
      const ghost = mid(placed[index - 1], placed[index]);
      const route = [...placed.slice(0, index), ghost, ...placed.slice(index)];
      const d = route.map((point, i) => `${i ? "L" : "M"}${point.x} ${point.y}`).join(" ");
      return { kind: "chain", d, dots: placed, ghost, anchor: ghost };
    }
    case "pattern": {
      if (!placed.length) return null;
      const anchor = placed.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }), {
        x: 0,
        y: 0,
      });
      return {
        kind: "rings",
        rings: placed,
        anchor: { x: anchor.x / placed.length, y: anchor.y / placed.length },
      };
    }
    case "asked": {
      // 画在最接近主题岛的外缘，多条同主题问了没写按角度扇形排开避免重叠
      const topicId = mark.topicLabel ? context.topicByLabel(mark.topicLabel) : null;
      const shape = topicId === null ? null : projector.topicShape(topicId);
      if (!shape) return null;
      const angle = -Math.PI / 4 + (context.askedIndex ?? 0) * 0.45;
      const at = {
        x: shape.x + shape.radius * Math.cos(angle),
        y: shape.y + shape.radius * Math.sin(angle),
      };
      return { kind: "pin", at, anchor: at };
    }
    case "gap": {
      if (context.topicId === null) return null;
      const label = topicLabelPoint(projector, context.topicId);
      if (!label) return null;
      const at = { x: label.x, y: label.y + 22 + context.gapIndex * 20 };
      return { kind: "note", at, anchor: at };
    }
    default:
      return null;
  }
}
