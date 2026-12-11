/**
 * 白板宣传片 v2 画面（方向 A：Transformer 精读与推导）：
 * 0. 成品开场（手绘风全貌特写拉开）
 * 1. PDF 宽分屏伴写（直落右侧白板 + 原地回跳）→ 点「在页面中打开」进全屏白板 → B 站视频笔记 420px 抽屉 → `/` 放卡片 + `R` 长出相关
 * 2. 富文本内容框（`/` 插入 KaTeX 公式与表格 + 4 种外观 + 相对字号 + 右键「创建为 › 卡片」）
 * 3. 丝滑编辑（⌘D 等距排布 + 48 测距线 + ⌘⌥C/V 刷样式）→ 正交线 A* 避障 + 胶囊拐点 + 流动动画 → 导图（概要 / 联系线 / 布局预览）→ ⌘F 查找自动展开折叠分支
 * 4. AI 协同画图（⌘J 停靠栏 + 绿色「助手」标记加外框补 Decoder）
 * 5. 倾斜标签贴纸 + 火柴人 → 一键手绘（2.8 秒停留）→ 多页页签一瞥 → 全屏放映 + 激光笔 → Z 全览收尾
 */
import type { ReactNode } from "react";
import { AppWindow } from "../../../app-kit/AppWindow";
import { PresentationScreen, WhiteboardPage, type BoardSheetTab, type BoardTool } from "../../../app-kit/pages/WhiteboardPage";
import { DockShell, ToolRow, UserBubble, appear as appearStyle } from "../../../app-kit/parts/AssistDock";
import { Toast } from "../../../app-kit/parts/Toast";
import {
  arrowAttrButtons,
  BoardCrumb,
  CanvasFindBar,
  contentAttrButtons,
  ContentBoxSlashMenu,
  ContentCreateAsMenu,
  ContentStylePopover,
  ExcerptDragGhost,
  ExtensionMenu,
  FloatingAttrBar,
  FontScalePopover,
  LayoutPopover,
  mindRootButtons,
  PdfSplitLeftPane,
  PresentMenu,
  QuickInsertPanel,
  SketchMenu,
  VideoContextMenu,
  WhiteboardDockShell,
  WhiteboardVideoNoteDrawer,
} from "../../../app-kit/parts/WhiteboardPanels";
import { WindowLayer } from "../../../app-kit/parts/WindowLayer";
import {
  PromoBoard,
  toCanvas,
  type ArchNodeItem,
  type BoardContent,
  type BoardHit,
  type BoardView,
  type ContentBoxItem,
  type GhostItem,
  type LinkItem,
  type OrthoArrowItem,
  type TagItem,
  type Vec,
} from "../../../app-kit/whiteboard/PromoBoard";
import { CalloutTag, type ArrowDir, type CalloutTone } from "../../../kit/CalloutTag";
import { dragEase } from "../../../kit/Cursor";
import { ease, mix, progress } from "../../../brand/motion";
import { FEATURE_WINDOW } from "../../../mock/videonote";
import {
  ARCH_PAGE,
  ASK_BOARD,
  BOARD_BOUNDS,
  BOUNDARY,
  CONTENT_BOX,
  DECODER_NODES,
  DOCS,
  ENCODER_NODES,
  EXCERPT,
  EXCERPT_QUOTE,
  FIND_QUERY,
  FIND_TARGET_NODE,
  FRAMES,
  INSERT_ROWS,
  MIND_LAYOUTS,
  MIND_RELATION,
  mindNode,
  OBSTACLE_CARD,
  RELATED,
  SLIDES,
  STICK,
  SUMMARY,
  TAG_STICKERS,
  VIDEO_CARD,
  WB,
  type BoardRect,
  type ContentBoxVariant,
} from "../../../mock/whiteboard";
import type { Scene } from "../shared/FeatureFrame";
import { mark, NEVER, ramp, typedText, type Replay } from "../shared/run.ts";
import type { Timeline } from "../shared/timeline.ts";
import { WB_CALLOUT_COPY } from "./script.ts";

const EMPTY_REPLAY: Replay = { start: 0, end: 0, captions: [], keys: [], clicks: [], drags: [], stops: [], typings: [], marks: {}, sfx: [], spots: [] };

/** 全屏白板纸面（1760×990 减去 218 侧栏、4 间距、46 标题栏与页边距） */
const CANVAS = { left: 238, top: 50, width: 1506, height: 924 };
/** 右侧 AI 停靠栏占掉的宽度（400 + 18） */
const DOCK_W = 418;
/** PDF 宽分屏下右侧 WhiteboardDock 尺寸（侧栏收起 58px，总内容宽 1698px，右栏 830px） */
const PDF_DOCK_W = 830;
const PDF_DOCK_CANVAS = { width: 830, height: 876 };
const PALETTE = "classic";

const VIEWS = {
  /** PDF 伴写右侧 dock 的白板视口 */
  pdfDock: { x: 190, y: 230, zoom: 1.0 },
  /** 全屏白板：资料区（摘录 + 视频 + 卡片） */
  sources: { x: 450, y: 340, zoom: 0.94 },
  /** 富文本内容框特写 */
  contentBox: { x: 340, y: 740, zoom: 1.05 },
  /** Encoder 架构流程 + 正交避障特写 */
  arch: { x: 1440, y: 720, zoom: 1.04 },
  /** 思维导图特写：留出完整视野容纳左右分支、上方联系线拱弧与右侧概要 */
  mind: { x: 1615, y: 196, zoom: 0.88 },
  /** ⌘F 定位 Warmup */
  findHit: { x: 1730, y: 340, zoom: 1.04 },
  /** AI 停靠时右半白板总览 */
  ai: { x: 1790, y: 455, zoom: 0.68 },
  /** 贴纸放置与手绘大景 */
  wide: { x: 1200, y: 465, zoom: 0.62 },
  /** Z 全览整块白板 */
  overview: { x: BOARD_BOUNDS.x + BOARD_BOUNDS.width / 2, y: BOARD_BOUNDS.y + BOARD_BOUNDS.height / 2, zoom: 0.57 },
  /** 多页白板第 2 页「架构推导」视口 */
  archPage: { x: 640, y: 390, zoom: 0.94 },
} satisfies Record<string, BoardView>;

const mixView = (a: BoardView, b: BoardView, t: number): BoardView => ({
  x: mix(a.x, b.x, t),
  y: mix(a.y, b.y, t),
  zoom: Math.exp(mix(Math.log(a.zoom), Math.log(b.zoom), t)),
});

function viewAt(frame: number, start: BoardView, moves: [number, number, BoardView][]) {
  let view = start;
  for (const [from, length, next] of moves) {
    if (frame < from) break;
    view = mixView(view, next, progress(frame, from, length, ease.inOut));
    if (frame < from + length) break;
    view = next;
  }
  return view;
}

const spotAt = (x: number, y: number, w = 24, h = 24): BoardRect => ({ x: x - w / 2, y: y - h / 2, width: w, height: h });
const window01 = (frame: number, on: number, off: number, fadeIn = 12, fadeOut = 12) => (on >= NEVER ? 0 : ramp(frame, on, on + fadeIn) * (1 - ramp(frame, off, off + fadeOut)));
const dragOf = (replay: Replay, hit: string) => replay.drags.find(d => d.hit === hit) ?? { hit, from: NEVER, to: NEVER };
const dragT = (frame: number, drag: { from: number; to: number }) => dragEase(ramp(frame, drag.from, drag.to));

/** 轻亮版悬浮手绘花字封装（固定 variant="airy"） */
function AiryCallout({
  frame,
  from,
  to,
  x,
  y,
  align = "left",
  text,
  tone = "blue",
  arrow = "none",
}: {
  frame: number;
  from: number;
  to: number;
  x: number;
  y: number;
  align?: "left" | "center" | "right";
  text: string;
  tone?: CalloutTone;
  arrow?: ArrowDir;
}) {
  return <CalloutTag frame={frame} from={from} to={to} x={x} y={y} align={align} text={text} tone={tone} arrow={arrow} variant="airy" />;
}

/** 构造残差正交避障路径（卡片越过走廊时自动下绕避障，支持手动拖拐点下移） */
function buildSkipOrthoPoints(obsX: number, obsY: number, avoided: boolean, bendOffset: number): Vec[] {
  const startX = ENCODER_NODES[0].x + ENCODER_NODES[0].width / 2;
  const endX = ENCODER_NODES[2].x + ENCODER_NODES[2].width / 2;
  const bottomY = ENCODER_NODES[0].y + ENCODER_NODES[0].height;
  const baseY = 768;
  if (!avoided) {
    return [
      [startX, bottomY],
      [startX, baseY],
      [endX, baseY],
      [endX, bottomY],
    ];
  }
  const left = obsX - 18;
  const right = obsX + OBSTACLE_CARD.width + 18;
  const detourY = obsY + OBSTACLE_CARD.height + 18 + bendOffset;
  return [
    [startX, bottomY],
    [startX, baseY],
    [left, baseY],
    [left, detourY],
    [right, detourY],
    [right, baseY],
    [endX, baseY],
    [endX, bottomY],
  ];
}

/** 多页白板第 2 页「架构推导」的独立画布内容 */
function archPageContent(): BoardContent {
  const nodes = ARCH_PAGE.nodes;
  const orthoArrows: OrthoArrowItem[] = nodes.slice(0, -1).map((n, i) => ({
    id: `ap-arr-${i}`,
    points: [
      [n.x + n.width, n.y + n.height / 2],
      [nodes[i + 1].x, n.y + n.height / 2],
    ],
    t: 1,
    color: i === nodes.length - 2 ? "var(--tau-tag-1)" : "var(--tau-accent)",
    flowing: true,
  }));
  const links: LinkItem[] = [
    {
      id: "ap-link-opt",
      from: [nodes[2].x + nodes[2].width / 2, nodes[2].y + nodes[2].height],
      to: [ARCH_PAGE.docs[0].x + ARCH_PAGE.docs[0].width / 2, ARCH_PAGE.docs[0].y],
      fromDir: [0, 1],
      toDir: [0, 1],
      t: 1,
    },
    {
      id: "ap-link-head",
      from: [nodes[1].x + nodes[1].width / 2, nodes[1].y + nodes[1].height],
      to: [ARCH_PAGE.docs[1].x + ARCH_PAGE.docs[1].width / 2, ARCH_PAGE.docs[1].y],
      fromDir: [0, 1],
      toDir: [0, 1],
      t: 1,
    },
    {
      id: "ap-link-cost",
      from: [nodes[4].x + nodes[4].width / 2, nodes[4].y + nodes[4].height],
      to: [ARCH_PAGE.docs[2].x + ARCH_PAGE.docs[2].width / 2, ARCH_PAGE.docs[2].y],
      fromDir: [0, 1],
      toDir: [0, 1],
      t: 1,
    },
  ];
  return {
    frames: [{ id: ARCH_PAGE.frame.id, rect: ARCH_PAGE.frame, name: ARCH_PAGE.frame.name, t: 1 }],
    docs: ARCH_PAGE.docs.map(doc => ({ doc, appear: 1 })),
    links,
    archNodes: nodes.map(n => ({ ...n, appear: 1 })),
    orthoArrows,
    tags: ARCH_PAGE.tags.map(t => ({ ...t, appear: 1 })),
    stick: { ...ARCH_PAGE.stick, appear: 1 },
  };
}

/** 成品白板状态（用于 0 秒片头成品开场与 B 站封面双窗） */
export function finishedBoardContent(): BoardContent {
  const allReveal: Record<string, number> = {};
  for (const n of MIND_LAYOUTS.mindmap) allReveal[n.id] = 1;
  const posNode = mindNode(MIND_RELATION.fromId);
  const maskNode = mindNode(MIND_RELATION.toId);
  const skipPts = buildSkipOrthoPoints(OBSTACLE_CARD.to.x, OBSTACLE_CARD.to.y, true, 24);
  const encNodes: ArchNodeItem[] = ENCODER_NODES.map(n => ({ ...n, tag: 2, appear: 1 }));
  const decNodes: ArchNodeItem[] = DECODER_NODES.map(n => ({ ...n, appear: 1 }));
  const obsNode: ArchNodeItem = {
    id: OBSTACLE_CARD.id,
    label: OBSTACLE_CARD.label,
    tag: OBSTACLE_CARD.tag,
    x: OBSTACLE_CARD.to.x,
    y: OBSTACLE_CARD.to.y,
    width: OBSTACLE_CARD.width,
    height: OBSTACLE_CARD.height,
    appear: 1,
    dashed: true,
  };
  const orthoArrows: OrthoArrowItem[] = [
    ...ENCODER_NODES.slice(0, -1).map((n, i) => ({
      id: `enc-arr-${i}`,
      points: [
        [n.x + n.width, n.y + n.height / 2],
        [ENCODER_NODES[i + 1].x, n.y + n.height / 2],
      ] as Vec[],
      t: 1,
      flowing: true,
    })),
    { id: "ortho-skip", points: skipPts, t: 1, color: "var(--tau-accent)", flowing: true },
    {
      id: "enc-to-dec",
      points: [
        [ENCODER_NODES[3].x + ENCODER_NODES[3].width, ENCODER_NODES[3].y + ENCODER_NODES[3].height / 2],
        [DECODER_NODES[0].x, DECODER_NODES[0].y + DECODER_NODES[0].height / 2],
      ],
      t: 1,
      color: "var(--tau-tag-3)",
      flowing: true,
    },
    ...DECODER_NODES.slice(0, -1).map((n, i) => ({
      id: `dec-arr-${i}`,
      points: [
        [n.x + n.width, n.y + n.height / 2],
        [DECODER_NODES[i + 1].x, n.y + n.height / 2],
      ] as Vec[],
      t: 1,
      color: "var(--tau-tag-3)",
      flowing: true,
    })),
  ];

  return {
    frames: [
      { id: FRAMES.research.id, rect: FRAMES.research, name: FRAMES.research.name, t: 1 },
      { id: FRAMES.arch.id, rect: FRAMES.arch, name: FRAMES.arch.name, t: 1 },
    ],
    excerpt: {
      x: EXCERPT.x,
      y: EXCERPT.y,
      width: EXCERPT.width,
      height: EXCERPT.height,
      quote: EXCERPT.quote,
      source: EXCERPT.source,
      imageKind: "attention-diagram",
      barClass: "bg-tag-2",
      appear: 1,
    },
    extraExcerpts: [
      {
        x: EXCERPT_QUOTE.x,
        y: EXCERPT_QUOTE.y,
        width: EXCERPT_QUOTE.width,
        height: EXCERPT_QUOTE.height,
        quote: EXCERPT_QUOTE.quote,
        source: EXCERPT_QUOTE.source,
        barClass: "bg-tag-4",
        appear: 1,
      },
    ],
    video: {
      x: VIDEO_CARD.x,
      y: VIDEO_CARD.y,
      width: VIDEO_CARD.width,
      height: VIDEO_CARD.height,
      title: VIDEO_CARD.title,
      time: VIDEO_CARD.time,
      duration: VIDEO_CARD.duration,
      progress: VIDEO_CARD.progress,
      appear: 1,
      playing: true,
    },
    docs: [
      { doc: DOCS.scale, appear: 1 },
      { doc: DOCS.softmax, appear: 1 },
      { doc: DOCS.rnn, appear: 1 },
    ],
    contentBox: {
      id: CONTENT_BOX.id,
      x: CONTENT_BOX.x,
      y: CONTENT_BOX.y,
      width: CONTENT_BOX.width,
      height: CONTENT_BOX.height,
      appear: 1,
      variant: "band",
      tone: 2,
      fontScale: 1,
      headingText: CONTENT_BOX.heading,
      formulaT: 1,
      tableT: 1,
    },
    links: [
      {
        id: "rel-softmax",
        from: [DOCS.scale.x, DOCS.scale.y + DOCS.scale.height / 2],
        to: [DOCS.softmax.x + DOCS.softmax.width, DOCS.softmax.y + DOCS.softmax.height / 2],
        fromDir: [-1, 0],
        toDir: [-1, 0],
        t: 1,
      },
      {
        id: "rel-rnn",
        from: [DOCS.scale.x + DOCS.scale.width, DOCS.scale.y + DOCS.scale.height / 2],
        to: [DOCS.rnn.x, DOCS.rnn.y + DOCS.scale.height / 2],
        fromDir: [1, 0],
        toDir: [1, 0],
        t: 1,
      },
    ],
    archNodes: [...encNodes, obsNode, ...decNodes],
    orthoArrows,
    mind: {
      nodes: MIND_LAYOUTS.mindmap,
      layout: "mindmap",
      reveal: allReveal,
      text: {},
      selected: [],
      summary: { brace: SUMMARY.brace, node: SUMMARY.node, text: SUMMARY.text, t: 1 },
      boundary: { rect: BOUNDARY, title: BOUNDARY.title, t: 1 },
      relation: {
        from: [posNode.x + posNode.width / 2, posNode.y - 4],
        to: [maskNode.x + maskNode.width / 2, maskNode.y - 4],
        label: MIND_RELATION.label,
        t: 1,
      },
      palette: PALETTE,
    },
    tags: TAG_STICKERS.map(s => ({ ...s, appear: 1 })),
    stick: { x: STICK.x, y: STICK.y, pose: STICK.pose, appear: 1 },
  };
}

/** 演示放映时适配某一帧 */
function fitSlide(rect: BoardRect): BoardView {
  const zoom = Math.min((FEATURE_WINDOW.width - 120) / rect.width, (FEATURE_WINDOW.height - 130) / rect.height);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, zoom };
}

/** 激光笔轨迹：在 Slide 2 上绕着「多头自注意力」画圈并顺着架构流划过 */
function laserPoints(t: number): Vec[] {
  const n = ENCODER_NODES[1];
  const cx = n.x + n.width / 2;
  const cy = n.y + n.height / 2;
  const rx = n.width * 0.62;
  const ry = n.height * 0.85;
  const sample = (u: number): Vec => {
    if (u < 0.65) {
      const a = -0.3 + (u / 0.65) * Math.PI * 2.1;
      return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry];
    }
    const v = (u - 0.65) / 0.35;
    return [mix(cx + rx, DECODER_NODES[1].x + 70, v), cy + Math.sin(v * Math.PI) * -28];
  };
  const head = Math.min(1, t);
  const tail = Math.max(0, head - 0.24);
  if (head <= 0.01) return [];
  const steps = 26;
  return Array.from({ length: steps + 1 }, (_, i) => sample(tail + ((head - tail) * i) / steps));
}

/** 按时间轴生成 7 章（0 成品开场 + 1–6 正片） */
export function createScenes(timeline: Timeline): Record<string, Scene> {
  const replayOf = (id: string) => timeline.chapters.find(c => c.chapter.id === id)?.replay ?? EMPTY_REPLAY;
  const rSources = replayOf("sources");
  const rContent = replayOf("contentBox");
  const rCraft = replayOf("craft");
  const rAi = replayOf("ai");
  const rPresent = replayOf("present");
  const rOutro = replayOf("outro");
  const at = (r: Replay, name: string) => mark(r, name);

  // 关键全片时刻
  const dPdfHl = dragOf(rSources, "pdf-hl");
  const dPdfArea = dragOf(rSources, "pdf-area");
  const tHlDrop = dPdfHl.to;
  const tAreaDrop = dPdfArea.to;
  const tJumpPdf = at(rSources, "jump:pdf");
  const tDockOpen = at(rSources, "dock:open");
  const tVmenu = at(rSources, "vmenu:open");
  const tVdrawer = at(rSources, "vdrawer:open");
  const tVclose = at(rSources, "vdrawer:close");
  const tSlash = at(rSources, "slash");
  const tInsert = at(rSources, "insert");
  const tSelScale = at(rSources, "sel:scale");
  const tRelated = at(rSources, "related");
  const tPickSoftmax = at(rSources, "pick:softmax");
  const tPickRnn = at(rSources, "pick:rnn");

  const tBoxCreate = at(rContent, "box:create");
  const tCslash1 = at(rContent, "cslash:open");
  const tFormula = at(rContent, "cbox:formula");
  const tCslash2 = at(rContent, "cslash:open2");
  const tTable = at(rContent, "cbox:table");
  const tCstyleOpen = at(rContent, "cstyle:open");
  const tStyleBand = at(rContent, "style:band");
  const tStyleTinted = at(rContent, "style:tinted");
  const tStyleNone = at(rContent, "style:none");
  const tStyleBand2 = at(rContent, "style:band2");
  const tCfontOpen = at(rContent, "cfont:open");
  const tFont135 = at(rContent, "font:135");
  const tFont100 = at(rContent, "font:100");
  const tCctx = at(rContent, "cctx:open");
  const tCctxSub = at(rContent, "cctx:sub");
  const tAsCard = at(rContent, "as:card");

  const tDup2 = at(rCraft, "dup:2");
  const tDup3 = at(rCraft, "dup:3");
  const tSelEnc3 = at(rCraft, "sel:enc3");
  const tStylePaste = at(rCraft, "style:paste");
  const tOrthoShow = at(rCraft, "ortho:show");
  const dObs = dragOf(rCraft, "obstacle");
  const tOrthoSel = at(rCraft, "ortho:sel");
  const dBend = dragOf(rCraft, "bend");
  const tFlow = at(rCraft, "ortho:flow");
  const tPanMind = at(rCraft, "pan:mind");
  const tGrow1 = at(rCraft, "mind:grow1");
  const tGrow2 = at(rCraft, "mind:grow2");
  const tSummary = at(rCraft, "mind:summary");
  const tRel = at(rCraft, "mind:rel");
  const tLayoutOpen = at(rCraft, "layout:open");
  const tLayoutPrev = at(rCraft, "layout:preview");
  const tLayoutKeep = at(rCraft, "layout:keep");
  const tCollapse = at(rCraft, "mind:collapse");
  const tFindOpen = at(rCraft, "find:open");
  const tFindHit = at(rCraft, "find:hit");

  const tAiOpen = at(rAi, "ai:open");
  const tAiSend = at(rAi, "ai:send");
  const tAiBound = at(rAi, "ai:boundary");
  const tAiDec = at(rAi, "ai:decoder");
  const tAiClose = at(rAi, "ai:close");

  const tExtOpen = at(rPresent, "ext:open");
  const tTagPick = at(rPresent, "tag:pick");
  const tTag1 = at(rPresent, "tag:1");
  const tTag2 = at(rPresent, "tag:2");
  const tStickDrop = at(rPresent, "stick:drop");
  const tSketchMenu = at(rPresent, "sketch:menu");
  const tSketchOn = at(rPresent, "sketch:on");
  const tSheetSwitch = at(rPresent, "sheet:switch");
  const tSheetBack = at(rPresent, "sheet:back");
  const tPresMenu = at(rPresent, "present:menu");
  const tPresPlay = at(rPresent, "present:play");
  const tSlide2 = at(rPresent, "slide:2");
  const tLaser = at(rPresent, "laser:on");
  const tSlide3 = at(rPresent, "slide:3");

  const tExit = at(rOutro, "exit");
  const tOverview = at(rOutro, "overview");

  /** 计算任意帧上全屏白板的内容快照 */
  function boardStateAt(frame: number): { content: BoardContent; obsPos: { x: number; y: number }; detourY: number; boxVariant: ContentBoxVariant; boxScale: number; mindLayout: "mindmap" | "org" } {
    // 1. 摘录 & 视频 & 资料卡
    const excerptAppear = ramp(frame, tAreaDrop, tAreaDrop + 16);
    const excerptGlow = ramp(frame, tAreaDrop + 6, tAreaDrop + 18) * (1 - ramp(frame, tAreaDrop + 40, tAreaDrop + 58));
    const quoteExcerptAppear = ramp(frame, tHlDrop, tHlDrop + 16);
    const scaleAppear = ramp(frame, tInsert, tInsert + 18);
    const softmaxFly = progress(frame, tPickSoftmax, 26, ease.inOut);
    const rnnFly = progress(frame, tPickRnn, 24, ease.inOut);
    const softmaxAppear = ramp(frame, tPickSoftmax, tPickSoftmax + 14);
    const rnnAppear = ramp(frame, tPickRnn, tPickRnn + 14);

    // 三张建议卡排在 DOCS.scale 右侧空处（y: 336..596，完全避开上方视频卡 y: 20..308）；选完第 2 张即平滑收起
    const ghostRects: BoardRect[] = RELATED.map((_, i) => ({
      x: DOCS.scale.x + DOCS.scale.width + 56,
      y: 336 + i * 90,
      width: 240,
      height: 80,
    }));
    const ghostFadeOut = 1 - ramp(frame, tPickRnn + 4, tPickRnn + 16);
    const ghostOpen = frame >= tRelated && frame < tPickRnn + 18 && ghostFadeOut > 0.01;
    const ghostItems: GhostItem[] = RELATED.map((item, i) => {
      const picked = (i === 0 && frame >= tPickSoftmax) || (i === 1 && frame >= tPickRnn);
      const appear = picked ? 0 : ramp(frame, tRelated + i * 7, tRelated + i * 7 + 14) * ghostFadeOut;
      return {
        ...ghostRects[i],
        kind: item.doc.kind === "article" ? "文章" : "卡片",
        reason: item.reason,
        title: item.doc.heading ?? item.doc.title ?? "",
        summary: item.doc.body[0],
        appear,
      };
    });

    // 点中建议后卡片从对应虚框平滑飞向落点（softmax 飞去左侧空位不挡其余建议，rnn 原地展开在右侧）
    const softmaxDoc =
      frame >= tPickSoftmax && softmaxFly < 1 ? { ...DOCS.softmax, x: mix(ghostRects[0].x, DOCS.softmax.x, softmaxFly), y: mix(ghostRects[0].y, DOCS.softmax.y, softmaxFly) } : DOCS.softmax;
    const rnnDoc = frame >= tPickRnn && rnnFly < 1 ? { ...DOCS.rnn, x: mix(ghostRects[1].x, DOCS.rnn.x, rnnFly), y: mix(ghostRects[1].y, DOCS.rnn.y, rnnFly) } : DOCS.rnn;

    const links: LinkItem[] = [];
    if (frame >= tPickSoftmax + 10) {
      links.push({
        id: "rel-softmax",
        from: [DOCS.scale.x, DOCS.scale.y + DOCS.scale.height / 2],
        to: [DOCS.softmax.x + DOCS.softmax.width, DOCS.softmax.y + DOCS.softmax.height / 2],
        fromDir: [-1, 0],
        toDir: [-1, 0],
        t: ramp(frame, tPickSoftmax + 10, tPickSoftmax + 26),
      });
    }
    if (frame >= tPickRnn + 8) {
      links.push({
        id: "rel-rnn",
        from: [DOCS.scale.x + DOCS.scale.width, DOCS.scale.y + DOCS.scale.height / 2],
        to: [DOCS.rnn.x, DOCS.rnn.y + DOCS.scale.height / 2],
        fromDir: [1, 0],
        toDir: [1, 0],
        t: ramp(frame, tPickRnn + 8, tPickRnn + 24),
      });
    }

    // 2. 富文本内容框
    let boxVariant: ContentBoxVariant = "plain";
    if (frame >= tStyleBand2) boxVariant = "band";
    else if (frame >= tStyleNone) boxVariant = "none";
    else if (frame >= tStyleTinted) boxVariant = "tinted";
    else if (frame >= tStyleBand) boxVariant = "band";

    const fontUp = progress(frame, tFont135, 12, ease.out);
    const fontDown = progress(frame, tFont100, 12, ease.out);
    const boxScale = 1 + 0.35 * fontUp * (1 - fontDown);
    const boxHeight = Math.round(CONTENT_BOX.height + (boxScale - 1) * 190);
    const titleTyped = frame < tBoxCreate ? "" : frame >= rCraft.start ? CONTENT_BOX.heading : typedText(rContent, "cbox-title", frame);
    const contentBox: ContentBoxItem | undefined =
      frame >= tBoxCreate
        ? {
            id: CONTENT_BOX.id,
            x: CONTENT_BOX.x,
            y: CONTENT_BOX.y,
            width: CONTENT_BOX.width,
            height: boxHeight,
            appear: ramp(frame, tBoxCreate, tBoxCreate + 16),
            variant: boxVariant,
            tone: 2,
            fontScale: boxScale,
            selected: frame >= tTable + 24 && frame < tAsCard + 10,
            empty: titleTyped.length === 0 && frame < tFormula,
            headingText: titleTyped,
            caret: frame >= tBoxCreate && frame < tCslash1,
            formulaT: ramp(frame, tFormula, tFormula + 22),
            tableT: ramp(frame, tTable, tTable + 24),
          }
        : undefined;

    // 3. 架构节点 + 障碍卡 + 正交避障 + 流动动画
    const obsT = dragT(frame, dObs);
    const obsX = mix(OBSTACLE_CARD.from.x, OBSTACLE_CARD.to.x, obsT);
    const obsY = mix(OBSTACLE_CARD.from.y, OBSTACLE_CARD.to.y, obsT);
    const avoided = obsT >= 0.48;
    const bendT = dragT(frame, dBend);
    const bendOffset = mix(0, 26, bendT);
    const detourY = obsY + OBSTACLE_CARD.height + 18 + bendOffset;
    const skipPts = buildSkipOrthoPoints(obsX, obsY, avoided, bendOffset);

    const encNodes: ArchNodeItem[] = [];
    if (frame >= rCraft.start - 40) {
      encNodes.push({ ...ENCODER_NODES[0], appear: 1 });
      encNodes.push({ ...ENCODER_NODES[1], appear: 1 });
      if (frame >= tDup2) encNodes.push({ ...ENCODER_NODES[2], appear: ramp(frame, tDup2, tDup2 + 16) });
      if (frame >= tDup3) {
        encNodes.push({
          ...ENCODER_NODES[3],
          tag: frame >= tStylePaste ? 2 : 3,
          appear: ramp(frame, tDup3, tDup3 + 16),
          selected: frame >= tSelEnc3 && frame < tOrthoShow,
          styleFlash: ramp(frame, tStylePaste, tStylePaste + 10) * (1 - ramp(frame, tStylePaste + 14, tStylePaste + 36)),
        });
      }
      if (frame >= tOrthoShow) {
        encNodes.push({
          id: OBSTACLE_CARD.id,
          label: OBSTACLE_CARD.label,
          tag: OBSTACLE_CARD.tag,
          x: obsX,
          y: obsY,
          width: OBSTACLE_CARD.width,
          height: OBSTACLE_CARD.height,
          appear: ramp(frame, tOrthoShow, tOrthoShow + 16),
          dashed: true,
          selected: obsT > 0.01 && obsT < 0.99,
        });
      }
    }
    if (frame >= tAiDec) {
      DECODER_NODES.forEach((n, i) => {
        const a = ramp(frame, tAiDec + i * 14, tAiDec + i * 14 + 18);
        if (a > 0) encNodes.push({ ...n, appear: a });
      });
    }

    const flowing = frame >= tFlow;
    const orthoArrows: OrthoArrowItem[] = [];
    if (frame >= tOrthoShow) {
      const aT = ramp(frame, tOrthoShow, tOrthoShow + 22);
      ENCODER_NODES.slice(0, -1).forEach((n, i) => {
        orthoArrows.push({
          id: `enc-arr-${i}`,
          points: [
            [n.x + n.width, n.y + n.height / 2],
            [ENCODER_NODES[i + 1].x, n.y + n.height / 2],
          ],
          t: aT,
          flowing,
        });
      });
      orthoArrows.push({
        id: "ortho-skip",
        points: skipPts,
        t: aT,
        color: "var(--tau-accent)",
        selected: frame >= tOrthoSel && frame < tPanMind,
        activeHandle: bendT > 0.01 && bendT < 0.99 ? 3 : undefined,
        flowing,
      });
    }
    if (frame >= tAiDec) {
      const dT = ramp(frame, tAiDec + 12, tAiDec + 34);
      orthoArrows.push({
        id: "enc-to-dec",
        points: [
          [ENCODER_NODES[3].x + ENCODER_NODES[3].width, ENCODER_NODES[3].y + ENCODER_NODES[3].height / 2],
          [DECODER_NODES[0].x, DECODER_NODES[0].y + DECODER_NODES[0].height / 2],
        ],
        t: dT,
        color: "var(--tau-tag-3)",
        flowing: true,
      });
      DECODER_NODES.slice(0, -1).forEach((n, i) => {
        orthoArrows.push({
          id: `dec-arr-${i}`,
          points: [
            [n.x + n.width, n.y + n.height / 2],
            [DECODER_NODES[i + 1].x, n.y + n.height / 2],
          ],
          t: ramp(frame, tAiDec + 20 + i * 14, tAiDec + 38 + i * 14),
          color: "var(--tau-tag-3)",
          flowing: true,
        });
      });
    }

    // 等距测距参考线（⌘D 复制出第 3/4 个节点时闪现）
    const gapT = window01(frame, tDup2, tSelEnc3 - 10, 10, 14);
    const gapGuides =
      gapT > 0
        ? [
            {
              axis: "x" as const,
              y: ENCODER_NODES[0].y - 18,
              spans: [
                { x1: ENCODER_NODES[0].x + ENCODER_NODES[0].width, x2: ENCODER_NODES[1].x, dist: 48 },
                { x1: ENCODER_NODES[1].x + ENCODER_NODES[1].width, x2: ENCODER_NODES[2].x, dist: 48 },
                ...(frame >= tDup3 ? [{ x1: ENCODER_NODES[2].x + ENCODER_NODES[2].width, x2: ENCODER_NODES[3].x, dist: 48 }] : []),
              ],
              t: gapT,
            },
          ]
        : [];

    // 4. 思维导图
    const mindLayout: "mindmap" | "org" = frame >= tLayoutPrev && frame < tLayoutKeep ? "org" : "mindmap";
    const mindNodes = MIND_LAYOUTS[mindLayout];
    const mindReveal: Record<string, number> = {};
    if (frame >= tPanMind - 10) {
      mindReveal.root = ramp(frame, tPanMind, tPanMind + 16);
      ["b0", "b1", "b2"].forEach((id, i) => {
        mindReveal[id] = ramp(frame, tGrow1 + i * 5, tGrow1 + i * 5 + 16);
      });
      ["b0-0", "b0-1", "b1-0", "b1-1", "b1-2", "b2-0", "b2-1", "b2-2"].forEach((id, i) => {
        mindReveal[id] = ramp(frame, tGrow2 + i * 3, tGrow2 + i * 3 + 16);
      });
    }
    const isCollapsed = frame >= tCollapse && frame < tFindHit;
    const posNode = mindNode(MIND_RELATION.fromId);
    const maskNode = mindNode(MIND_RELATION.toId);
    const mind =
      frame >= tPanMind - 10
        ? {
            nodes: mindNodes,
            layout: mindLayout,
            reveal: mindReveal,
            text: {},
            selected: frame >= tRel + 10 && frame < tCollapse ? ["root"] : [],
            collapsed: isCollapsed ? ["b2"] : [],
            summary: mindLayout === "mindmap" && frame >= tSummary ? { brace: SUMMARY.brace, node: SUMMARY.node, text: SUMMARY.text, t: ramp(frame, tSummary, tSummary + 22) } : undefined,
            boundary: mindLayout === "mindmap" && frame >= tAiBound ? { rect: BOUNDARY, title: BOUNDARY.title, t: ramp(frame, tAiBound, tAiBound + 22) } : undefined,
            relation:
              mindLayout === "mindmap" && frame >= tRel
                ? {
                    from: [posNode.x + posNode.width / 2, posNode.y - 4] as Vec,
                    to: [maskNode.x + maskNode.width / 2, maskNode.y - 4] as Vec,
                    label: MIND_RELATION.label,
                    t: ramp(frame, tRel, tRel + 22),
                  }
                : undefined,
            findMatch: frame >= tFindHit && frame < rAi.start ? { nodeId: FIND_TARGET_NODE, query: FIND_QUERY, t: ramp(frame, tFindHit, tFindHit + 16) } : undefined,
            palette: PALETTE,
          }
        : undefined;

    // 5. AI 助手绿色协作标记
    const agentBoundT = window01(frame, tAiSend + 20, tAiDec - 6, 12, 10);
    const agentDecT = window01(frame, tAiDec - 6, tAiClose - 8, 12, 12);
    const decoderBox: BoardRect = {
      x: DECODER_NODES[0].x - 14,
      y: DECODER_NODES[0].y - 16,
      width: DECODER_NODES[2].x + DECODER_NODES[2].width - DECODER_NODES[0].x + 28,
      height: DECODER_NODES[0].height + 32,
    };
    const agent = agentDecT > 0 ? { rect: decoderBox, t: agentDecT } : agentBoundT > 0 ? { rect: BOUNDARY, t: agentBoundT } : undefined;

    // 6. 标签贴纸 + 火柴人
    const tags: TagItem[] = [];
    if (frame >= tTag1) tags.push({ ...TAG_STICKERS[0], appear: ramp(frame, tTag1, tTag1 + 16) });
    if (frame >= tTag2) tags.push({ ...TAG_STICKERS[1], appear: ramp(frame, tTag2, tTag2 + 16) });
    const stick = frame >= tStickDrop ? { x: STICK.x, y: STICK.y, pose: STICK.pose, appear: ramp(frame, tStickDrop, tStickDrop + 18) } : undefined;

    // 7. 两大画框（进展示/成品阶段常驻，结构一目了然）
    const frames = [
      ...(frame >= rContent.start ? [{ id: FRAMES.research.id, rect: FRAMES.research, name: FRAMES.research.name, t: ramp(frame, rContent.start, rContent.start + 24) }] : []),
      ...(frame >= rCraft.start ? [{ id: FRAMES.arch.id, rect: FRAMES.arch, name: FRAMES.arch.name, t: ramp(frame, rCraft.start, rCraft.start + 24) }] : []),
    ];

    const content: BoardContent = {
      frames,
      excerpt:
        excerptAppear > 0
          ? {
              x: EXCERPT.x,
              y: EXCERPT.y,
              width: EXCERPT.width,
              height: EXCERPT.height,
              quote: EXCERPT.quote,
              source: EXCERPT.source,
              imageKind: "attention-diagram",
              barClass: "bg-tag-2",
              appear: excerptAppear,
              glow: excerptGlow,
            }
          : undefined,
      extraExcerpts:
        quoteExcerptAppear > 0
          ? [
              {
                x: EXCERPT_QUOTE.x,
                y: EXCERPT_QUOTE.y,
                width: EXCERPT_QUOTE.width,
                height: EXCERPT_QUOTE.height,
                quote: EXCERPT_QUOTE.quote,
                source: EXCERPT_QUOTE.source,
                barClass: "bg-tag-4",
                appear: quoteExcerptAppear,
              },
            ]
          : undefined,
      video:
        frame >= tDockOpen
          ? {
              x: VIDEO_CARD.x,
              y: VIDEO_CARD.y,
              width: VIDEO_CARD.width,
              height: VIDEO_CARD.height,
              title: VIDEO_CARD.title,
              time: VIDEO_CARD.time,
              duration: VIDEO_CARD.duration,
              progress: VIDEO_CARD.progress,
              appear: 1,
              playing: true,
              noteBtnHover: frame >= tVmenu - 24 && frame < tVdrawer,
            }
          : undefined,
      docs: [
        ...(scaleAppear > 0 ? [{ doc: DOCS.scale, appear: scaleAppear, selected: frame >= tSelScale && frame < tPickRnn + 18, anchors: frame >= tSelScale && frame < tRelated }] : []),
        ...(softmaxAppear > 0 ? [{ doc: softmaxDoc, appear: softmaxAppear }] : []),
        ...(rnnAppear > 0 ? [{ doc: rnnDoc, appear: rnnAppear }] : []),
      ],
      contentBox,
      links,
      archNodes: encNodes,
      orthoArrows,
      gapGuides,
      ghosts: ghostOpen ? { from: [DOCS.scale.x + DOCS.scale.width, DOCS.scale.y + DOCS.scale.height / 2], items: ghostItems } : undefined,
      mind,
      tags,
      stick,
      agent,
    };
    return { content, obsPos: { x: obsX, y: obsY }, detourY, boxVariant, boxScale, mindLayout };
  }

  /** 通用全屏白板场景渲染器（各正片章共用） */
  const renderFullBoard = (
    frame: number,
    tools: Parameters<Scene>[0],
    opts: {
      view: BoardView;
      tool?: BoardTool;
      hits?: BoardHit[];
      overlay?: ReactNode;
      callouts?: ReactNode;
      toast?: { msg: string; appear: number };
      aiOpen?: boolean;
      sketch?: boolean;
      activePageId?: string;
    }
  ) => {
    const sketch = opts.sketch ?? frame >= tSketchOn;
    const aiOpen = opts.aiOpen ?? false;
    const boardW = aiOpen ? CANVAS.width - DOCK_W : CANVAS.width;
    const { content } = boardStateAt(frame);
    const activePage = opts.activePageId ?? (frame >= tSheetSwitch && frame < tSheetBack ? "arch" : "study");
    const pages: BoardSheetTab[] = WB.pages.map(p => ({ id: p.id, name: p.name, active: p.id === activePage }));
    const boardContent = activePage === "arch" ? archPageContent() : content;
    const boardView = activePage === "arch" ? VIEWS.archPage : opts.view;

    // 演示放映全屏
    const presenting = frame >= tPresPlay && frame < tExit;
    const s1 = fitSlide(SLIDES[0]);
    const s2 = fitSlide(SLIDES[1]);
    const s3 = fitSlide(SLIDES[2]);
    let presentView = s1;
    let slideIndex = 1;
    if (frame >= tSlide3) {
      presentView = mixView(s2, s3, progress(frame, tSlide3, 30, ease.out));
      slideIndex = 3;
    } else if (frame >= tSlide2) {
      presentView = mixView(s1, s2, progress(frame, tSlide2, 30, ease.out));
      slideIndex = 2;
    } else if (frame >= tPresPlay) {
      presentView = mixView(opts.view, s1, progress(frame, tPresPlay, 28, ease.out));
    }
    const laserActive = frame >= tLaser && frame < tSlide3;
    const presentContent: BoardContent = laserActive ? { ...content, laser: { points: laserPoints(ramp(frame, tLaser + 6, tSlide3 - 14)) } } : content;

    const aiOpenT = aiOpen ? ramp(frame, tAiOpen, tAiOpen + 18) * (1 - ramp(frame, tAiClose - 4, tAiClose + 12)) : 0;
    const aiDraft = frame < tAiSend ? tools.text("ai") : undefined;
    const aiDock = aiOpen ? (
      <DockShell open={Math.max(0.01, aiOpenT)} title="白板助手" model="Claude Sonnet" draft={aiDraft}>
        {frame >= tAiSend && <UserBubble text={ASK_BOARD.prompt} t={ramp(frame, tAiSend, tAiSend + 14)} />}
        {frame >= tAiSend + 14 && (
          <div className="my-1.5 flex w-full flex-col gap-0.5">
            <ToolRow name={ASK_BOARD.tools[0].name} done={frame >= tAiBound - 8} note={ASK_BOARD.tools[0].note} style={appearStyle(ramp(frame, tAiSend + 14, tAiSend + 26))} />
            {frame >= tAiBound - 8 && <ToolRow name={ASK_BOARD.tools[1].name} done={frame >= tAiDec - 8} note={ASK_BOARD.tools[1].note} style={appearStyle(ramp(frame, tAiBound - 8, tAiBound + 6))} />}
            {frame >= tAiDec - 8 && <ToolRow name={ASK_BOARD.tools[2].name} done={frame >= tAiDec + 18} note={ASK_BOARD.tools[2].note} style={appearStyle(ramp(frame, tAiDec - 8, tAiDec + 6))} />}
          </div>
        )}
        {frame >= tAiDec + 20 && (
          <div className="text-ink-1 mt-2 space-y-1.5 text-[13.5px] leading-relaxed" style={appearStyle(ramp(frame, tAiDec + 20, tAiDec + 42))}>
            {ASK_BOARD.answer.map((line, i) => (
              <p key={i}>
                {line.split(/(\*\*[^*]+\*\*)/g).map((p, j) =>
                  p.startsWith("**") ? (
                    <strong key={j} className="font-semibold">
                      {p.slice(2, -2)}
                    </strong>
                  ) : (
                    p
                  )
                )}
              </p>
            ))}
          </div>
        )}
      </DockShell>
    ) : undefined;

    return (
      <div className="relative" style={FEATURE_WINDOW}>
        <AppWindow active="whiteboard" crumb={<BoardCrumb title={WB.title} shelfOpen={false} />} assist={aiDock} assistOpen={aiOpen} size={FEATURE_WINDOW}>
          <WhiteboardPage
            canvas={<PromoBoard view={boardView} width={boardW} height={CANVAS.height} sketch={sketch} content={boardContent} hits={opts.hits} frame={frame} />}
            tool={opts.tool ?? "select"}
            sketch={sketch}
            sketchPressed={tools.pressing("sketch-btn") ? 1 : 0}
            presentPressed={tools.pressing("present-btn") ? 1 : 0}
            zoomText={`${Math.round(boardView.zoom * 100)}%`}
            extensions
            v2Toolbar
            pages={pages}
            overlay={opts.overlay}
          />
        </AppWindow>
        {presenting && (
          <WindowLayer>
            <PresentationScreen
              canvas={<PromoBoard view={presentView} width={FEATURE_WINDOW.width} height={FEATURE_WINDOW.height} sketch={sketch} content={presentContent} frame={frame} />}
              index={slideIndex}
              total={SLIDES.length}
              hint={ramp(frame, tPresPlay, tPresPlay + 16) * (1 - ramp(frame, tPresPlay + 85, tPresPlay + 115))}
              laserActive={laserActive}
            />
          </WindowLayer>
        )}
        {opts.toast && <Toast message={opts.toast.msg} appear={opts.toast.appear} />}
        {opts.callouts}
      </div>
    );
  };

  return {
    /** 0. 成品王炸开场：直接展示已完成的手绘风 Transformer 活白板，镜头缓缓拉开 */
    teaser: ({ frame }) => {
      const zoom = mix(0.84, 0.58, progress(frame, 18, 220, ease.out));
      const view: BoardView = {
        x: mix(940, BOARD_BOUNDS.x + BOARD_BOUNDS.width / 2, progress(frame, 18, 220, ease.out)),
        y: mix(440, BOARD_BOUNDS.y + BOARD_BOUNDS.height / 2, progress(frame, 18, 220, ease.out)),
        zoom,
      };
      const pages: BoardSheetTab[] = WB.pages.map((p, i) => ({ id: p.id, name: p.name, active: i === 0 }));
      return (
        <div className="relative" style={FEATURE_WINDOW}>
          <AppWindow active="whiteboard" crumb={<BoardCrumb title={WB.title} shelfOpen={false} />} size={FEATURE_WINDOW}>
            <WhiteboardPage
              canvas={<PromoBoard view={view} width={CANVAS.width} height={CANVAS.height} sketch content={finishedBoardContent()} frame={frame} />}
              tool="select"
              sketch
              zoomText={`${Math.round(zoom * 100)}%`}
              extensions
              v2Toolbar
              pages={pages}
            />
          </AppWindow>
        </div>
      );
    },

    /** 1. 活资料互通：PDF 伴写按住高亮与图表框直接拖进右侧白板 + 原地回跳 → 展开全屏白板 → B 站视频笔记抽屉 → `/` + `R` 长出相关 */
    sources: tools => {
      const { frame } = tools;
      const inPdfSplit = frame < tDockOpen;
      if (inPdfSplit) {
        const hlDrag = dragT(frame, dPdfHl);
        const areaDrag = dragT(frame, dPdfArea);
        const draggingHl = frame >= dPdfHl.from && frame < dPdfHl.to;
        const draggingArea = frame >= dPdfArea.from && frame < dPdfArea.to;
        const grabTarget = draggingHl || tools.under() === "select-from:pdf-hl" ? "hl" : draggingArea || tools.under() === "select-from:pdf-area" ? "area" : undefined;
        const draggingTarget = draggingHl ? "hl" : draggingArea ? "area" : undefined;

        const hlAppear = ramp(frame, tHlDrop, tHlDrop + 14);
        const hlGlow = ramp(frame, tHlDrop + 2, tHlDrop + 14) * (1 - ramp(frame, tHlDrop + 30, tHlDrop + 46));
        const areaAppear = ramp(frame, tAreaDrop, tAreaDrop + 14);
        const areaGlow = ramp(frame, tAreaDrop + 2, tAreaDrop + 14) * (1 - ramp(frame, tAreaDrop + 34, tAreaDrop + 52));
        // 先向下滚到第 8 页（6 Results），点页码出处后再平滑滚回第 3 页并原地闪烁
        const scrollDown = progress(frame, tAreaDrop + 16, 30, ease.inOut);
        const scrollBack = progress(frame, tJumpPdf, 24, ease.out);
        const scrollAway = scrollDown * (1 - scrollBack);
        const jumpFlash = ramp(frame, tJumpPdf + 20, tJumpPdf + 32) * (1 - ramp(frame, tJumpPdf + 72, tJumpPdf + 104));

        const dockContent: BoardContent = {
          frames: [],
          docs: [],
          links: [],
          excerpt:
            areaAppear > 0
              ? {
                  x: 30,
                  y: 28,
                  width: EXCERPT.width,
                  height: EXCERPT.height,
                  quote: EXCERPT.quote,
                  source: EXCERPT.source,
                  imageKind: "attention-diagram",
                  barClass: "bg-tag-2",
                  appear: areaAppear,
                  glow: areaGlow,
                  sourceHover: tools.under() === "excerpt-source" || frame >= tJumpPdf,
                }
              : undefined,
          extraExcerpts:
            hlAppear > 0
              ? [
                  {
                    x: 30,
                    y: 296,
                    width: 320,
                    height: 136,
                    quote: EXCERPT_QUOTE.quote,
                    source: EXCERPT_QUOTE.source,
                    barClass: "bg-tag-4",
                    appear: hlAppear,
                    glow: hlGlow,
                  },
                ]
              : undefined,
        };
        const dockHits: BoardHit[] = [
          { name: "select-to:pdf-hl", rect: { x: 178, y: 352, width: 24, height: 24 } },
          { name: "select-to:pdf-area", rect: { x: 178, y: 136, width: 24, height: 24 } },
          ...(areaAppear >= 0.9 ? [{ name: "excerpt-source", rect: { x: 40, y: 28 + EXCERPT.height - 30, width: EXCERPT.width - 20, height: 24 } }] : []),
        ];

        const hlFrom = tools.hit("select-from:pdf-hl");
        const hlTo = tools.hit("select-to:pdf-hl");
        const areaFrom = tools.hit("select-from:pdf-area");
        const areaTo = tools.hit("select-to:pdf-area");

        return (
          <div className="relative" style={FEATURE_WINDOW}>
            <AppWindow
              active="pdfs"
              collapsed
              crumb={<span className="text-ink-1 font-medium">PDF / Attention Is All You Need</span>}
              size={FEATURE_WINDOW}
              assist={
                <WhiteboardDockShell width={PDF_DOCK_W} title={WB.title} pageName="论文精读" pressed={tools.pressing("dock-open-page") ? "dock-open-page" : undefined}>
                  <WhiteboardPage
                    canvas={<PromoBoard view={VIEWS.pdfDock} width={PDF_DOCK_CANVAS.width} height={PDF_DOCK_CANVAS.height} sketch={false} content={dockContent} hits={dockHits} frame={frame} />}
                    tool="select"
                    sketch={false}
                    zoomText="100%"
                    v2Toolbar
                    embedded
                  />
                </WhiteboardDockShell>
              }
            >
              <PdfSplitLeftPane grabTarget={grabTarget} draggingTarget={draggingTarget} scrollAway={scrollAway} jumpFlash={jumpFlash} />
            </AppWindow>
            {draggingHl && hlFrom && hlTo && (
              <ExcerptDragGhost x={mix(hlFrom.x, hlTo.x, hlDrag)} y={mix(hlFrom.y, hlTo.y, hlDrag)} quote={EXCERPT_QUOTE.quote} source={EXCERPT_QUOTE.source} barClass="bg-tag-4" />
            )}
            {draggingArea && areaFrom && areaTo && (
              <ExcerptDragGhost x={mix(areaFrom.x, areaTo.x, areaDrag)} y={mix(areaFrom.y, areaTo.y, areaDrag)} quote={EXCERPT.quote} source={EXCERPT.source} barClass="bg-tag-2" isArea />
            )}
            <AiryCallout frame={frame} from={dPdfHl.from + 4} to={tAreaDrop + 26} x={1345} y={248} align="center" text={WB_CALLOUT_COPY.pdfDrop} tone="blue" arrow="down" />
            <AiryCallout frame={frame} from={tJumpPdf + 8} to={tDockOpen - 12} x={992} y={500} align="center" text={WB_CALLOUT_COPY.pdfJump} tone="orange" arrow="left" />
          </div>
        );
      }

      // 全屏白板后半段：B 站视频笔记抽屉 → `/` 放旧卡片 → `R` 长出相关
      const view = viewAt(frame, VIEWS.sources, [
        [tVdrawer, 32, { x: 560, y: 310, zoom: 0.92 }],
        [tVclose, 30, { x: 450, y: 375, zoom: 0.96 }],
      ]);
      const vBtnCanvas = toCanvas(view, CANVAS.width, CANVAS.height, VIDEO_CARD.x + VIDEO_CARD.width - 28, VIDEO_CARD.y + 26);
      const scaleCanvas = toCanvas(view, CANVAS.width, CANVAS.height, DOCS.scale.x + 12, DOCS.scale.y + 12);
      const hits: BoardHit[] = [
        { name: "video-note-btn", rect: spotAt(VIDEO_CARD.x + VIDEO_CARD.width - 26, VIDEO_CARD.y + 26, 32, 32) },
        ...(frame >= tInsert ? [{ name: "doc:scale", rect: DOCS.scale }] : []),
        ...(frame >= tRelated && frame < tPickRnn + 10
          ? [
              { name: "ghost:softmax", rect: { x: DOCS.scale.x + DOCS.scale.width + 56, y: 336, width: 240, height: 80 } },
              { name: "ghost:rnn", rect: { x: DOCS.scale.x + DOCS.scale.width + 56, y: 426, width: 240, height: 80 } },
            ]
          : []),
      ];

      return renderFullBoard(frame, tools, {
        view,
        hits,
        overlay: (
          <>
            <VideoContextMenu
              x={vBtnCanvas.x - 140}
              y={vBtnCanvas.y + 18}
              t={window01(frame, tVmenu, tVdrawer, 10, 8)}
              pressed={tools.pressing("ctx:open-video-note") ? "ctx:open-video-note" : undefined}
            />
            <WhiteboardVideoNoteDrawer t={window01(frame, tVdrawer, tVclose, 16, 14)} pressed={tools.pressing("vdrawer-close") ? "vdrawer-close" : undefined} />
            <QuickInsertPanel
              x={scaleCanvas.x}
              y={Math.min(scaleCanvas.y, 460)}
              t={window01(frame, tSlash, tInsert, 10, 8)}
              query={tools.text("insert")}
              caret={tools.typing("insert")}
              rows={INSERT_ROWS}
              active={0}
              picked={[]}
            />
          </>
        ),
        callouts: (
          <>
            <AiryCallout frame={frame} from={tVdrawer + 14} to={tVclose - 10} x={1265} y={168} align="right" text={WB_CALLOUT_COPY.videoDrawer} tone="purple" arrow="right" />
            <AiryCallout frame={frame} from={tRelated + 12} to={tPickRnn + 74} x={820} y={762} align="center" text={WB_CALLOUT_COPY.related} tone="green" arrow="up" />
          </>
        ),
      });
    },

    /** 2. 富文本内容框：建框 → `/` 插入公式与表格 → 4 外观 + 相对字号 → 右键创建为卡片 */
    contentBox: tools => {
      const { frame } = tools;
      const view = VIEWS.contentBox;
      const { boxVariant, boxScale } = boardStateAt(frame);
      const boxTop = toCanvas(view, CANVAS.width, CANVAS.height, CONTENT_BOX.x + CONTENT_BOX.width / 2, CONTENT_BOX.y);
      const slashPos = toCanvas(view, CANVAS.width, CANVAS.height, CONTENT_BOX.x + 120, CONTENT_BOX.y + 72);
      const ctxPos = toCanvas(view, CANVAS.width, CANVAS.height, CONTENT_BOX.x + CONTENT_BOX.width - 70, CONTENT_BOX.y + 120);

      const slash1T = window01(frame, tCslash1, tFormula, 10, 8);
      const slash2T = window01(frame, tCslash2, tTable, 10, 8);
      const stylePopT = window01(frame, tCstyleOpen, tCfontOpen, 10, 8);
      const fontPopT = window01(frame, tCfontOpen, tCctx, 10, 8);
      const attrBarT = window01(frame, tTable + 20, tAsCard + 8, 12, 10);
      const ctxT = window01(frame, tCctx, tAsCard, 10, 8);
      const toastT = window01(frame, tAsCard, tAsCard + 86, 10, 12);

      const hits: BoardHit[] = [
        { name: "spot:newbox", rect: spotAt(CONTENT_BOX.x + 80, CONTENT_BOX.y + 44, 40, 40) },
        { name: "cbox-menu", rect: spotAt(CONTENT_BOX.x + CONTENT_BOX.width - 70, CONTENT_BOX.y + 120, 44, 44) },
      ];

      return renderFullBoard(frame, tools, {
        view,
        tool: frame >= rContent.start && frame < tBoxCreate + 8 ? "contentBox" : "select",
        hits,
        toast: toastT > 0 ? { msg: "已创建卡片「核心推导 · 缩放点积注意力」", appear: toastT } : undefined,
        overlay: (
          <>
            <ContentBoxSlashMenu
              x={slashPos.x}
              y={slashPos.y}
              t={Math.max(slash1T, slash2T)}
              activeId={slash2T > 0 ? "table" : "math"}
              pressed={tools.pressing("cslash:math") ? "cslash:math" : tools.pressing("cslash:table") ? "cslash:table" : undefined}
            />
            <FloatingAttrBar
              x={boxTop.x}
              y={boxTop.y - 14}
              t={attrBarT}
              buttons={contentAttrButtons(
                boxScale,
                stylePopT > 0 ? "style" : fontPopT > 0 ? "font" : undefined,
                tools.pressing("cattr:style") ? "cattr:style" : tools.pressing("cattr:font") ? "cattr:font" : undefined
              )}
            >
              {stylePopT > 0 && <ContentStylePopover t={stylePopT} variant={boxVariant} tone={2} />}
              {fontPopT > 0 && <FontScalePopover t={fontPopT} scale={boxScale} />}
            </FloatingAttrBar>
            <ContentCreateAsMenu x={ctxPos.x} y={ctxPos.y} t={ctxT} subOpen={frame >= tCctxSub} pressed={tools.pressing("ctx:as-card") ? "ctx:as-card" : undefined} />
          </>
        ),
        callouts: (
          <>
            <AiryCallout frame={frame} from={tCslash1 + 8} to={tTable + 58} x={1265} y={646} text={WB_CALLOUT_COPY.contentSlash} tone="blue" arrow="left" />
            <AiryCallout frame={frame} from={tStyleBand + 4} to={tFont100 + 24} x={1275} y={356} text={WB_CALLOUT_COPY.contentStyle} tone="orange" arrow="left" />
            <AiryCallout frame={frame} from={tCctxSub + 6} to={tAsCard + 86} x={1360} y={762} align="center" text={WB_CALLOUT_COPY.contentSave} tone="green" arrow="up" />
          </>
        ),
      });
    },

    /** 3. 丝滑画图与查找：等距复制 + 刷样式 → 正交避障 + 流动动画 → 思维导图 → ⌘F 折叠查找 */
    craft: tools => {
      const { frame } = tools;
      const view = viewAt(frame, VIEWS.arch, [
        [tPanMind - 8, 44, VIEWS.mind],
        [tFindHit - 6, 36, VIEWS.findHit],
      ]);
      const { obsPos, detourY, mindLayout } = boardStateAt(frame);
      const handleX = obsPos.x + OBSTACLE_CARD.width / 2;
      const skipBarAnchor = toCanvas(view, CANVAS.width, CANVAS.height, handleX, detourY - 120);
      const rootNode = mindNode("root");
      const rootTop = toCanvas(view, CANVAS.width, CANVAS.height, rootNode.x + rootNode.width / 2, rootNode.y);
      const layoutPopT = window01(frame, tLayoutOpen, tLayoutKeep + 6, 10, 8);
      const findBarT = window01(frame, tFindOpen, rAi.start, 10, 8);

      const hits: BoardHit[] = [
        { name: "arch:enc-3", rect: ENCODER_NODES[3] },
        { name: "select-from:obstacle", rect: spotAt(OBSTACLE_CARD.from.x + OBSTACLE_CARD.width / 2, OBSTACLE_CARD.from.y + OBSTACLE_CARD.height / 2, 24, 24) },
        { name: "select-to:obstacle", rect: spotAt(OBSTACLE_CARD.to.x + OBSTACLE_CARD.width / 2, OBSTACLE_CARD.to.y + OBSTACLE_CARD.height / 2, 24, 24) },
        { name: "ortho-skip", rect: spotAt(OBSTACLE_CARD.to.x + OBSTACLE_CARD.width / 2, OBSTACLE_CARD.to.y + OBSTACLE_CARD.height + 18, 90, 26) },
        { name: "select-from:bend", rect: spotAt(OBSTACLE_CARD.to.x + OBSTACLE_CARD.width / 2, OBSTACLE_CARD.to.y + OBSTACLE_CARD.height + 18, 28, 18) },
        { name: "select-to:bend", rect: spotAt(OBSTACLE_CARD.to.x + OBSTACLE_CARD.width / 2, OBSTACLE_CARD.to.y + OBSTACLE_CARD.height + 44, 28, 18) },
      ];

      return renderFullBoard(frame, tools, {
        view,
        hits,
        overlay: (
          <>
            <FloatingAttrBar
              x={skipBarAnchor.x}
              y={skipBarAnchor.y}
              t={window01(frame, tOrthoSel, tPanMind - 12, 10, 10)}
              buttons={arrowAttrButtons(frame >= tFlow, frame >= dBend.to - 4, tools.pressing("aattr:flow") ? "aattr:flow" : undefined)}
            />
            <FloatingAttrBar
              x={rootTop.x}
              y={rootTop.y - 14}
              t={window01(frame, tRel + 12, tCollapse, 10, 8)}
              buttons={mindRootButtons(tools.pressing("attr:layout") ? "attr:layout" : undefined, layoutPopT > 0)}
            >
              {layoutPopT > 0 && <LayoutPopover t={layoutPopT} current={mindLayout} hover={tools.under() === "layout:org" ? "org" : undefined} />}
            </FloatingAttrBar>
            <CanvasFindBar t={findBarT} query={tools.text("find")} caret={tools.typing("find")} countText={frame >= tFindHit ? "1 / 1" : ""} />
          </>
        ),
        callouts: (
          <>
            <AiryCallout frame={frame} from={tDup2 + 8} to={tDup3 + 66} x={990} y={325} align="center" text={WB_CALLOUT_COPY.dupGap} tone="blue" arrow="down" />
            <AiryCallout frame={frame} from={tStylePaste + 4} to={tOrthoShow - 8} x={1310} y={325} align="center" text={WB_CALLOUT_COPY.copyStyle} tone="purple" arrow="down" />
            <AiryCallout frame={frame} from={dObs.to - 6} to={tOrthoSel - 6} x={900} y={715} align="center" text={WB_CALLOUT_COPY.orthoAvoid} tone="orange" arrow="up" />
            <AiryCallout frame={frame} from={tFlow + 4} to={tPanMind - 12} x={1060} y={725} align="center" text={WB_CALLOUT_COPY.orthoFlow} tone="blue" arrow="up" />
            <AiryCallout frame={frame} from={tLayoutPrev + 4} to={tCollapse - 6} x={300} y={380} text={WB_CALLOUT_COPY.mindLayout} tone="green" arrow="right" />
            <AiryCallout frame={frame} from={tFindHit + 8} to={tFindHit + 114} x={1030} y={665} align="center" text={WB_CALLOUT_COPY.canvasFind} tone="purple" arrow="up" />
          </>
        ),
      });
    },

    /** 4. AI 协同画图 */
    ai: tools => {
      const { frame } = tools;
      const aiOpen = frame >= tAiOpen && frame < tAiClose;
      const view = viewAt(frame, VIEWS.ai, [[tAiClose, 28, VIEWS.wide]]);
      return renderFullBoard(frame, tools, {
        view,
        aiOpen,
        callouts: (
          <>
            <AiryCallout frame={frame} from={tAiOpen + 20} to={tAiBound - 8} x={1280} y={790} align="right" text={WB_CALLOUT_COPY.aiAsk} tone="blue" arrow="right" />
            <AiryCallout frame={frame} from={tAiDec + 10} to={tAiClose - 8} x={810} y={790} align="center" text={WB_CALLOUT_COPY.aiDone} tone="green" arrow="up" />
          </>
        ),
      });
    },

    /** 5. 倾斜标签 + 火柴人 → 一键手绘（2.8 秒停留）→ 多页页签 → 直接放映 + 激光笔 */
    present: tools => {
      const { frame } = tools;
      const view = viewAt(frame, VIEWS.wide, [
        [tTag1 - 16, 26, { x: 960, y: 560, zoom: 0.72 }],
        [tSketchMenu - 10, 32, VIEWS.wide],
      ]);
      const extMenuT = window01(frame, tExtOpen, tTagPick + 4, 10, 8);
      const sketchMenuT = window01(frame, tSketchMenu, tSketchOn + 6, 10, 8);
      const presentMenuT = window01(frame, tPresMenu, tPresPlay + 4, 10, 8);

      const hits: BoardHit[] = [
        { name: "spot:tag1", rect: spotAt(TAG_STICKERS[0].x + 50, TAG_STICKERS[0].y + 18, 44, 34) },
        { name: "spot:tag2", rect: spotAt(TAG_STICKERS[1].x + 60, TAG_STICKERS[1].y + 18, 44, 34) },
      ];

      return renderFullBoard(frame, tools, {
        view,
        tool: frame >= tTagPick && frame < tStickDrop ? "ext" : "select",
        hits,
        overlay: (
          <>
            {extMenuT > 0 && (
              <div className="absolute top-[56px] left-[860px] z-[20]">
                <ExtensionMenu
                  t={extMenuT}
                  panel={false}
                  category="mood"
                  showTag
                  hover={tools.under() === "ext:tag" ? "ext:tag" : undefined}
                  pressed={tools.pressing("ext:tag") ? "ext:tag" : undefined}
                />
              </div>
            )}
            <SketchMenu t={sketchMenuT} hand={frame >= tSketchOn} pressed={tools.pressing("sketch:hand")} />
            <PresentMenu t={presentMenuT} sequences={[{ name: WB.sequence, frames: SLIDES.length }]} pressed={tools.pressing("seq:0") ? "seq:0" : undefined} />
          </>
        ),
        callouts: (
          <>
            <AiryCallout frame={frame} from={tTag1 + 8} to={tSketchMenu - 10} x={1320} y={848} align="center" text={WB_CALLOUT_COPY.tagStick} tone="orange" arrow="up" />
            <AiryCallout frame={frame} from={tSketchOn + 8} to={tSheetSwitch - 12} x={1220} y={862} align="center" text={WB_CALLOUT_COPY.sketchMode} tone="purple" arrow="none" />
            <AiryCallout frame={frame} from={tSheetSwitch + 4} to={tPresMenu - 8} x={575} y={842} text={WB_CALLOUT_COPY.multiPage} tone="green" arrow="down-left" />
            <AiryCallout frame={frame} from={tPresPlay + 26} to={tSlide2 - 8} x={1630} y={118} align="right" text={WB_CALLOUT_COPY.presentStart} tone="blue" arrow="none" />
            <AiryCallout frame={frame} from={tLaser + 10} to={tSlide3 - 10} x={960} y={118} align="center" text={WB_CALLOUT_COPY.presentLaser} tone="orange" arrow="none" />
          </>
        ),
      });
    },

    /** 6. 退出放映 → Z 一键全览整张手绘白板 */
    outro: tools => {
      const { frame } = tools;
      const view = viewAt(frame, VIEWS.wide, [[tOverview, 34, VIEWS.overview]]);
      return renderFullBoard(frame, tools, { view, sketch: true });
    },
  };
}
