/**
 * 白板宣传片 v2 的画布：区域截图摘录、画布内 B 站视频卡、文档卡、富文本内容框（4 外观 + KaTeX + 表格 + 字号）、
 * 画框、等距测距线、正交避障连线（胶囊拐点手柄 + 逐帧确定性流动光点）、思维导图（折叠 / 概要 / 外框 / 联系线 / 两种布局 / 查找高亮）、
 * 标签贴纸插件（胶囊 / 吊牌 / 胶带，微倾 + 手绘）、火柴人、助手协作标记与激光笔。
 */
import type { CSSProperties, ReactNode } from "react";
import clsx from "clsx";
import { BookOpen, CornerDownRight, FileText, Layers, Play, StickyNote, Volume2 } from "lucide-react";
import { ease, progress } from "../../brand/motion";
import { InlineMathText, MathBlock } from "../doc/LiveDoc";
import { DocCard } from "../parts/DocCard";
import type { ComposeDoc } from "../../mock/compose";
import type { ArchNode, BoardRect, ContentBoxVariant, MindLayout, MindNode } from "../../mock/whiteboard";
import { CONTENT_BOX, MIND_FONT } from "../../mock/whiteboard";
import { EMarkerType, hashSeed, MindThemeUtil, sketchArrow, sketchShape, type SketchPath } from "./sketch";
import { buildStickStrokes } from "./stickman/strokes";
import { renderStickPrecise, renderStickSketch } from "./stickman/render";
import { getStickPose, stickNaturalSize } from "./stickman/poses";
import { STICK_PADDING } from "./stickman/constants";

export type BoardView = { x: number; y: number; zoom: number };
export type Vec = [number, number];

export type DocItem = { doc: ComposeDoc; appear: number; selected?: boolean; anchors?: boolean };
export type PdfItem = BoardRect & { title: string; page: number; pages: number; appear: number; selected?: boolean };
export type ExcerptItem = BoardRect & {
  quote: string;
  source: string;
  appear: number;
  selected?: boolean;
  lift?: number;
  scale?: number;
  glow?: number;
  /** 区域截图摘录（如论文 Scaled Dot-Product Attention 图） */
  imageKind?: "attention-diagram";
  barClass?: string;
  sourceHover?: boolean;
};
export type VideoCardItem = BoardRect & {
  title: string;
  time: string;
  duration: string;
  progress: number;
  appear: number;
  playing?: boolean;
  selected?: boolean;
  noteBtnHover?: boolean;
};
export type ContentBoxItem = BoardRect & {
  id: string;
  appear: number;
  variant: ContentBoxVariant;
  /** 1=绿 2=蓝 3=紫 4=黄 5=红 */
  tone: 1 | 2 | 3 | 4 | 5;
  fontScale: number;
  selected?: boolean;
  empty?: boolean;
  headingText: string;
  caret?: boolean;
  formulaT: number;
  tableT: number;
};
export type GhostItem = BoardRect & { kind: string; reason: string; title: string; summary: string; appear: number; hover?: boolean };
export type LinkItem = { id: string; from: Vec; to: Vec; t: number; dashed?: boolean; fromDir?: Vec; toDir?: Vec; color?: string };
export type OrthoArrowItem = {
  id: string;
  points: Vec[];
  t: number;
  color?: string;
  selected?: boolean;
  /** 拖动中的拐点手柄索引（水平或竖直段索引） */
  activeHandle?: number;
  flowing?: boolean;
  dashed?: boolean;
};
export type GapGuideItem = {
  /** 两个相邻间隙的起止 x 坐标与共享 y 坐标 */
  axis: "x";
  y: number;
  spans: { x1: number; x2: number; dist: number }[];
  t: number;
};
export type ArchNodeItem = ArchNode & {
  appear: number;
  selected?: boolean;
  styleFlash?: number;
  dashed?: boolean;
};
export type FrameItem = { id: string; rect: BoardRect; name: string; t: number; caret?: boolean; selected?: boolean };
export type MindRelationItem = {
  from: Vec;
  to: Vec;
  label: string;
  t: number;
};
export type MindItem = {
  nodes: MindNode[];
  layout: MindLayout;
  reveal: Record<string, number>;
  text: Record<string, string>;
  selected: string[];
  caret?: string;
  /** 折叠的分支 id（如 "b2"） */
  collapsed?: string[];
  summary?: { brace: BoardRect; node: BoardRect; text: string; t: number; caret?: boolean };
  boundary?: { rect: BoardRect; title: string; t: number };
  relation?: MindRelationItem;
  /** ⌘F 命中高亮 */
  findMatch?: { nodeId: string; query: string; t: number };
  palette: string;
};
export type TagItem = {
  id: string;
  text: string;
  shape: "pill" | "hang" | "tape";
  tint: "ink" | "1" | "2" | "3" | "4" | "5";
  x: number;
  y: number;
  rotation: number;
  appear: number;
  caret?: boolean;
  selected?: boolean;
};
export type StickItem = { x: number; y: number; pose: string; appear: number; selected?: boolean };
export type AgentMark = { rect: BoardRect; t: number };
export type BoardHit = { name: string; rect: BoardRect };

export type BoardContent = {
  docs: DocItem[];
  pdf?: PdfItem;
  excerpt?: ExcerptItem;
  extraExcerpts?: ExcerptItem[];
  video?: VideoCardItem;
  contentBox?: ContentBoxItem;
  ghosts?: { from: Vec; items: GhostItem[] };
  links: LinkItem[];
  orthoArrows?: OrthoArrowItem[];
  gapGuides?: GapGuideItem[];
  archNodes?: ArchNodeItem[];
  frames: FrameItem[];
  mind?: MindItem;
  tags?: TagItem[];
  stick?: StickItem;
  agent?: AgentMark;
  marquee?: { rect: BoardRect; t: number };
  selectBox?: BoardRect;
  laser?: { points: Vec[] };
};

const LEVEL = "natural" as const;
export const HAND_TEXT = "font-tau-hand [font-variation-settings:'wght'_480,'INFM'_40]";
const FRAME_STYLE = { background: "rgba(59, 130, 246, 0.08)", border: "#3b82f6" };
const LINK_COLOR = "var(--tau-ink-3)";
const AGENT_COLOR = "oklch(0.6 0.13 130)";

export function toCanvas(view: BoardView, width: number, height: number, x: number, y: number) {
  return { x: width / 2 + (x - view.x) * view.zoom, y: height / 2 + (y - view.y) * view.zoom };
}

/** 论文 Figure 2：Scaled Dot-Product Attention 精致矢量示意（PDF 左页与白板摘录卡共用） */
export function AttentionDiagramSvg({ compact = false }: { compact?: boolean }) {
  const box = (x: number, y: number, w: number, h: number, fill: string, stroke: string, label: string, sub?: string) => (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={6} fill={fill} stroke={stroke} strokeWidth={1.3} />
      <text x={x + w / 2} y={y + (sub ? h * 0.44 : h * 0.56)} textAnchor="middle" fontSize={compact ? 10 : 11} fontWeight={600} fill="#1f2d3d">
        {label}
      </text>
      {sub && (
        <text x={x + w / 2} y={y + h * 0.78} textAnchor="middle" fontSize={8.5} fill="#52667a">
          {sub}
        </text>
      )}
    </g>
  );
  return (
    <svg viewBox="0 0 260 156" className="h-full w-full select-none">
      <defs>
        <marker id="attn-arr" viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="5" markerHeight="5" orient="auto">
          <path d="M 1 1.5 L 6.5 4 L 1 6.5" fill="none" stroke="#476380" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </marker>
      </defs>
      {/* 输入箭头 Q / K / V */}
      <text x="58" y="148" textAnchor="middle" fontSize="11" fontWeight="700" fill="#1e5a96">
        Q
      </text>
      <text x="118" y="148" textAnchor="middle" fontSize="11" fontWeight="700" fill="#1e5a96">
        K
      </text>
      <text x="206" y="148" textAnchor="middle" fontSize="11" fontWeight="700" fill="#1e5a96">
        V
      </text>
      <path d="M 58 135 L 58 118 M 118 135 L 118 118" stroke="#476380" strokeWidth="1.4" markerEnd="url(#attn-arr)" />
      <path d="M 206 135 L 206 36 L 166 36" fill="none" stroke="#476380" strokeWidth="1.4" markerEnd="url(#attn-arr)" />
      {/* 流程箭头 */}
      <path d="M 88 94 L 88 84 M 88 62 L 88 52 M 136 36 L 146 36" stroke="#476380" strokeWidth="1.4" markerEnd="url(#attn-arr)" />
      <path d="M 88 34 L 88 22 L 154 22 L 154 26" fill="none" stroke="#476380" strokeWidth="1.4" markerEnd="url(#attn-arr)" />
      <path d="M 154 24 L 154 8" stroke="#476380" strokeWidth="1.4" markerEnd="url(#attn-arr)" />
      {/* 节点 */}
      {box(34, 94, 108, 22, "#eef4fb", "#7ca7d6", "MatMul")}
      <g>
        <rect x={34} y={62} width={108} height={22} rx={5} fill="#fef4e6" stroke="#dfa053" strokeWidth={1.3} />
        <text x={88} y={76} textAnchor="middle" fontSize={9.5} fontWeight={600} fill="#1f2937">
          Scale (1/√
          <tspan fontStyle="italic" fontFamily="KaTeX_Math, Times New Roman, serif">
            d
          </tspan>
          <tspan fontStyle="italic" fontFamily="KaTeX_Math, Times New Roman, serif" fontSize={7.2} dy={2.4}>
            k
          </tspan>
          <tspan dy={-2.4}>)</tspan>
        </text>
      </g>
      {box(34, 30, 108, 22, "#edf8f1", "#6bb38a", "SoftMax")}
      {box(144, 24, 52, 24, "#f3eefb", "#9b7ec9", "MatMul")}
      <text x="154" y="8" textAnchor="middle" fontSize="9" fontWeight="600" fill="#3a526b" dy="-2">
        Output
      </text>
    </svg>
  );
}

export function Paths({ paths, id }: { paths: SketchPath[]; id: string }) {
  return (
    <>
      {paths.map((path, i) => {
        const key = `${id}-${i}`;
        return (
          <g key={key}>
            {path.clip && (
              <clipPath id={`clip-${key}`}>
                <path d={path.clip} />
              </clipPath>
            )}
            {path.dashMask && (
              <mask id={`mask-${key}`} maskUnits="userSpaceOnUse" x={-10000} y={-10000} width={20000} height={20000}>
                {path.dashMask.map((m, j) => (
                  <path key={j} d={m.d} fill="none" stroke="white" strokeWidth={m.width} strokeDasharray={`${m.dash} ${m.gap}`} strokeDashoffset={m.offset ?? 0} />
                ))}
              </mask>
            )}
            <path
              d={path.d}
              style={{ fill: path.color }}
              opacity={path.role === "lines" ? (path.opacity ?? 1) * 0.85 : path.opacity}
              clipPath={path.clip ? `url(#clip-${key})` : undefined}
              mask={path.dashMask ? `url(#mask-${key})` : undefined}
            />
          </g>
        );
      })}
    </>
  );
}

// —— 曲线连线

function arrowHead(x2: number, y2: number, angle: number, color: string, size = 9, strokeWidth = 1.6) {
  const p1 = [x2 - size * Math.cos(angle - 0.45), y2 - size * Math.sin(angle - 0.45)];
  const p2 = [x2 - size * Math.cos(angle + 0.45), y2 - size * Math.sin(angle + 0.45)];
  return <path d={`M ${p1[0]} ${p1[1]} L ${x2} ${y2} L ${p2[0]} ${p2[1]}`} fill="none" style={{ stroke: color }} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />;
}

const axisDir = (from: Vec, to: Vec): Vec => {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  return Math.abs(dx) >= Math.abs(dy) ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dy) || 1];
};

export function linkPath(link: Pick<LinkItem, "from" | "to" | "fromDir" | "toDir">) {
  const [x1, y1] = link.from;
  const [x2, y2] = link.to;
  const a = link.fromDir ?? axisDir(link.from, link.to);
  const b = link.toDir ?? axisDir(link.from, link.to);
  const k = Math.hypot(x2 - x1, y2 - y1) * 0.45;
  return { d: `M ${x1} ${y1} C ${x1 + a[0] * k} ${y1 + a[1] * k} ${x2 - b[0] * k} ${y2 - b[1] * k} ${x2} ${y2}`, angle: Math.atan2(b[1], b[0]) };
}

function LinkView({ link, sketch }: { link: LinkItem; sketch: boolean }) {
  if (link.t <= 0) return null;
  const color = link.color ?? LINK_COLOR;
  const { d, angle } = linkPath(link);
  const [x2, y2] = link.to;
  if (sketch && link.t >= 1) {
    const out = sketchArrow({
      d,
      color,
      strokeWidth: 1.6,
      dashed: link.dashed,
      dashArray: link.dashed ? [6, 6] : undefined,
      sourceMarker: EMarkerType.None,
      targetMarker: EMarkerType.OpenArrow,
      level: LEVEL,
      seed: hashSeed(link.id),
    });
    return <Paths paths={out.paths} id={link.id} />;
  }
  return (
    <g opacity={link.dashed ? Math.min(1, link.t * 1.4) : 1}>
      <path d={d} fill="none" style={{ stroke: color }} strokeWidth={1.6} strokeLinecap="round" pathLength={link.dashed ? undefined : 1} strokeDasharray={link.dashed ? "6 6" : `${link.t} 1`} />
      {link.t > 0.92 && arrowHead(x2, y2, angle, color)}
    </g>
  );
}

// —— 正交避障箭头 + 胶囊拐点手柄 + 逐帧确定性流动光点

function roundedOrthoPath(points: Vec[], radius = 8) {
  if (points.length < 2) return { d: "", angle: 0, totalLen: 0, segs: [] as { a: Vec; b: Vec; len: number; cum: number }[] };
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const d1 = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
    const d2 = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
    const r = Math.min(radius, d1 / 2, d2 / 2);
    if (r < 0.5) {
      d += ` L ${curr[0]} ${curr[1]}`;
      continue;
    }
    const ax = curr[0] - ((curr[0] - prev[0]) / d1) * r;
    const ay = curr[1] - ((curr[1] - prev[1]) / d1) * r;
    const bx = curr[0] + ((next[0] - curr[0]) / d2) * r;
    const by = curr[1] + ((next[1] - curr[1]) / d2) * r;
    d += ` L ${ax} ${ay} Q ${curr[0]} ${curr[1]} ${bx} ${by}`;
  }
  const last = points[points.length - 1];
  const before = points[points.length - 2];
  d += ` L ${last[0]} ${last[1]}`;
  const angle = Math.atan2(last[1] - before[1], last[0] - before[0]);
  const segs: { a: Vec; b: Vec; len: number; cum: number }[] = [];
  let totalLen = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const len = Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
    segs.push({ a: points[i], b: points[i + 1], len, cum: totalLen });
    totalLen += len;
  }
  return { d, angle, totalLen, segs };
}

function pointAlong(segs: { a: Vec; b: Vec; len: number; cum: number }[], dist: number): { x: number; y: number; angle: number } | null {
  for (const s of segs) {
    if (dist <= s.cum + s.len && s.len > 0) {
      const u = (dist - s.cum) / s.len;
      return {
        x: s.a[0] + (s.b[0] - s.a[0]) * u,
        y: s.a[1] + (s.b[1] - s.a[1]) * u,
        angle: Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]),
      };
    }
  }
  return null;
}

function OrthoArrowView({ arrow, sketch, frame, zoom }: { arrow: OrthoArrowItem; sketch: boolean; frame: number; zoom: number }) {
  if (arrow.t <= 0 || arrow.points.length < 2) return null;
  const color = arrow.color ?? "var(--tau-tag-2)";
  const { d, angle, totalLen, segs } = roundedOrthoPath(arrow.points, 9);
  const last = arrow.points[arrow.points.length - 1];
  const inv = 1 / Math.max(zoom, 0.3);

  // 逐帧确定性流动光点（每 110 帧走完一程，按路径长度分布 2–4 颗）
  const cometCount = arrow.flowing ? Math.max(1, Math.min(4, Math.round(totalLen / 170) + 1)) : 0;
  const comets =
    arrow.flowing && totalLen > 10
      ? Array.from({ length: cometCount }, (_, i) => {
          const u = (((frame * 0.0115 + i / cometCount) % 1) + 1) % 1;
          const fade = Math.min(1, u * 7) * Math.min(1, (1 - u) * 7);
          return { pt: pointAlong(segs, u * totalLen), fade };
        })
      : [];

  return (
    <g>
      {sketch && arrow.t >= 1 ? (
        <Paths
          paths={
            sketchArrow({
              d,
              color,
              strokeWidth: 2,
              dashed: arrow.dashed,
              dashArray: arrow.dashed ? [6, 5] : undefined,
              sourceMarker: EMarkerType.None,
              targetMarker: EMarkerType.OpenArrow,
              level: LEVEL,
              seed: hashSeed(arrow.id),
            }).paths
          }
          id={arrow.id}
        />
      ) : (
        <g>
          <path
            d={d}
            fill="none"
            style={{ stroke: color }}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            pathLength={arrow.dashed ? undefined : 1}
            strokeDasharray={arrow.dashed ? "6 5" : `${arrow.t} 1`}
          />
          {arrow.t > 0.9 && arrowHead(last[0], last[1], angle, color, 9, 2)}
        </g>
      )}
      {comets.map(
        (c, i) =>
          c.pt && (
            <g key={i} opacity={c.fade} transform={`translate(${c.pt.x} ${c.pt.y}) rotate(${(c.pt.angle * 180) / Math.PI})`}>
              {sketch ? (
                <circle r={4.2} fill={color} stroke="var(--tau-bg-surface)" strokeWidth={1.6} />
              ) : (
                <>
                  <ellipse rx={9} ry={4.2} fill={color} opacity={0.26} />
                  <ellipse rx={5.2} ry={2.7} fill={color} opacity={0.95} />
                  <circle cx={1.8} r={1.6} fill="#ffffff" opacity={0.9} />
                </>
              )}
            </g>
          )
      )}
      {/* 选中正交箭头：中间段胶囊拐点手柄（16×6px / 6×16px，rx=3，真实桌面样式） */}
      {arrow.selected &&
        arrow.points.slice(0, -1).map((p, i) => {
          const q = arrow.points[i + 1];
          const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (i === 0 || i === arrow.points.length - 2 || len < 26) return null;
          const horiz = Math.abs(q[0] - p[0]) >= Math.abs(q[1] - p[1]);
          const mx = (p[0] + q[0]) / 2;
          const my = (p[1] + q[1]) / 2;
          const w = (horiz ? 16 : 6) * inv;
          const h = (horiz ? 6 : 16) * inv;
          const active = arrow.activeHandle === i;
          return (
            <rect
              key={i}
              x={mx - w / 2}
              y={my - h / 2}
              width={w}
              height={h}
              rx={3 * inv}
              ry={3 * inv}
              fill={active ? "var(--tau-accent)" : "var(--tau-bg-surface)"}
              stroke="var(--tau-accent)"
              strokeWidth={1.6 * inv}
            />
          );
        })}
    </g>
  );
}

// —— 等距吸附测距参考线（纯 accent 细线 + 两端 8px 刻度 + 裸数字，无底框）

function GapGuidesView({ guides, zoom }: { guides: GapGuideItem[]; zoom: number }) {
  const inv = 1 / Math.max(zoom, 0.3);
  return (
    <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
      {guides.map((g, gi) => {
        if (g.t <= 0) return null;
        return (
          <g key={gi} opacity={g.t}>
            {g.spans.map((s, si) => {
              const mid = (s.x1 + s.x2) / 2;
              const tick = 4 * inv;
              return (
                <g key={si}>
                  <line x1={s.x1} y1={g.y} x2={s.x2} y2={g.y} stroke="var(--tau-accent)" strokeWidth={1.2 * inv} />
                  <line x1={s.x1} y1={g.y - tick} x2={s.x1} y2={g.y + tick} stroke="var(--tau-accent)" strokeWidth={1.2 * inv} />
                  <line x1={s.x2} y1={g.y - tick} x2={s.x2} y2={g.y + tick} stroke="var(--tau-accent)" strokeWidth={1.2 * inv} />
                  <text x={mid} y={g.y - 6 * inv} textAnchor="middle" fill="var(--tau-accent)" fontSize={11 * inv} fontWeight={600} style={{ fontVariantNumeric: "tabular-nums" }}>
                    {s.dist}
                  </text>
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

// —— 选框与连接点

function SelectionBox({ rect, radius = 16 }: { rect: BoardRect; radius?: number }) {
  const corners: Vec[] = [
    [rect.x, rect.y],
    [rect.x + rect.width, rect.y],
    [rect.x, rect.y + rect.height],
    [rect.x + rect.width, rect.y + rect.height],
  ];
  return (
    <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
      <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx={radius} fill="none" stroke="var(--tau-accent)" strokeWidth={1.2} />
      {corners.map(([x, y], i) => (
        <g key={i}>
          <circle cx={x} cy={y} r={5} fill="var(--tau-accent)" />
          <circle cx={x} cy={y} r={3} fill="var(--tau-bg-surface)" />
        </g>
      ))}
    </svg>
  );
}

function Anchors({ rect, opacity = 1 }: { rect: BoardRect; opacity?: number }) {
  const { x, y, width: w, height: h } = rect;
  const points: Vec[] = [
    [x + w / 2, y - 20],
    [x + w + 20, y + h / 2],
    [x + w / 2, y + h + 20],
    [x - 20, y + h / 2],
  ];
  return (
    <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1} style={{ opacity }}>
      {points.map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r={4} fill="var(--tau-accent)" fillOpacity={0.8} />
      ))}
    </svg>
  );
}

const appearStyle = (appear: number): CSSProperties => ({ opacity: Math.min(1, appear * 1.5), transform: `translateY(${(1 - appear) * 20}px) scale(${0.95 + 0.05 * appear})` });

// —— 摘录卡（支持文本与论文区域截图）

function ExcerptCard({ excerpt }: { excerpt: ExcerptItem }) {
  if (excerpt.appear <= 0) return null;
  const lift = excerpt.lift ?? 0;
  return (
    <div
      className="bg-surface shadow-paper absolute flex overflow-hidden"
      style={{
        left: excerpt.x,
        top: excerpt.y,
        width: excerpt.width,
        height: excerpt.height,
        borderRadius: 10,
        ...(excerpt.scale === undefined ? appearStyle(excerpt.appear) : { opacity: Math.min(1, excerpt.appear * 2), transform: `scale(${excerpt.scale})` }),
        boxShadow: lift > 0 ? `0 ${18 * lift}px ${40 * lift}px -16px rgba(40,30,20,${0.35 * lift})` : undefined,
      }}
    >
      {(excerpt.glow ?? 0) > 0 && <span className="ring-accent pointer-events-none absolute inset-0 z-[1] rounded-[10px] ring-2 ring-inset" style={{ opacity: excerpt.glow }} />}
      <span className={clsx("w-1 flex-none", excerpt.barClass ?? "bg-tag-2")} />
      <div className="flex min-w-0 flex-1 flex-col px-3.5 pt-2.5 pb-2">
        {excerpt.imageKind === "attention-diagram" ? (
          <div className="bg-page/55 border-line-2 flex min-h-0 flex-1 items-center justify-center rounded-[6px] border p-2">
            <AttentionDiagramSvg compact />
          </div>
        ) : (
          <p className="text-ink-1 line-clamp-5 flex-1 text-[14px] leading-relaxed">{excerpt.quote}</p>
        )}
        <span className={clsx("mt-1.5 inline-flex items-center gap-1 text-[11.5px] whitespace-nowrap", excerpt.sourceHover ? "text-accent-text font-medium" : "text-ink-3")}>
          <CornerDownRight className="size-3 shrink-0" strokeWidth={1.75} />
          <span className="truncate">{excerpt.source}</span>
        </span>
      </div>
    </div>
  );
}

// —— 画布内 B 站视频卡（640×360 等比，16:9 完整播放器 + 右上悬浮笔记按钮）

function VideoCardView({ video, frame }: { video: VideoCardItem; frame: number }) {
  if (video.appear <= 0) return null;
  const playOffset = video.playing ? ((frame % 360) / 360) * 0.08 : 0;
  const pct = Math.min(0.95, video.progress + playOffset) * 100;
  return (
    <div
      className="bg-surface shadow-card ring-line-1 absolute flex flex-col overflow-hidden rounded-[12px] ring-1"
      style={{ left: video.x, top: video.y, width: video.width, height: video.height, ...appearStyle(video.appear) }}
    >
      {/* 16:9 课程画面（深海盐蓝课件风，和视频笔记片视觉体系一致） */}
      <div className="relative min-h-0 flex-1 overflow-hidden bg-[#132942] px-5 pt-4 pb-3 text-[#eef4fa]">
        <div className="flex items-center justify-between pr-9">
          <span className="rounded-full bg-[#fb7299]/20 px-2 py-0.5 text-[10.5px] font-medium text-[#ff9bb5]">Bilibili · 精讲</span>
          <span className="font-mono text-[10.5px] text-[#9ec2e6]">Ch.2 Self-Attention</span>
        </div>
        <div className="mt-2.5 text-[17px] leading-snug font-semibold tracking-[-0.01em] text-white">为什么自注意力能一步并行？</div>
        <div className="mt-3 flex items-center gap-2 text-[12px]">
          {["$Q \\cdot K^\\top$", "$\\div \\sqrt{d_k}$", "Softmax", "$\\times V$"].map((step, i) => (
            <span key={step} className="flex items-center gap-1.5">
              {i > 0 && <span className="text-[#78a8d8]">→</span>}
              <span
                className={clsx("rounded-[6px] border px-2 py-1 text-[11.5px]", i === 1 ? "border-[#6eb4f7] bg-[#3b88d8]/30 font-semibold text-white" : "border-white/15 bg-white/8 text-[#d7e8f8]")}
              >
                <InlineMathText text={step} />
              </span>
            </span>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-3 text-[11px] text-[#a7c7e7]">
          <span className="inline-flex items-center gap-1">
            <i className="size-1.5 rounded-full bg-[#60d394]" />
            <InlineMathText text="路径长度 $O(1)$" />
          </span>
          <span className="inline-flex items-center gap-1">
            <i className="size-1.5 rounded-full bg-[#7cb8f7]" />
            矩阵乘法 GPU 并行
          </span>
        </div>
        {/* 右上悬浮「视频笔记」按钮（同 desktop VideoElement） */}
        <span
          className={clsx(
            "absolute top-2.5 right-2.5 grid size-7 place-items-center rounded-[7px] border shadow-sm",
            video.noteBtnHover ? "border-accent bg-white text-[var(--tau-accent)]" : "border-white/15 bg-white/92 text-[#3a4a5c]"
          )}
        >
          <StickyNote size={14} strokeWidth={1.85} />
        </span>
      </div>
      {/* 底部控制条 */}
      <div className="bg-surface relative flex h-10 shrink-0 items-center gap-2 px-3">
        <div className="bg-line-1 absolute inset-x-0 top-0 h-[3px]">
          <div className="bg-accent relative h-full" style={{ width: `${pct}%` }}>
            <span className="bg-accent absolute top-1/2 right-0 size-2 -translate-y-1/2 rounded-full" />
          </div>
        </div>
        <span className="bg-accent-soft text-accent-text grid size-6 place-items-center rounded-full">
          <Play size={11} fill="currentColor" strokeWidth={0} />
        </span>
        <span className="text-ink-2 font-mono text-[11px] tabular-nums">
          {video.time} / {video.duration}
        </span>
        <span className="text-ink-3 ml-1 min-w-0 flex-1 truncate text-[11.5px]">{video.title}</span>
        <Volume2 size={13} className="text-ink-3 shrink-0" strokeWidth={1.75} />
      </div>
    </div>
  );
}

// —— 富文本内容框（4 外观：plain / band / tinted / none + KaTeX 公式 + 表格 + 相对字号）

function ContentBoxView({ box, sketch }: { box: ContentBoxItem; sketch: boolean }) {
  if (box.appear <= 0) return null;
  const toneVar = `var(--tau-tag-${box.tone})`;
  const toneSoft = `var(--tau-tag-${box.tone}-soft)`;
  const surfaceStyle: CSSProperties =
    box.variant === "none"
      ? { background: "transparent", boxShadow: "none" }
      : box.variant === "tinted"
        ? { background: toneSoft, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${toneVar} 24%, transparent)` }
        : {
            background: "var(--tau-bg-surface)",
            boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--tau-ink-1) 12%, transparent)",
            borderTop: box.variant === "band" ? `3px solid ${toneVar}` : undefined,
          };

  return (
    <div
      className="absolute rounded-[8px]"
      style={{
        left: box.x,
        top: box.y,
        width: box.width,
        minHeight: box.height,
        ...surfaceStyle,
        ...appearStyle(box.appear),
      }}
    >
      {sketch && box.variant !== "none" && (
        <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={box.width} height={box.height}>
          <Paths
            paths={sketchShape({
              outline: { kind: "rect", cornerRadius: 8 },
              width: box.width,
              height: box.height,
              stroke: box.variant === "plain" ? "var(--tau-ink-3)" : toneVar,
              strokeWidth: 1.6,
              level: LEVEL,
              seed: hashSeed(box.id),
            })}
            id={box.id}
          />
        </svg>
      )}
      <div className="px-4 py-3" style={{ fontSize: `${14 * box.fontScale}px` }}>
        {box.empty ? (
          <div className="text-ink-3 text-[0.96em]">
            输入内容，或键入 / 插入公式、表格、视频…
            {box.caret && <i className="bg-accent ml-0.5 inline-block h-[1.1em] w-[1.5px] translate-y-[2px]" />}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className={clsx("text-ink-1 text-[1.08em] leading-snug font-semibold", sketch && HAND_TEXT)}>
              {box.headingText}
              {box.caret && <i className="bg-accent ml-0.5 inline-block h-[1.05em] w-[1.5px] translate-y-[2px]" />}
            </div>
            {box.formulaT > 0 && (
              <div
                className="bg-page/70 border-line-2 rounded-[6px] border px-3 py-1.5 text-[0.92em]"
                style={{ opacity: Math.min(1, box.formulaT * 1.5), transform: `scale(${0.96 + 0.04 * ease.out(box.formulaT)})` }}
              >
                <MathBlock tex={CONTENT_BOX.tex} />
              </div>
            )}
            {box.tableT > 0 && (
              <div
                className="border-line-1 overflow-hidden rounded-[6px] border text-[0.86em]"
                style={{ opacity: Math.min(1, box.tableT * 1.5), transform: `translateY(${(1 - ease.out(box.tableT)) * 6}px)` }}
              >
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="bg-hover text-ink-2">
                      {CONTENT_BOX.tableHeaders.map(h => (
                        <th key={h} className="border-line-1 border-b px-2.5 py-1.5 font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {CONTENT_BOX.tableRows.map((row, ri) => (
                      <tr key={ri} className={ri === 1 ? "bg-accent-soft/45 font-medium" : "bg-surface"}>
                        {row.map((cell, ci) => (
                          <td key={ci} className={clsx("border-line-2 border-t px-2.5 py-1.5", ci === 0 ? "text-ink-1 font-medium" : "text-ink-2")}>
                            <InlineMathText text={cell} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
      {box.selected && <SelectionBox rect={{ x: 0, y: 0, width: box.width, height: box.height }} radius={8} />}
    </div>
  );
}

// —— 相关建议

const KIND_ICON: Record<string, typeof Layers> = { 卡片: Layers, 文章: FileText, 日记: BookOpen };

function Ghosts({ ghosts }: { ghosts: NonNullable<BoardContent["ghosts"]> }) {
  const [fx, fy] = ghosts.from;
  return (
    <>
      <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
        {ghosts.items.map((g, i) => {
          if (g.appear <= 0) return null;
          const tx = g.x;
          const ty = g.y + g.height / 2;
          const mx = (fx + tx) / 2;
          return (
            <path
              key={i}
              d={`M ${fx} ${fy} C ${mx} ${fy} ${mx} ${ty} ${tx} ${ty}`}
              fill="none"
              stroke="var(--tau-ink-3)"
              strokeOpacity={0.6 * Math.min(1, g.appear * 2)}
              strokeWidth={1.25}
              strokeDasharray="3 5"
            />
          );
        })}
      </svg>
      {ghosts.items.map((g, i) => {
        if (g.appear <= 0) return null;
        const Icon = KIND_ICON[g.kind] ?? Layers;
        return (
          <div
            key={i}
            className={clsx("bg-surface absolute flex flex-col rounded-[10px] border px-3 pt-2 pb-2.5 text-left", g.hover ? "border-accent shadow-card border-solid" : "border-line-1 border-dashed")}
            style={{ left: g.x, top: g.y, width: g.width, height: g.height, opacity: Math.min(1, g.appear * 1.4), translate: `${(1 - Math.min(1, g.appear)) * -12}px 0` }}
          >
            <span className="text-ink-3 flex items-center gap-1.5 text-[11.5px]">
              <Icon className="size-3" strokeWidth={1.75} />
              {g.kind} · {g.reason}
              {g.hover && <span className="text-accent-text ml-auto">+ 放入</span>}
            </span>
            <span className="text-ink-1 mt-1 line-clamp-1 text-[14px] leading-snug font-semibold">
              <InlineMathText text={g.title} />
            </span>
            <span className="text-ink-3 mt-0.5 truncate text-[12px]">
              <InlineMathText text={g.summary} />
            </span>
          </div>
        );
      })}
    </>
  );
}

// —— 画框

function FrameView({ frame, sketch }: { frame: FrameItem; sketch: boolean }) {
  if (frame.t <= 0) return null;
  const { x, y, width, height } = frame.rect;
  return (
    <div className="absolute" style={{ left: x, top: y, width, height, opacity: Math.min(1, frame.t * 2) }}>
      {sketch ? (
        <>
          <div className="absolute inset-0" style={{ background: FRAME_STYLE.background, borderRadius: 10 }} />
          <svg className="absolute top-0 left-0 overflow-visible" width={width} height={height}>
            <Paths
              paths={sketchShape({ outline: { kind: "rect", cornerRadius: 10 }, width, height, stroke: FRAME_STYLE.border, strokeWidth: 2, level: LEVEL, seed: hashSeed(frame.id) })}
              id={frame.id}
            />
          </svg>
        </>
      ) : (
        <div className="absolute inset-0" style={{ background: FRAME_STYLE.background, border: `2px solid ${FRAME_STYLE.border}`, borderRadius: 10 }} />
      )}
      {frame.selected && <div className="ring-accent pointer-events-none absolute -inset-[3px] rounded-[12px] ring-1" />}
      <div className="absolute left-0 flex items-center" style={{ top: -46, height: 36 }}>
        <span
          className={clsx("flex h-full w-fit min-w-5 items-center rounded-lg px-2.5 py-1 text-center text-[13.5px] font-medium whitespace-nowrap", sketch && HAND_TEXT)}
          style={{ background: FRAME_STYLE.border, color: "#ffffff", textShadow: "0 1px 1px rgba(0,0,0,0.22)" }}
        >
          {frame.name}
          {frame.caret && <i className="ml-px inline-block h-[1.1em] w-[1.5px] bg-white" />}
        </span>
      </div>
    </div>
  );
}

// —— 架构流程节点（Encoder / Decoder / 障碍卡）

function ArchNodesView({ nodes, sketch }: { nodes: ArchNodeItem[]; sketch: boolean }) {
  return (
    <>
      <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
        {nodes.map(node => {
          if (node.appear <= 0) return null;
          const stroke = `var(--tau-tag-${node.tag})`;
          const fillSoft = `var(--tau-tag-${node.tag}-soft)`;
          if (sketch) {
            return (
              <g key={node.id} transform={`translate(${node.x} ${node.y})`} opacity={Math.min(1, node.appear * 2)}>
                <Paths
                  paths={sketchShape({
                    outline: { kind: "rect", cornerRadius: 10 },
                    width: node.width,
                    height: node.height,
                    stroke,
                    strokeWidth: 2,
                    fill: stroke,
                    fillOpacity: 0.48,
                    fillStyle: "hatch",
                    level: LEVEL,
                    seed: hashSeed(node.id),
                  })}
                  id={node.id}
                />
              </g>
            );
          }
          return (
            <g key={node.id} transform={`translate(${node.x} ${node.y})`} opacity={Math.min(1, node.appear * 2)}>
              <rect width={node.width} height={node.height} rx={10} style={{ fill: fillSoft }} />
              <rect width={node.width} height={node.height} rx={10} fill="none" style={{ stroke }} strokeWidth={2} strokeDasharray={node.dashed ? "5 4" : undefined} />
            </g>
          );
        })}
      </svg>
      {nodes.map(node => {
        if (node.appear <= 0) return null;
        return (
          <div
            key={node.id}
            className={clsx("text-ink-1 absolute flex items-center justify-center rounded-[10px] px-2 text-center text-[15px] font-medium", sketch && HAND_TEXT)}
            style={{
              left: node.x,
              top: node.y,
              width: node.width,
              height: node.height,
              opacity: Math.min(1, node.appear * 2),
              transform: `scale(${0.86 + 0.14 * ease.out(Math.min(1, node.appear))})`,
              boxShadow: node.styleFlash && node.styleFlash > 0 ? `0 0 0 ${4 * node.styleFlash}px color-mix(in srgb, var(--tau-accent) ${60 * node.styleFlash}%, transparent)` : undefined,
            }}
          >
            <InlineMathText text={node.label} />
            {node.selected && <SelectionBox rect={{ x: 0, y: 0, width: node.width, height: node.height }} radius={10} />}
          </div>
        );
      })}
    </>
  );
}

// —— 思维导图（支持折叠、概要、外框、联系线与 ⌘F 命中高亮）

const visualOf = (node: MindNode, palette: string) => MindThemeUtil.getNodeVisual({ themeId: palette, themeStyle: "solid" }, node.level, node.branch, "light");
const ROOT_SEED = hashSeed("wb-mind-transformer");

function edgeD(parent: MindNode, child: MindNode, layout: MindLayout) {
  if (layout === "org") {
    if (child.level === 2) {
      const sx = parent.x + parent.width / 2;
      const sy = parent.y + parent.height;
      const ex = child.x + child.width / 2;
      const midY = sy + 28;
      return `M ${sx} ${sy} L ${sx} ${midY} L ${ex} ${midY} L ${ex} ${child.y}`;
    }
    const sx = parent.x + 12;
    const sy = parent.y + parent.height;
    const ey = child.y + child.height / 2;
    return `M ${sx} ${sy} L ${sx} ${ey} L ${child.x} ${ey}`;
  }
  const right = child.side === 1;
  const s: Vec = [right ? parent.x + parent.width : parent.x, parent.y + parent.height / 2];
  const e: Vec = [right ? child.x : child.x + child.width, child.y + child.height / 2];
  const mx = s[0] + (e[0] - s[0]) / 2;
  return `M ${s[0]} ${s[1]} C ${mx} ${s[1]} ${mx} ${e[1]} ${e[0]} ${e[1]}`;
}

function MindView({ mind, sketch, zoom }: { mind: MindItem; sketch: boolean; zoom: number }) {
  const byId = new Map(mind.nodes.map(n => [n.id, n]));
  const collapsedSet = new Set(mind.collapsed ?? []);
  const isHidden = (node: MindNode) => Boolean(node.parent && collapsedSet.has(node.parent));
  const branchLine = (branch: number) => MindThemeUtil.getNodeVisual({ themeId: mind.palette, themeStyle: "solid" }, 2, branch, "light").lineColor;
  const matchNode = mind.findMatch && mind.findMatch.t > 0 ? byId.get(mind.findMatch.nodeId) : undefined;
  const inv = 1 / Math.max(zoom, 0.3);

  return (
    <>
      <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
        {mind.boundary && mind.boundary.t > 0 && <Boundary boundary={mind.boundary} color={branchLine(1)} sketch={sketch} />}
        {mind.nodes.map(node => {
          if (isHidden(node)) return null;
          const parent = node.parent ? byId.get(node.parent) : undefined;
          const t = mind.reveal[node.id] ?? 0;
          if (!parent || t <= 0) return null;
          const visual = visualOf(node, mind.palette);
          const d = edgeD(parent, node, mind.layout);
          if (sketch) {
            const out = sketchArrow({
              d,
              color: visual.lineColor,
              strokeWidth: visual.lineWidth,
              sourceMarker: EMarkerType.None,
              targetMarker: EMarkerType.None,
              level: LEVEL,
              seed: (ROOT_SEED ^ hashSeed(node.id)) >>> 0,
            });
            return <Paths key={node.id} paths={out.paths} id={`edge-${node.id}`} />;
          }
          return (
            <path
              key={node.id}
              d={d}
              fill="none"
              stroke={visual.lineColor}
              strokeWidth={visual.lineWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={1}
              strokeDasharray={`${Math.min(1, t * 1.4)} 1`}
            />
          );
        })}
        {mind.summary && mind.summary.t > 0 && <Brace rect={mind.summary.brace} node={mind.summary.node} color={branchLine(1)} t={mind.summary.t} sketch={sketch} />}
        {/* ⌘F FindHighlightLayer 元素级高亮框 */}
        {matchNode && mind.findMatch && (
          <rect
            x={matchNode.x - 5 * inv}
            y={matchNode.y - 5 * inv}
            width={matchNode.width + 10 * inv}
            height={matchNode.height + 10 * inv}
            rx={10 * inv}
            fill="var(--tau-accent-soft)"
            fillOpacity={0.38 * mind.findMatch.t}
            stroke="var(--tau-accent)"
            strokeWidth={2.5 * inv}
            opacity={mind.findMatch.t}
          />
        )}
      </svg>
      {mind.nodes.map(node => {
        if (isHidden(node)) return null;
        const collapsedCount = collapsedSet.has(node.id) ? mind.nodes.filter(n => n.parent === node.id).length : 0;
        const findQuery = mind.findMatch && mind.findMatch.t > 0 && mind.findMatch.nodeId === node.id ? mind.findMatch.query : undefined;
        return (
          <MindNodeView
            key={node.id}
            node={node}
            t={mind.reveal[node.id] ?? 0}
            text={mind.text[node.id] ?? node.text}
            palette={mind.palette}
            selected={mind.selected.includes(node.id)}
            caret={mind.caret === node.id}
            collapsedCount={collapsedCount}
            findQuery={findQuery}
            sketch={sketch}
          />
        );
      })}
      {mind.summary && mind.summary.t > 0 && (
        <MindNodeView
          node={{ ...mind.summary.node, id: "summary", text: mind.summary.text, level: 3, branch: 1, side: 1 }}
          t={mind.summary.t}
          text={mind.summary.text}
          palette={mind.palette}
          selected={!!mind.summary.caret}
          caret={mind.summary.caret}
          sketch={sketch}
        />
      )}
      {mind.relation && mind.relation.t > 0 && (
        <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
          <MindRelationSvg rel={mind.relation} sketch={sketch} />
        </svg>
      )}
    </>
  );
}

/** 联系线：垂直出边、高拱绕过整棵导图顶部、垂直入边，彻底不穿模不压节点 */
function MindRelationSvg({ rel, sketch }: { rel: MindRelationItem; sketch: boolean }) {
  const [x1, y1] = rel.from;
  const [x2, y2] = rel.to;
  const topY = Math.min(y1, y2) - 82;
  const c1y = topY + 26;
  const c2y = topY - 12;
  const d = `M ${x1} ${y1} C ${x1} ${c1y} ${x2} ${c2y} ${x2} ${y2}`;
  const angle = Math.PI / 2;
  // 三次贝塞尔中点 t=0.5
  const lx = 0.5 * (x1 + x2);
  const ly = 0.125 * y1 + 0.375 * c1y + 0.375 * c2y + 0.125 * y2;
  const pillW = Math.max(76, [...rel.label].length * 10 + 24);
  return (
    <g opacity={Math.min(1, rel.t * 1.4)}>
      {sketch && rel.t >= 1 ? (
        <Paths
          paths={
            sketchArrow({
              d,
              color: "var(--tau-ink-3)",
              strokeWidth: 1.5,
              dashed: true,
              dashArray: [5, 5],
              sourceMarker: EMarkerType.None,
              targetMarker: EMarkerType.OpenArrow,
              level: LEVEL,
              seed: hashSeed("mind-rel"),
            }).paths
          }
          id="mind-rel"
        />
      ) : (
        <>
          <path d={d} fill="none" stroke="var(--tau-ink-3)" strokeWidth={1.5} strokeDasharray="5 5" strokeLinecap="round" strokeOpacity={0.85} />
          {rel.t > 0.8 && arrowHead(x2, y2, angle, "var(--tau-ink-3)", 8, 1.5)}
        </>
      )}
      {rel.t > 0.55 && (
        <g transform={`translate(${lx} ${ly})`}>
          <rect x={-pillW / 2} y={-12} width={pillW} height={24} rx={12} fill="var(--tau-bg-surface)" stroke="var(--tau-line-1)" strokeWidth={1} />
          <text textAnchor="middle" dominantBaseline="central" fontSize={11.5} fontWeight={500} fill="var(--tau-ink-2)" className={sketch ? HAND_TEXT : undefined}>
            {rel.label}
          </text>
        </g>
      )}
    </g>
  );
}

function MindNodeView({
  node,
  t,
  text,
  palette,
  selected,
  caret,
  collapsedCount = 0,
  findQuery,
  sketch,
}: {
  node: MindNode;
  t: number;
  text: string;
  palette: string;
  selected: boolean;
  caret?: boolean;
  collapsedCount?: number;
  findQuery?: string;
  sketch: boolean;
}) {
  if (t <= 0) return null;
  const visual = visualOf(node, palette);
  const pop = progress(t, 0, 1, ease.out);
  const seed = (ROOT_SEED ^ hashSeed(node.id)) >>> 0;
  return (
    <div
      className="absolute"
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
        opacity: Math.min(1, t * 2),
        transform: `scale(${0.6 + 0.4 * pop})`,
        transformOrigin: node.side === 1 ? "left center" : "right center",
      }}
    >
      {sketch ? (
        <svg className="absolute top-0 left-0 overflow-visible" width={node.width} height={node.height}>
          <Paths
            paths={sketchShape({
              outline: { kind: "rect", cornerRadius: visual.borderRadius },
              width: node.width,
              height: node.height,
              fill: visual.background || undefined,
              washAlpha: 1,
              stroke: visual.borderWidth > 0 ? visual.borderColor : undefined,
              strokeWidth: Math.max(1.2, visual.borderWidth),
              level: LEVEL,
              seed,
            })}
            id={`node-${node.id}`}
          />
        </svg>
      ) : (
        <div
          className="absolute top-0 left-0 box-border"
          style={{ background: visual.background, border: `${visual.borderWidth}px solid ${visual.borderColor}`, borderRadius: visual.borderRadius, width: node.width, height: node.height }}
        />
      )}
      {selected && <div className="ring-accent pointer-events-none absolute -inset-[4px] ring-2" style={{ borderRadius: visual.borderRadius + 4 }} />}
      <div
        className={clsx("relative box-border flex h-full items-center justify-center rounded-[4px] px-4 whitespace-nowrap", sketch && HAND_TEXT)}
        style={{ color: visual.textColor, fontSize: MIND_FONT, lineHeight: 1.57, fontWeight: node.level === 1 ? 700 : 400 }}
      >
        {findQuery && text.includes(findQuery) ? <span className="bg-accent text-ink-inverse rounded-[3px] px-1 py-0.5">{text}</span> : text}
        {caret && <i className="ml-px inline-block h-[1.1em] w-[1.5px]" style={{ background: visual.textColor }} />}
      </div>
      {collapsedCount > 0 && (
        <span
          className="bg-surface border-line-1 text-ink-2 absolute top-1/2 -right-3 grid size-[20px] -translate-y-1/2 place-items-center rounded-full border text-[10.5px] font-semibold tabular-nums shadow-sm"
          style={{ borderColor: visual.lineColor }}
        >
          +{collapsedCount}
        </span>
      )}
    </div>
  );
}

function Brace({ rect, node, color, t, sketch }: { rect: BoardRect; node: BoardRect; color: string; t: number; sketch: boolean }) {
  const x = rect.x;
  const top = rect.y;
  const bottom = rect.y + rect.height;
  const mid = (top + bottom) / 2;
  const d = `M ${x} ${top} Q ${x + 8} ${top} ${x + 8} ${top + 9} L ${x + 8} ${mid - 9} Q ${x + 8} ${mid} ${x + 17} ${mid} Q ${x + 8} ${mid} ${x + 8} ${mid + 9} L ${x + 8} ${bottom - 9} Q ${x + 8} ${bottom} ${x} ${bottom} M ${x + 17} ${mid} L ${node.x} ${mid}`;
  if (sketch) {
    const out = sketchArrow({ d, color, strokeWidth: 2, sourceMarker: EMarkerType.None, targetMarker: EMarkerType.None, level: LEVEL, seed: hashSeed("wb-brace") });
    return <Paths paths={out.paths} id="brace" />;
  }
  return <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" pathLength={1} strokeDasharray={`${Math.min(1, t * 1.3)} 1`} />;
}

function Boundary({ boundary, color, sketch }: { boundary: NonNullable<MindItem["boundary"]>; color: string; sketch: boolean }) {
  const { x, y, width, height } = boundary.rect;
  const t = boundary.t;
  return (
    <g opacity={Math.min(1, t * 1.5)}>
      <rect x={x} y={y} width={width} height={height} rx={12} style={{ fill: color }} fillOpacity={0.07} />
      {sketch ? (
        <g transform={`translate(${x} ${y})`}>
          <Paths
            paths={sketchShape({
              outline: { kind: "rect", cornerRadius: 12 },
              width,
              height,
              stroke: color,
              strokeWidth: 1.25,
              strokeOpacity: 0.55,
              strokeDash: "dashed",
              level: LEVEL,
              seed: hashSeed("wb-boundary"),
            })}
            id="boundary"
          />
        </g>
      ) : (
        <rect x={x} y={y} width={width} height={height} rx={12} fill="none" style={{ stroke: color }} strokeOpacity={0.55} strokeWidth={1.25} strokeDasharray="5 4" />
      )}
      <text x={x + 12} y={y + 15} fontSize={11.5} fontWeight={600} style={{ fill: color }} className={sketch ? HAND_TEXT : undefined}>
        {boundary.title}
      </text>
    </g>
  );
}

// —— 标签贴纸插件（plugins/tau-plugin-tag 几何精确复刻：胶囊 / 吊牌 / 胶带，微倾 + 手绘）

function tagOutlinePoints(shape: TagItem["shape"], width: number, height: number): Vec[] {
  const half = height / 2;
  const arc = (cx: number, cy: number, r: number, from: number, to: number, steps = 8): Vec[] =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const a = from + ((to - from) * i) / steps;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Vec;
    });
  if (shape === "pill") {
    const r = Math.min(half, width / 2);
    return [...arc(width - r, half, r, -Math.PI / 2, Math.PI / 2), ...arc(r, half, r, Math.PI / 2, (Math.PI * 3) / 2)];
  }
  if (shape === "hang") {
    const notch = height * 0.42;
    const r = Math.min(6, height / 4);
    return [[notch, 0], ...arc(width - r, r, r, -Math.PI / 2, 0, 4), ...arc(width - r, height - r, r, 0, Math.PI / 2, 4), [notch, height], [0, half]];
  }
  // 胶带：锯齿撕口
  const steps = Math.max(4, Math.round(height / 8));
  const tooth = Math.min(5, height / 6);
  const right = Array.from({ length: steps }, (_, i): Vec => [width - (i % 2 ? 0 : tooth), (height * (i + 1)) / steps]);
  const left = Array.from({ length: steps }, (_, i): Vec => [i % 2 ? 0 : tooth, height - (height * (i + 1)) / steps]);
  return [[0, 0], [width, 0], ...right, [0, height], ...left];
}

function TagStickerView({ tag, sketch }: { tag: TagItem; sketch: boolean }) {
  if (tag.appear <= 0) return null;
  const h = 38;
  const fontSize = h * 0.42;
  const textW = [...tag.text].reduce((w, ch) => w + (/[\x20-\x7e]/.test(ch) ? fontSize * 0.62 : fontSize), 0);
  const leftInset = tag.shape === "hang" ? h * 0.96 : h * 0.52;
  const rightInset = tag.shape === "hang" ? h * 0.48 : h * 0.52;
  const w = Math.max(h * 1.8, textW + leftInset + rightInset);
  const pts = tagOutlinePoints(tag.shape, w, h);
  const d = "M" + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L") + " Z";
  const ink = tag.tint === "ink" ? "var(--tau-ink-2)" : `var(--tau-tag-${tag.tint})`;
  const soft = tag.tint === "ink" ? "var(--tau-bg-surface)" : `var(--tau-tag-${tag.tint}-soft)`;
  const isTape = tag.shape === "tape";
  const tapeFill = `color-mix(in srgb, ${soft} 76%, ${ink} 24%)`;
  const tapeStroke = `color-mix(in srgb, ${ink} 34%, transparent)`;
  const labelColor = isTape ? `color-mix(in srgb, ${ink} 76%, var(--tau-ink-1) 24%)` : ink;
  const hole = { cx: h * 0.42 + 6, cy: h / 2, r: h * 0.11 };
  const pop = progress(tag.appear, 0, 1, ease.out);

  return (
    <div
      className="absolute"
      style={{
        left: tag.x,
        top: tag.y,
        width: w,
        height: h,
        opacity: Math.min(1, tag.appear * 2),
        transform: `rotate(${tag.rotation}deg) scale(${0.75 + 0.25 * pop})`,
        transformOrigin: "center center",
      }}
    >
      <svg width={w} height={h} className="absolute top-0 left-0 overflow-visible">
        {tag.shape === "hang" && (
          <path
            d={`M ${hole.cx - hole.r} ${hole.cy} C ${hole.cx - 18} ${hole.cy - 14} ${hole.cx - 26} ${hole.cy - 6} ${hole.cx - 32} ${hole.cy - 16}`}
            fill="none"
            stroke="var(--tau-ink-3)"
            strokeWidth={1.25}
            strokeLinecap="round"
          />
        )}
        {sketch ? (
          <Paths
            paths={sketchShape({
              outline: { kind: "path", paths: [d] },
              width: w,
              height: h,
              fill: isTape ? tapeFill : soft,
              fillOpacity: isTape ? 0.88 : 1,
              washAlpha: 1,
              stroke: isTape ? tapeStroke : ink,
              strokeWidth: isTape ? 1.1 : 1.5,
              level: LEVEL,
              seed: hashSeed(tag.id),
            })}
            id={tag.id}
          />
        ) : (
          <path d={d} fill={isTape ? tapeFill : soft} fillOpacity={isTape ? 0.88 : 1} stroke={isTape ? tapeStroke : ink} strokeWidth={isTape ? 1 : 1.5} strokeLinejoin="round" />
        )}
        {tag.shape === "hang" && <circle cx={hole.cx} cy={hole.cy} r={hole.r} fill="var(--tau-bg-page)" stroke={ink} strokeWidth={1.3} />}
      </svg>
      <div
        className={clsx("relative flex h-full items-center font-semibold whitespace-nowrap", sketch && HAND_TEXT)}
        style={{ paddingLeft: leftInset, paddingRight: rightInset, fontSize, color: labelColor }}
      >
        {tag.text}
        {tag.caret && <i className="ml-0.5 inline-block h-[1em] w-[1.5px]" style={{ background: labelColor }} />}
      </div>
      {tag.selected && <SelectionBox rect={{ x: -3, y: -3, width: w + 6, height: h + 6 }} radius={6} />}
    </div>
  );
}

// —— 火柴人

export function StickGlyph({ pose: key, sketch, size }: { pose: string; sketch: boolean; size?: number }) {
  const pose = getStickPose(key);
  if (!pose) return null;
  const strokes = buildStickStrokes(pose, { body: "classic", tint: "color" });
  const [w, h] = stickNaturalSize(pose);
  const scale = size ? size / Math.max(w, h) : 1;
  const viewBox = `${-STICK_PADDING} ${-STICK_PADDING} ${w} ${h}`;
  if (sketch) {
    const out = renderStickSketch(strokes, LEVEL, hashSeed(`stick-${key}`));
    return (
      <svg width={w * scale} height={h * scale} viewBox={viewBox} className="overflow-visible">
        <Paths paths={out.paths} id={`stick-${key}`} />
        {out.texts.map((t, i) => (
          <text
            key={i}
            x={t.x}
            y={t.y}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize={t.size}
            fill="var(--tau-ink-1)"
            className={HAND_TEXT}
            transform={t.rotate ? `rotate(${t.rotate} ${t.x} ${t.y})` : undefined}
          >
            {t.text}
          </text>
        ))}
      </svg>
    );
  }
  const out = renderStickPrecise(strokes);
  return (
    <svg width={w * scale} height={h * scale} viewBox={viewBox} className="overflow-visible" strokeLinecap="round" strokeLinejoin="round">
      {out.paths.map((p, i) => (
        <path key={i} d={p.d} fill={p.fill} stroke={p.stroke} strokeWidth={p.strokeWidth} />
      ))}
      {out.texts.map((t, i) => (
        <text key={i} x={t.x} y={t.y} textAnchor="middle" dominantBaseline="middle" fontSize={t.size} fill="var(--tau-ink-1)">
          {t.text}
        </text>
      ))}
    </svg>
  );
}

export function stickSize(key: string) {
  const pose = getStickPose(key);
  const [w, h] = pose ? stickNaturalSize(pose) : [132, 172];
  return { width: w, height: h };
}

function StickView({ stick, sketch }: { stick: StickItem; sketch: boolean }) {
  if (stick.appear <= 0) return null;
  const { width, height } = stickSize(stick.pose);
  return (
    <div
      className="absolute"
      style={{
        left: stick.x,
        top: stick.y,
        width,
        height,
        opacity: Math.min(1, stick.appear * 2),
        transform: `scale(${0.7 + 0.3 * progress(stick.appear, 0, 1, ease.out)})`,
        transformOrigin: "center bottom",
      }}
    >
      <StickGlyph pose={stick.pose} sketch={sketch} />
      {stick.selected && <SelectionBox rect={{ x: 0, y: 0, width, height }} radius={2} />}
    </div>
  );
}

// —— 助手标记、激光笔

function AgentMarkView({ mark, zoom }: { mark: AgentMark; zoom: number }) {
  if (mark.t <= 0) return null;
  const { x, y, width, height } = mark.rect;
  return (
    <div className="pointer-events-none absolute" style={{ left: x, top: y, width, height, opacity: mark.t, color: AGENT_COLOR }}>
      <div className="absolute inset-0 rounded-[8px]" style={{ background: "currentColor", opacity: 0.06 }} />
      <div className="absolute inset-0 rounded-[8px]" style={{ border: `${1.6 / zoom}px solid currentColor` }} />
      <span
        className="text-tau-tiny shadow-card absolute bottom-full left-0 mb-1 px-2 py-0.5 leading-[18px] font-medium whitespace-nowrap text-white"
        style={{ background: AGENT_COLOR, borderRadius: "6px 6px 6px 2px", transform: `scale(${1 / zoom})`, transformOrigin: "left bottom" }}
      >
        助手
      </span>
    </div>
  );
}

function LaserTrail({ points, zoom }: { points: Vec[]; zoom: number }) {
  if (points.length < 2) return null;
  return (
    <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
      {points.slice(1).map((p, i) => {
        const life = (i + 1) / (points.length - 1);
        const prev = points[i];
        return (
          <line
            key={i}
            x1={prev[0]}
            y1={prev[1]}
            x2={p[0]}
            y2={p[1]}
            stroke="var(--tau-accent)"
            strokeWidth={(1.6 + life ** 1.8 * 10.5) / zoom}
            strokeOpacity={0.12 + life ** 1.4 * 0.88}
            strokeLinecap="round"
          />
        );
      })}
    </svg>
  );
}

// —— 兼容保留 BookPage 导出（WhiteboardPanels 旧 PDF 预览用）

export type PdfPage = { book: string; chapter: string; heading: string; paragraphs: string[]; number: number };

export function BookPage({ page, scale = 1, body }: { page: PdfPage; scale?: number; body?: ReactNode }) {
  return (
    <div
      className="font-display pointer-events-none absolute top-0 left-0 origin-top-left bg-white text-[#2b2a28]"
      style={{ width: 560, height: 792, transform: scale !== 1 ? `scale(${scale})` : undefined }}
    >
      <div className="flex items-baseline justify-between border-b border-[#d8d4cc] px-[56px] pt-[34px] pb-2 text-[11px] tracking-[0.12em] text-[#8a857c]">
        <span>{page.book}</span>
        <span>{page.chapter}</span>
      </div>
      <div className="px-[56px] pt-[30px]">
        <div className="mb-[22px] text-center text-[19px] font-semibold tracking-[0.08em]">{page.heading}</div>
        {body ??
          page.paragraphs.map((p, i) => (
            <p key={i} className="mb-[10px] text-justify indent-[2em] text-[13.5px] leading-[1.95]">
              {p}
            </p>
          ))}
      </div>
      <div className="absolute inset-x-0 bottom-[30px] text-center text-[11px] text-[#8a857c] tabular-nums">{page.number}</div>
    </div>
  );
}

export function PromoBoard({
  view,
  width,
  height,
  sketch,
  content,
  hits = [],
  frame = 0,
  children,
}: {
  view: BoardView;
  width: number;
  height: number;
  sketch: boolean;
  content: BoardContent;
  hits?: BoardHit[];
  /** 当前帧号：驱动正交连线的确定性流动光点 */
  frame?: number;
  children?: ReactNode;
}) {
  const { zoom } = view;
  return (
    <div className="absolute inset-0 overflow-hidden bg-[radial-gradient(var(--tau-line-2)_1px,transparent_1px)] bg-[length:24px_24px]">
      <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${width / 2}px, ${height / 2}px) scale(${zoom}) translate(${-view.x}px, ${-view.y}px)` }}>
        {content.frames.map(f => (
          <FrameView key={f.id} frame={f} sketch={sketch} />
        ))}
        {content.mind && <MindView mind={content.mind} sketch={sketch} zoom={zoom} />}
        {content.archNodes && <ArchNodesView nodes={content.archNodes} sketch={sketch} />}
        {content.docs.map(item => (
          <div key={item.doc.id}>
            <DocCard doc={item.doc} state={{ appear: item.appear }} frame={0} />
            {item.selected && item.appear >= 1 && <SelectionBox rect={item.doc} />}
            {item.anchors && item.appear >= 1 && <Anchors rect={item.doc} />}
          </div>
        ))}
        {content.excerpt && <ExcerptCard excerpt={content.excerpt} />}
        {content.extraExcerpts?.map((excerpt, i) => (
          <ExcerptCard key={i} excerpt={excerpt} />
        ))}
        {content.video && <VideoCardView video={content.video} frame={frame} />}
        {content.contentBox && <ContentBoxView box={content.contentBox} sketch={sketch} />}
        <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
          {content.links.map(link => (
            <LinkView key={link.id} link={link} sketch={sketch} />
          ))}
          {content.orthoArrows?.map(arrow => (
            <OrthoArrowView key={arrow.id} arrow={arrow} sketch={sketch} frame={frame} zoom={zoom} />
          ))}
        </svg>
        {content.gapGuides && content.gapGuides.length > 0 && <GapGuidesView guides={content.gapGuides} zoom={zoom} />}
        {content.ghosts && <Ghosts ghosts={content.ghosts} />}
        {content.tags?.map(tag => (
          <TagStickerView key={tag.id} tag={tag} sketch={sketch} />
        ))}
        {content.stick && <StickView stick={content.stick} sketch={sketch} />}
        {content.agent && <AgentMarkView mark={content.agent} zoom={zoom} />}
        {content.marquee && content.marquee.t > 0 && (
          <div
            className="border-accent pointer-events-none absolute border"
            style={{
              left: content.marquee.rect.x,
              top: content.marquee.rect.y,
              width: content.marquee.rect.width,
              height: content.marquee.rect.height,
              background: "color-mix(in srgb, var(--tau-accent) 6%, transparent)",
              borderWidth: 1 / zoom,
            }}
          />
        )}
        {content.selectBox && <SelectionBox rect={content.selectBox} radius={6} />}
        {content.laser && <LaserTrail points={content.laser.points} zoom={zoom} />}
        {children}
      </div>
      {hits.map(hit => {
        const a = toCanvas(view, width, height, hit.rect.x, hit.rect.y);
        return (
          <span
            key={hit.name}
            data-hit={hit.name}
            className="pointer-events-none absolute"
            style={{ left: Math.round(a.x), top: Math.round(a.y), width: Math.round(hit.rect.width * zoom), height: Math.round(hit.rect.height * zoom) }}
          />
        );
      })}
    </div>
  );
}
