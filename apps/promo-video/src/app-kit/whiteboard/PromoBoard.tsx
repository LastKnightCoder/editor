/**
 * 白板宣传片的画布：资料卡、PDF、摘录、相关建议、连线、画框、思维导图（概要 / 外框 / 两种布局）、形状流程、火柴人、助手的协作标记与激光笔。
 * 样式摘自 apps/desktop/src/features/shared/whiteboard/components/Document（DocumentCard / PdfFace / ExcerptCard / SuggestionLayer）、
 * packages/whiteboard（Frame、MindRanges、collaboration/presence、PresentationMode）与 plugins/tau-plugin-stickman（StickFigure）。
 * 画风切手绘时形状、连线、画框、导图与人物换成软件的手绘算法（engine/、stickman/ 的副本，种子取元素 id 的哈希）；文档卡不受画风影响。
 * 一切按板坐标摆，view 决定哪一点对准画布中心、缩放多少；hits 是要给光标点的区域（板坐标），画在未缩放的画布层上，外壳才量得准。
 */
import type { CSSProperties, ReactNode } from "react";
import clsx from "clsx";
import { BookOpen, CornerDownRight, FileText, Layers } from "lucide-react";
import { ease, progress } from "../../brand/motion";
import { DocCard } from "../parts/ComposeBoard";
import type { ComposeDoc } from "../../mock/compose";
import type { BoardRect, FlowShape, MindLayout, MindNode } from "../../mock/whiteboard";
import { MIND_FONT } from "../../mock/whiteboard";
import { EMarkerType, hashSeed, MindThemeUtil, sketchArrow, sketchShape, type SketchPath } from "./sketch";
import { buildStickStrokes } from "./stickman/strokes";
import { renderStickPrecise, renderStickSketch } from "./stickman/render";
import { getStickPose, stickNaturalSize } from "./stickman/poses";
import { STICK_PADDING } from "./stickman/constants";

export type BoardView = { x: number; y: number; zoom: number };
export type Vec = [number, number];

export type DocItem = { doc: ComposeDoc; appear: number; selected?: boolean; anchors?: boolean };
export type PdfItem = BoardRect & { title: string; page: number; pages: number; appear: number; selected?: boolean };
/** 摘录卡；scale 给出时按它缩放（从阅读区飞出来），glow 是落定后强调色描边的脉冲 */
export type ExcerptItem = BoardRect & { quote: string; source: string; appear: number; selected?: boolean; lift?: number; scale?: number; glow?: number };
export type GhostItem = BoardRect & { kind: string; reason: string; title: string; summary: string; appear: number; hover?: boolean };
/** 连线：fromDir 是离开起点的方向，toDir 是进入终点的方向（单位向量）；缺省按两端相对位置取横或竖 */
export type LinkItem = { id: string; from: Vec; to: Vec; t: number; dashed?: boolean; fromDir?: Vec; toDir?: Vec };
export type FrameItem = { id: string; rect: BoardRect; name: string; t: number; caret?: boolean; selected?: boolean };
export type MindItem = {
  nodes: MindNode[];
  layout: MindLayout;
  reveal: Record<string, number>;
  text: Record<string, string>;
  selected: string[];
  caret?: string;
  summary?: { brace: BoardRect; node: BoardRect; text: string; t: number; caret?: boolean };
  boundary?: { rect: BoardRect; title: string; t: number };
  palette: string;
};
export type FlowItem = { shapes: FlowShape[]; reveal: number[]; arrows: number[] };
export type StickItem = { x: number; y: number; pose: string; appear: number; selected?: boolean };
export type AgentMark = { rect: BoardRect; t: number };
export type BoardHit = { name: string; rect: BoardRect };

export type BoardContent = {
  docs: DocItem[];
  pdf?: PdfItem;
  excerpt?: ExcerptItem;
  ghosts?: { from: Vec; items: GhostItem[] };
  links: LinkItem[];
  frames: FrameItem[];
  mind?: MindItem;
  flow?: FlowItem;
  stick?: StickItem;
  agent?: AgentMark;
  marquee?: { rect: BoardRect; t: number };
  /** 框选后的整组选中框 */
  selectBox?: BoardRect;
  /** 激光笔轨迹：板坐标的点，最新的在末尾，life 1→0 */
  laser?: { points: Vec[] };
};

const LEVEL = "natural" as const;
export const HAND_TEXT = "font-tau-hand [font-variation-settings:'wght'_480,'INFM'_40]";
const FRAME_STYLE = { background: "rgba(59, 130, 246, 0.1)", border: "#3b82f6" };
const LINK_COLOR = "var(--tau-ink-3)";
const AGENT_COLOR = "oklch(0.6 0.13 130)";

/** 板坐标 → 画布像素 */
export function toCanvas(view: BoardView, width: number, height: number, x: number, y: number) {
  return { x: width / 2 + (x - view.x) * view.zoom, y: height / 2 + (y - view.y) * view.zoom };
}

/** 手绘路径；dashMask 用 SVG 遮罩只露出虚线段 */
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

// —— 连线

function arrowHead(x2: number, y2: number, angle: number, color: string, size = 9) {
  const p1 = [x2 - size * Math.cos(angle - 0.45), y2 - size * Math.sin(angle - 0.45)];
  const p2 = [x2 - size * Math.cos(angle + 0.45), y2 - size * Math.sin(angle + 0.45)];
  return <path d={`M ${p1[0]} ${p1[1]} L ${x2} ${y2} L ${p2[0]} ${p2[1]}`} fill="none" style={{ stroke: color }} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />;
}

const axisDir = (from: Vec, to: Vec): Vec => {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  return Math.abs(dx) >= Math.abs(dy) ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dy) || 1];
};

/** 曲线连线的路径：两端沿各自方向伸出，控制点取两端距离的 0.45 */
export function linkPath(link: Pick<LinkItem, "from" | "to" | "fromDir" | "toDir">) {
  const [x1, y1] = link.from;
  const [x2, y2] = link.to;
  const a = link.fromDir ?? axisDir(link.from, link.to);
  const b = link.toDir ?? axisDir(link.from, link.to);
  const k = Math.hypot(x2 - x1, y2 - y1) * 0.45;
  return { d: `M ${x1} ${y1} C ${x1 + a[0] * k} ${y1 + a[1] * k} ${x2 - b[0] * k} ${y2 - b[1] * k} ${x2} ${y2}`, angle: Math.atan2(b[1], b[0]) };
}

/** 曲线箭头：线型「曲线」、1.6px、灰色、终点开口箭头（连线沿用上次的箭头样式，片里统一用这一套）；t 从起点画出 */
function LinkView({ link, sketch }: { link: LinkItem; sketch: boolean }) {
  if (link.t <= 0) return null;
  const { d, angle } = linkPath(link);
  const [x2, y2] = link.to;
  if (sketch && link.t >= 1) {
    const out = sketchArrow({
      d,
      color: LINK_COLOR,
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
      <path d={d} fill="none" style={{ stroke: LINK_COLOR }} strokeWidth={1.6} strokeLinecap="round" pathLength={link.dashed ? undefined : 1} strokeDasharray={link.dashed ? "6 6" : `${link.t} 1`} />
      {link.t > 0.92 && arrowHead(x2, y2, angle, LINK_COLOR)}
    </g>
  );
}

// —— 文档

/** 选中框：1px 强调色圆角框 + 四角手柄（外 r5 强调色、内 r3 纸色） */
function SelectionBox({ rect, radius = 16 }: { rect: BoardRect; radius?: number }) {
  const corners: Vec[] = [
    [rect.x, rect.y],
    [rect.x + rect.width, rect.y],
    [rect.x, rect.y + rect.height],
    [rect.x + rect.width, rect.y + rect.height],
  ];
  return (
    <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
      <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx={radius} fill="none" stroke="var(--tau-accent)" strokeWidth={1} />
      {corners.map(([x, y], i) => (
        <g key={i}>
          <circle cx={x} cy={y} r={5} fill="var(--tau-accent)" />
          <circle cx={x} cy={y} r={3} fill="var(--tau-bg-surface)" />
        </g>
      ))}
    </svg>
  );
}

/** 连接点：边中点外 20 处的四个点 */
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
const appearStyle = (appear: number): CSSProperties => ({ opacity: Math.min(1, appear * 1.5), transform: `translateY(${(1 - appear) * 24}px) scale(${0.94 + 0.06 * appear})` });

/**
 * PDF 卡：身后两张错开的纸，卡面是上次读到的那一页。软件里卡面是渲染好的页面图，这里按书页排出来：
 * 页眉（书名 · 章名）+ 细线、宋体两端对齐首行缩进的正文、页脚页码；右下角是页码签
 */
function PdfCard({ pdf, page }: { pdf: PdfItem; page: PdfPage }) {
  if (pdf.appear <= 0) return null;
  return (
    <div className="absolute" style={{ left: pdf.x, top: pdf.y, width: pdf.width, height: pdf.height, opacity: pdf.appear, transform: `scale(${0.96 + 0.04 * pdf.appear})` }}>
      <div className="bg-surface border-line-1 absolute inset-0 rounded-[4px] border" style={{ transform: "translate(6px, 6px)" }} />
      <div className="bg-surface border-line-1 absolute inset-0 rounded-[4px] border" style={{ transform: "translate(3px, 3px)" }} />
      <div className="shadow-paper absolute inset-0 overflow-hidden rounded-[4px] bg-white">
        <BookPage page={page} scale={pdf.width / 560} />
        <span className="bg-surface/90 border-line-1 text-ink-2 absolute right-2 bottom-2 rounded-full border px-2 text-[11px] leading-5 tabular-nums">
          {pdf.page} / {pdf.pages}
        </span>
      </div>
    </div>
  );
}

export type PdfPage = { book: string; chapter: string; heading: string; paragraphs: string[]; number: number };

/** 一页书：版宽 560（A5 比例），按 scale 整体缩放；children 画在正文里（划线高亮、工具条由阅读区自己排） */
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

/** 摘录卡：左侧高亮色条、原文、来源条「标题 · 第 N 页」 */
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
      <span className="bg-tag-4 w-1 flex-none" />
      <div className="flex min-w-0 flex-1 flex-col px-3.5 pt-3 pb-2">
        <p className="text-ink-1 line-clamp-5 flex-1 text-[14px] leading-relaxed">{excerpt.quote}</p>
        <span className="text-ink-3 inline-flex items-center gap-1 text-[11.5px]">
          <CornerDownRight className="size-3" strokeWidth={1.75} />
          {excerpt.source}
        </span>
      </div>
    </div>
  );
}

const KIND_ICON: Record<string, typeof Layers> = { 卡片: Layers, 文章: FileText, 日记: BookOpen };

/** 相关建议：240×84 虚框卡，理由在第一行，虚线从选中的卡连过来 */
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
            <span className="text-ink-1 mt-1 line-clamp-1 text-[14px] leading-snug font-semibold">{g.title}</span>
            <span className="text-ink-3 mt-0.5 truncate text-[12px]">{g.summary}</span>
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
          <div className="absolute inset-0" style={{ background: FRAME_STYLE.background, borderRadius: 8 }} />
          <svg className="absolute top-0 left-0 overflow-visible" width={width} height={height}>
            <Paths
              paths={sketchShape({ outline: { kind: "rect", cornerRadius: 8 }, width, height, stroke: FRAME_STYLE.border, strokeWidth: 2, level: LEVEL, seed: hashSeed(frame.id) })}
              id={frame.id}
            />
          </svg>
        </>
      ) : (
        <div className="absolute inset-0" style={{ background: FRAME_STYLE.background, border: `2px solid ${FRAME_STYLE.border}`, borderRadius: 8 }} />
      )}
      {frame.selected && <div className="ring-accent pointer-events-none absolute -inset-[3px] rounded-[10px] ring-1" />}
      <div className="absolute left-0 flex items-center" style={{ top: -50, height: 40 }}>
        <span
          className={clsx("flex h-full w-fit min-w-5 items-center rounded-lg px-2 py-1 text-center text-sm font-medium whitespace-nowrap", sketch && HAND_TEXT)}
          style={{ background: FRAME_STYLE.border, color: "#ffffff", textShadow: "0 1px 1px rgba(0,0,0,0.25)" }}
        >
          {frame.name}
          {frame.caret && <i className="ml-px inline-block h-[1.1em] w-[1.5px] bg-white" />}
        </span>
      </div>
    </div>
  );
}
// —— 思维导图

const visualOf = (node: MindNode, palette: string) => MindThemeUtil.getNodeVisual({ themeId: palette, themeStyle: "solid" }, node.level, node.branch, "light");
const ROOT_SEED = hashSeed("wb-mind-root");

/** 父 → 子的连线：思维导图是左右两侧的 S 形曲线；组织结构图是从上往下的折线（子项挂在分支左侧的竖线上） */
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

function MindView({ mind, sketch }: { mind: MindItem; sketch: boolean }) {
  const byId = new Map(mind.nodes.map(n => [n.id, n]));
  const branchLine = (branch: number) => MindThemeUtil.getNodeVisual({ themeId: mind.palette, themeStyle: "solid" }, 2, branch, "light").lineColor;
  return (
    <>
      <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
        {mind.boundary && mind.boundary.t > 0 && <Boundary boundary={mind.boundary} color={branchLine(1)} sketch={sketch} />}
        {mind.nodes.map(node => {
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
      </svg>
      {mind.nodes.map(node => (
        <MindNodeView
          key={node.id}
          node={node}
          t={mind.reveal[node.id] ?? 0}
          text={mind.text[node.id] ?? node.text}
          palette={mind.palette}
          selected={mind.selected.includes(node.id)}
          caret={mind.caret === node.id}
          sketch={sketch}
        />
      ))}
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
    </>
  );
}

function MindNodeView({ node, t, text, palette, selected, caret, sketch }: { node: MindNode; t: number; text: string; palette: string; selected: boolean; caret?: boolean; sketch: boolean }) {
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
        {text}
        {caret && <i className="ml-px inline-block h-[1.1em] w-[1.5px]" style={{ background: visual.textColor }} />}
      </div>
    </div>
  );
}

/** 概要：贴着范围右侧的大括号（尖端深 17、拐角 9）+ 连到概要节点的短线 */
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

/** 外框：圆角 12 的虚线框，底是线色 7%，描边线色 55%；标题在框内左上 */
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
// —— 流程（AI 画的三个圆角矩形 + 箭头）

function FlowView({ flow, sketch }: { flow: FlowItem; sketch: boolean }) {
  return (
    <>
      <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
        {flow.shapes.map((shape, i) => {
          const t = flow.reveal[i] ?? 0;
          if (t <= 0) return null;
          const stroke = `var(--tau-tag-${shape.tag})`;
          if (sketch) {
            return (
              <g key={shape.id} transform={`translate(${shape.x} ${shape.y})`}>
                <Paths
                  paths={sketchShape({
                    outline: { kind: "rect", cornerRadius: 10 },
                    width: shape.width,
                    height: shape.height,
                    stroke,
                    strokeWidth: 2,
                    fill: stroke,
                    fillOpacity: 0.55,
                    fillStyle: "hatch",
                    level: LEVEL,
                    seed: hashSeed(shape.id),
                  })}
                  id={shape.id}
                />
              </g>
            );
          }
          return (
            <g key={shape.id} transform={`translate(${shape.x} ${shape.y})`} opacity={Math.min(1, t * 2)}>
              <rect width={shape.width} height={shape.height} rx={10} style={{ fill: `var(--tau-tag-${shape.tag}-soft)` }} opacity={progress(t, 0.5, 0.5)} />
              <rect width={shape.width} height={shape.height} rx={10} fill="none" style={{ stroke }} strokeWidth={2} pathLength={1} strokeDasharray={`${Math.min(1, t * 1.6)} 1`} />
            </g>
          );
        })}
        {flow.shapes.slice(1).map((shape, i) => {
          const prev = flow.shapes[i];
          return (
            <LinkView
              key={shape.id}
              link={{ id: `flow-arrow-${i}`, from: [prev.x + prev.width + 8, prev.y + prev.height / 2], to: [shape.x - 8, shape.y + shape.height / 2], t: flow.arrows[i] ?? 0 }}
              sketch={sketch}
            />
          );
        })}
      </svg>
      {flow.shapes.map((shape, i) => (
        <div
          key={shape.id}
          className={clsx("text-ink-1 absolute flex items-center justify-center text-[16px] font-medium", sketch && HAND_TEXT)}
          style={{ left: shape.x, top: shape.y, width: shape.width, height: shape.height, opacity: progress(flow.reveal[i] ?? 0, 0.6, 0.4) }}
        >
          {shape.label}
        </div>
      ))}
    </>
  );
}

// —— 火柴人（经典形体、点缀着色）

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

/** 人物在板上的大小：姿态的自然尺寸（含留白） */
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

// —— 助手的协作标记、框选、激光笔

function AgentMarkView({ mark, zoom }: { mark: AgentMark; zoom: number }) {
  if (mark.t <= 0) return null;
  const { x, y, width, height } = mark.rect;
  return (
    <div className="pointer-events-none absolute" style={{ left: x, top: y, width, height, opacity: mark.t, color: AGENT_COLOR }}>
      <div className="absolute inset-0 rounded-[6px]" style={{ background: "currentColor", opacity: 0.06 }} />
      <div className="absolute inset-0 rounded-[6px]" style={{ border: `${1.5 / zoom}px solid currentColor` }} />
      <span
        className="text-tau-tiny shadow-card absolute bottom-full left-0 mb-1 px-2 py-0.5 leading-[18px] font-medium whitespace-nowrap text-white"
        style={{ background: AGENT_COLOR, borderRadius: "6px 6px 6px 2px", transform: `scale(${1 / zoom})`, transformOrigin: "left bottom" }}
      >
        助手
      </span>
    </div>
  );
}

/** 激光笔：强调色的渐细带子，越旧越细越淡 */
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

export function PromoBoard({
  view,
  width,
  height,
  sketch,
  content,
  hits = [],
  pdfFace,
  children,
}: {
  view: BoardView;
  width: number;
  height: number;
  sketch: boolean;
  content: BoardContent;
  hits?: BoardHit[];
  /** PDF 卡面那一页的内容 */
  pdfFace?: PdfPage;
  /** 画在板坐标里、在所有元素之上的内容 */
  children?: ReactNode;
}) {
  const { zoom } = view;
  return (
    <div className="absolute inset-0 overflow-hidden">
      <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${width / 2}px, ${height / 2}px) scale(${zoom}) translate(${-view.x}px, ${-view.y}px)` }}>
        {content.frames.map(frame => (
          <FrameView key={frame.id} frame={frame} sketch={sketch} />
        ))}
        {content.mind && <MindView mind={content.mind} sketch={sketch} />}
        {content.flow && <FlowView flow={content.flow} sketch={sketch} />}
        {content.docs.map(item => (
          <div key={item.doc.id}>
            <DocCard doc={item.doc} state={{ appear: item.appear }} frame={0} />
            {item.selected && item.appear >= 1 && <SelectionBox rect={item.doc} />}
            {item.anchors && item.appear >= 1 && <Anchors rect={item.doc} />}
          </div>
        ))}
        {content.pdf && pdfFace && <PdfCard pdf={content.pdf} page={pdfFace} />}
        {content.pdf?.selected && <SelectionBox rect={content.pdf} radius={4} />}
        {content.excerpt && <ExcerptCard excerpt={content.excerpt} />}
        <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
          {content.links.map(link => (
            <LinkView key={link.id} link={link} sketch={sketch} />
          ))}
        </svg>
        {content.ghosts && <Ghosts ghosts={content.ghosts} />}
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
        {content.selectBox && <SelectionBox rect={content.selectBox} radius={4} />}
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
