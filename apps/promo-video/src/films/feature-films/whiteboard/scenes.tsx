/**
 * 白板宣传版的画面：全片只有一块白板，画布上的内容跨章节延续——每样东西何时出现、处在什么状态，都按各章回放里记下的时刻（全片帧号）算。
 * 白板自己在画布里平移缩放（boardView），窗口镜头只在要看清面板时推近（script.ts 的 shots）。
 */
import type { ReactNode } from "react";
import { Maximize2, MoreHorizontal, Sparkles } from "lucide-react";
import { AppWindow } from "../../../app-kit/AppWindow";
import { PresentationScreen, WhiteboardPage, type BoardTool } from "../../../app-kit/pages/WhiteboardPage";
import { DockShell, ToolRow, UserBubble, appear as appearStyle } from "../../../app-kit/parts/AssistDock";
import {
  BoardCrumb,
  DragGhost,
  ExtensionMenu,
  FloatingAttrBar,
  LayoutPopover,
  MaterialShelf,
  mindRootButtons,
  PdfReader,
  PlaceHint,
  PosePopover,
  PresentCreator,
  PresentMenu,
  QuickInsertPanel,
  SketchMenu,
  stickAttrButtons,
} from "../../../app-kit/parts/WhiteboardPanels";
import { WindowLayer } from "../../../app-kit/parts/WindowLayer";
import { PromoBoard, stickSize, toCanvas, type BoardContent, type BoardHit, type BoardView, type GhostItem, type LinkItem, type Vec } from "../../../app-kit/whiteboard/PromoBoard";
import { getStickPose } from "../../../app-kit/whiteboard/stickman/poses";
import type { StickCategory } from "../../../app-kit/whiteboard/stickman/types";
import { AI_CHAT } from "../../../mock/day";
import { FEATURE_WINDOW } from "../../../mock/videonote";
import {
  ASK_BOARD,
  BOARD_BOUNDS,
  BOUNDARY,
  DOCS,
  EXCERPT,
  FLOW,
  FRAMES,
  INSERT_ROWS,
  MIND_KEYS,
  MIND_LAYOUTS,
  mindNode,
  PDF,
  PRACTICE,
  RELATED,
  SHELF_ROWS,
  SLIDES,
  STICK,
  SUMMARY,
  WB,
  type BoardRect,
  type MindNode,
} from "../../../mock/whiteboard";
import { dragEase } from "../../../kit/Cursor";
import { ease, mix, progress } from "../../../brand/motion";
import type { Scene } from "../shared/FeatureFrame";
import { mark, NEVER, ramp, typedText, type Replay } from "../shared/run.ts";
import type { Timeline } from "../shared/timeline.ts";
import { WB_BEATS } from "./script.ts";

const { bar } = WB_BEATS;
const BEAT = (bar(9) - bar(5)) / 16;
const EMPTY_REPLAY: Replay = { start: 0, end: 0, captions: [], keys: [], clicks: [], drags: [], stops: [], typings: [], marks: {}, sfx: [], spots: [] };

/** 白板纸面在窗口里的位置（侧栏 218 + 间隔 4 + 页面左右内边距 16；标题栏 46 + 上内边距 4，下内边距 16） */
const CANVAS = { left: 238, top: 50, width: 1506, height: 924 };
/** AI 对话停靠栏占掉的宽度（400 + 右外边距 18） */
const DOCK_W = 418;
const SHELF_W = 264;
const PALETTE = "classic";

/** 白板机位：板坐标里对准画布中心的点 */
const VIEWS = {
  spread: { x: 740, y: 280, zoom: 0.9 },
  shelf: { x: 820, y: 280, zoom: 0.9 },
  mind: { x: 2110, y: 420, zoom: 1 },
  /** 演示编辑：右上角面板占掉 312，内容摆在左边空处 */
  framesEdit: { x: 957, y: 300, zoom: 0.72 },
  flowEdit: { x: 2315, y: 580, zoom: 0.8 },
  overview: { x: BOARD_BOUNDS.x + BOARD_BOUNDS.width / 2, y: BOARD_BOUNDS.y + BOARD_BOUNDS.height / 2, zoom: 0.52 },
} satisfies Record<string, BoardView>;

const mixView = (a: BoardView, b: BoardView, t: number): BoardView => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), zoom: Math.exp(mix(Math.log(a.zoom), Math.log(b.zoom), t)) });

/** 一串白板机位：[开始走的帧, 走多久, 走到哪] */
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

const rectOf = (r: { x: number; y: number; width: number; height: number }): BoardRect => ({ x: r.x, y: r.y, width: r.width, height: r.height });
const spotAt = (x: number, y: number, size = 16): BoardRect => ({ x: x - size / 2, y: y - size / 2, width: size, height: size });
const center = (r: BoardRect): Vec => [r.x + r.width / 2, r.y + r.height / 2];
/** 逐字打出：from 帧起每 per 帧多一个字 */
const typeOn = (text: string, frame: number, from: number, per = 4) => (frame < from ? "" : [...text].slice(0, Math.floor((frame - from) / per) + 1).join(""));
/** 0→1 出现、之后 1→0 消失 */
const window01 = (frame: number, on: number, off: number, fadeIn = 12, fadeOut = 12) => (on >= NEVER ? 0 : ramp(frame, on, on + fadeIn) * (1 - ramp(frame, off, off + fadeOut)));
const dragOf = (replay: Replay, hit: string) => replay.drags.find(d => d.hit === hit) ?? { hit, from: NEVER, to: NEVER };
const dragT = (frame: number, drag: { from: number; to: number }) => dragEase(ramp(frame, drag.from, drag.to));

const nodeRect = (node: MindNode): BoardRect => ({ x: node.x, y: node.y, width: node.width, height: node.height });
const bbox = (rects: BoardRect[], pad = 0): BoardRect => {
  const x = Math.min(...rects.map(r => r.x)) - pad;
  const y = Math.min(...rects.map(r => r.y)) - pad;
  const right = Math.max(...rects.map(r => r.x + r.width)) + pad;
  const bottom = Math.max(...rects.map(r => r.y + r.height)) + pad;
  return { x, y, width: right - x, height: bottom - y };
};

/** 相关建议的三张虚框：选中卡右侧 72 处竖排，纵向对齐卡片中线 */
const GHOST_SIZE = { width: 240, height: 84, gap: 12 };
const GHOST_RECTS: BoardRect[] = RELATED.map((_, i) => {
  const total = RELATED.length * GHOST_SIZE.height + (RELATED.length - 1) * GHOST_SIZE.gap;
  const top = DOCS.residue.y + DOCS.residue.height / 2 - total / 2;
  return { x: DOCS.residue.x + DOCS.residue.width + 72, y: top + i * (GHOST_SIZE.height + GHOST_SIZE.gap), width: GHOST_SIZE.width, height: GHOST_SIZE.height };
});

/** 手拉的箭头：从「通知的代价」底边的连接点往下拉，弯进「单任务比多任务更快」左边 */
const USER_LINK = { from: [DOCS.notify.x + DOCS.notify.width / 2, DOCS.notify.y + DOCS.notify.height + 6] as Vec, to: [DOCS.single.x - 4, DOCS.single.y + DOCS.single.height / 2] as Vec };
const edgePoint = (a: BoardRect, b: BoardRect): [Vec, Vec] => {
  const [ax, ay] = center(a);
  const [bx, by] = center(b);
  if (Math.abs(bx - ax) > Math.abs(by - ay)) {
    const dir = Math.sign(bx - ax);
    return [
      [dir > 0 ? a.x + a.width + 6 : a.x - 6, ay],
      [dir > 0 ? b.x - 8 : b.x + b.width + 8, by],
    ];
  }
  const dir = Math.sign(by - ay);
  return [
    [ax, dir > 0 ? a.y + a.height + 6 : a.y - 6],
    [bx, dir > 0 ? b.y - 8 : b.y + b.height + 8],
  ];
};
const EXCERPT_RECT: BoardRect = { ...EXCERPT.placed, width: EXCERPT.width, height: EXCERPT.height };
const PDF_RECT = rectOf(PDF);
export const PDF_FACE = { book: PDF.title, chapter: PDF.chapter, heading: PDF.heading, paragraphs: PDF.paragraphs, number: PDF.page };
const FLOW_BOX = bbox(FLOW.map(rectOf), 10);
const STICK_END_SIZE = stickSize("flag");
const MARQUEE: [Vec, Vec] = [
  [STICK.home.x - 30, STICK.home.y - 30],
  [STICK.end.x + STICK_END_SIZE.width + 30, FLOW_BOX.y + FLOW_BOX.height + 30],
];
/** 回答里的 **加粗** */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split("**").map((part, i) =>
        i % 2 ? (
          <b key={i} className="font-semibold">
            {part}
          </b>
        ) : (
          part
        )
      )}
    </>
  );
}

/** 某一帧的整块白板（封面用：拿成片里的最终状态摆成静帧） */
export type BoardSnapshot = (frame: number) => BoardContent;

export function createScenes(timeline: Timeline, snapshot?: { boardAt?: BoardSnapshot }): Record<string, Scene> {
  const replayOf = (id: string) => timeline.chapters.find(chapter => chapter.chapter.id === id)?.replay ?? EMPTY_REPLAY;
  const S = replayOf("spread");
  const E = replayOf("excerpt");
  const O = replayOf("organize");
  const M = replayOf("mind");
  const A = replayOf("ai");
  const K = replayOf("stick");
  const P = replayOf("present");
  const X = replayOf("outro");
  const at = (replay: Replay) => (name: string) => mark(replay, name);
  const s = at(S);
  const e = at(E);
  const o = at(O);
  const m = at(M);
  const a = at(A);
  const k = at(K);
  const p = at(P);
  const x = at(X);

  // —— 放资料
  const picksEnd = s("picks");
  /** 「⌘↵↓⌘↵↓⌘↵」每个键 12 帧：第 1、4、7 个键是 ↵（勾选），第 2、5 个是 ↓ */
  const keyAt = (i: number) => picksEnd - 8 * 12 + i * 12;
  const pickAt = [keyAt(1), keyAt(4), keyAt(7)];
  const insert = s("insert");
  const landAt = { notify: insert + 2, residue: insert + 2 + BEAT, env: insert + 2 + 2 * BEAT };
  const shelfDrag = dragOf(S, "shelf");
  const pdfAt = shelfDrag.to + 2;
  const pickSingle = s("pick:single");
  const pickReading = s("pick:reading");
  const ghostsOff = e("pdf:open");

  // —— 摘录
  const quote = dragOf(E, "quote");
  const toBoard = e("to-board");
  const readerOpen = e("pdf:open");
  const readerClose = e("pdf:close");
  /** 摘录卡：阅读区收起时从划线的位置飞到 PDF 下面，落定后描边脉冲两下 */
  const excerptFly = readerClose + 2;
  const excerptLand = excerptFly + 36;
  const excerptGlow = (frame: number) =>
    (frame < excerptLand ? 0 : Math.sin(Math.min(1, (frame - excerptLand) / 50) * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5) * (1 - ramp(frame, excerptLand + 40, excerptLand + 60));

  // —— 连线与画框
  const userLink = dragOf(O, "link:notify");
  const whyDrag = dragOf(O, "frame:why");
  const howDrag = dragOf(O, "frame:how");

  // —— 导图
  const rootAt = m("root");
  const keyNodes = MIND_KEYS.map(key => ({ node: key.node, at: m(`key:${key.node}`) }));
  const nodeAt = (id: string) => (id === "root" ? rootAt : (keyNodes.find(kn => kn.node === id)?.at ?? NEVER));
  const summaryAt = m("summary");
  const previewAt = m("layout:preview");
  const keepAt = m("layout:keep");

  // —— AI
  const aiOpen = a("ai:open");
  const aiClose = a("ai:close");
  const send = a("ai:send");
  const toolAt = (i: number) => send + 16 + i * 45;
  const boundaryAt = a("boundary");
  const flowAt = a("flow");
  const flowShapeAt = (i: number) => flowAt + i * BEAT;
  const flowArrowAt = (i: number) => flowAt + 3 * BEAT + i * 10;
  const answerAt = boundaryAt + 24;

  // —— 火柴人
  const placeAt = k("stick:place");
  const stickDrag = dragOf(K, "stick-move");
  const poseAt: [number, string][] = [
    [placeAt, "overtime"],
    [k("pose:frantic"), "frantic"],
    [k("pose:idea"), "idea"],
    [k("pose:flag"), "flag"],
  ];
  const sketchAt = k("sketch");

  // —— 演示
  const presentNew = p("present:new");
  const addAt = [p("add:0"), p("add:1"), p("add:2")];
  const marquee = dragOf(P, "marquee");
  const saveAt = p("save");
  const playAt = p("play");
  const nextAt = [playAt, p("next:1"), p("next:2")];
  const laserAt = p("laser");
  const exitAt = x("exit");
  const overviewAt = x("overview");

  const dockAt = (frame: number) => window01(frame, aiOpen + 2, aiClose + 2, 22, 20);
  const shelfAt = (frame: number) => window01(frame, s("shelf:open") + 2, s("shelf:close") + 2, 14, 14);

  function boardView(frame: number) {
    return viewAt(frame, VIEWS.spread, [
      [s("shelf:open") + 2, 30, VIEWS.shelf],
      [s("shelf:close") + 2, 30, VIEWS.spread],
      [bar(23) - 8, 90, VIEWS.mind],
      [presentNew + 4, 40, VIEWS.framesEdit],
      [addAt[1] + 4, 28, VIEWS.flowEdit],
      [overviewAt, 34, VIEWS.overview],
    ]);
  }

  function stickAt(frame: number) {
    const pose = poseAt.findLast(([t]) => frame >= t)?.[1] ?? "overtime";
    const size = stickSize(pose);
    const t = dragT(frame, stickDrag);
    // 换姿势时宽度会变：以脚底中点为准对齐
    const footX = mix(STICK.home.x + stickSize("overtime").width / 2, STICK.end.x + STICK_END_SIZE.width / 2, t);
    const bottom = STICK.home.y + stickSize("overtime").height;
    return { pose, rect: { x: footX - size.width / 2, y: bottom - size.height, width: size.width, height: size.height } };
  }

  function mindNodesAt(frame: number) {
    const org = previewAt >= NEVER ? 0 : progress(frame, previewAt, 14, ease.inOut) * (1 - progress(frame, keepAt - 30, 14, ease.inOut));
    const nodes = MIND_LAYOUTS.mindmap.map((node, i) => {
      const target = MIND_LAYOUTS.org[i];
      return org <= 0 ? node : { ...node, x: mix(node.x, target.x, org), y: mix(node.y, target.y, org), side: org > 0.5 ? target.side : node.side };
    });
    return { nodes, org };
  }
  /** 此刻画布上的全部内容，以及要给光标点的区域（板坐标） */
  function boardAt(frame: number): { content: BoardContent; hits: BoardHit[] } {
    const docAppear = (from: number) => (from >= NEVER ? 0 : progress(frame, from, 30, ease.out));
    /** 从虚框建议的位置飞到落点 */
    const flyIn = (doc: typeof DOCS.single, ghost: BoardRect, from: number) => {
      const t = progress(frame, from, 38, ease.inOut);
      return { ...doc, x: mix(ghost.x, doc.x, t), y: mix(ghost.y, doc.y, t) };
    };
    const residueSelected = frame >= s("select:residue") && frame < ghostsOff;
    const docs: BoardContent["docs"] = [
      { doc: DOCS.notify, appear: docAppear(landAt.notify), anchors: frame >= userLink.from - 30 && frame < userLink.to + 6 },
      { doc: DOCS.residue, appear: docAppear(landAt.residue), selected: residueSelected, anchors: residueSelected },
      { doc: DOCS.env, appear: docAppear(landAt.env) },
      { doc: frame >= pickSingle ? flyIn(DOCS.single, GHOST_RECTS[1], pickSingle + 2) : DOCS.single, appear: frame >= pickSingle + 2 ? 1 : 0 },
      { doc: frame >= pickReading ? flyIn(DOCS.reading, GHOST_RECTS[2], pickReading + 2) : DOCS.reading, appear: frame >= pickReading + 2 ? 1 : 0 },
    ];

    const ghostItems: GhostItem[] = RELATED.map((r, i) => {
      const picked = (i === 1 && frame >= pickSingle + 2) || (i === 2 && frame >= pickReading + 2);
      return {
        ...GHOST_RECTS[i],
        kind: r.doc.kind === "article" ? "文章" : r.doc.kind === "diary" ? "日记" : "卡片",
        reason: r.reason,
        title: r.doc.heading ?? r.doc.title ?? "",
        summary: r.doc.body[0],
        appear: picked ? 0 : window01(frame, s("related") + 4 + i * 6, ghostsOff, 22, 10),
        hover: (i === 1 && frame >= pickSingle - 20 && frame < pickSingle + 2) || (i === 2 && frame >= pickReading - 20 && frame < pickReading + 2),
      };
    });

    const link = (id: string, from: BoardRect, to: BoardRect, start: number, dashed = false): LinkItem => {
      const [a1, b1] = edgePoint(from, to);
      return { id, from: a1, to: b1, t: start >= NEVER ? 0 : progress(frame, start, 30, ease.inOut), dashed };
    };
    const singleNow = docs[3].doc;
    const readingNow = docs[4].doc;
    const links: LinkItem[] = [
      link("link-single", DOCS.residue, singleNow, pickSingle + 36),
      link("link-reading", DOCS.residue, readingNow, pickReading + 36),
      link("link-excerpt", PDF_RECT, EXCERPT_RECT, excerptLand + 6, true),
      { id: "link-user", from: USER_LINK.from, to: USER_LINK.to, fromDir: [0, 1], toDir: [1, 0], t: dragT(frame, userLink) },
    ];

    const frameRect = (base: BoardRect, drag: { from: number; to: number }) => {
      const t = dragT(frame, drag);
      return { x: base.x, y: base.y, width: Math.max(8, base.width * t), height: Math.max(8, base.height * t) };
    };
    const frameName = (id: "why" | "how") => {
      const title = o(`title:${id}`);
      if (frame < title) return "Frame";
      const typed = typedText(O, `frame:${id}`, frame);
      return typed;
    };
    const frames: BoardContent["frames"] = (["why", "how"] as const).map(id => {
      const drag = id === "why" ? whyDrag : howDrag;
      const title = o(`title:${id}`);
      const done = id === "why" ? o("frame:tool2") : bar(23) - 8;
      return {
        id: FRAMES[id].id,
        rect: frame < drag.to ? frameRect(FRAMES[id], drag) : rectOf(FRAMES[id]),
        name: frameName(id),
        t: frame >= drag.from ? 1 : 0,
        caret: frame >= title && frame < done,
        selected: (id === "why" && frame >= p("sel:why") && frame < p("sel:how")) || (id === "how" && frame >= p("sel:how") && frame < marquee.from),
      };
    });

    // 导图
    const { nodes, org } = mindNodesAt(frame);
    const reveal: Record<string, number> = {};
    const text: Record<string, string> = {};
    for (const node of nodes) {
      const from = nodeAt(node.id);
      reveal[node.id] = from >= NEVER ? 0 : progress(frame, from, 14, ease.out);
      text[node.id] = typeOn(node.text, frame, from, node.id === "root" ? 5 : 3);
    }
    const order = [{ id: "root", at: rootAt }, ...keyNodes.map(kn => ({ id: kn.node, at: kn.at }))];
    const newest = order.findLast(n => frame >= n.at);
    let selected: string[] = [];
    let caret: string | undefined;
    if (newest && frame < m("pick:0")) {
      selected = [newest.id];
      const typing = frame < newest.at + [...(nodes.find(n => n.id === newest.id)?.text ?? "")].length * 3 + 10;
      caret = typing ? newest.id : undefined;
    }
    if (frame >= m("pick:0") && frame < summaryAt) selected = PRACTICE.filter((_, i) => frame >= m(`pick:${i}`));
    if (frame >= m("select:root") && frame < keepAt + 20) selected = ["root"];
    const summaryText = typeOn(SUMMARY.text, frame, summaryAt + 6, 4);
    const mind: BoardContent["mind"] =
      rootAt >= NEVER
        ? undefined
        : {
            nodes,
            layout: org > 0.5 ? "org" : "mindmap",
            reveal,
            text,
            selected,
            caret,
            palette: PALETTE,
            summary:
              summaryAt >= NEVER
                ? undefined
                : {
                    brace: SUMMARY.brace,
                    node: SUMMARY.node,
                    text: summaryText || " ",
                    t: progress(frame, summaryAt, 14, ease.out) * (1 - org),
                    caret: frame >= summaryAt && frame < m("select:root"),
                  },
            boundary: boundaryAt >= NEVER ? undefined : { rect: rectOf(BOUNDARY), title: BOUNDARY.title, t: progress(frame, boundaryAt, 20, ease.out) },
          };

    const flow: BoardContent["flow"] = {
      shapes: FLOW,
      reveal: FLOW.map((_, i) => (flowAt >= NEVER ? 0 : progress(frame, flowShapeAt(i), 18, ease.out))),
      arrows: [0, 1].map(i => (flowAt >= NEVER ? 0 : progress(frame, flowArrowAt(i), 14, ease.out))),
    };

    // 助手正在改的地方
    let agent: BoardContent["agent"];
    if (frame >= toolAt(1) && frame < boundaryAt + 50) agent = { rect: bbox([rectOf(BOUNDARY)], 6), t: window01(frame, toolAt(1), boundaryAt + 36, 10, 14) };
    else if (frame >= toolAt(2) && frame < flowArrowAt(1) + 50) agent = { rect: FLOW_BOX, t: window01(frame, toolAt(2), flowArrowAt(1) + 36, 10, 14) };

    const stickNow = stickAt(frame);
    const stick: BoardContent["stick"] =
      placeAt >= NEVER
        ? undefined
        : { x: stickNow.rect.x, y: stickNow.rect.y, pose: stickNow.pose, appear: progress(frame, placeAt + 2, 16, ease.out), selected: frame >= placeAt + 2 && frame < k("sketch:menu") };

    // 演示编辑里框选流程
    let marqueeBox: BoardContent["marquee"];
    if (frame >= marquee.from && frame < marquee.to + 8) {
      const t = dragT(frame, marquee);
      const [[x1, y1], [x2, y2]] = MARQUEE;
      marqueeBox = { rect: { x: x1, y: y1, width: (x2 - x1) * t, height: (y2 - y1) * t }, t: 1 };
    }

    const content: BoardContent = {
      docs,
      pdf: { ...PDF, appear: pdfAt >= NEVER ? 0 : progress(frame, pdfAt, 12, ease.out), selected: frame >= readerOpen && frame < readerClose + 10 },
      excerpt: { ...EXCERPT_RECT, quote: EXCERPT.quote, source: `${PDF.title} · 第 ${PDF.page} 页`, appear: frame >= excerptFly ? 1 : 0, glow: excerptGlow(frame) },
      ghosts: { from: [DOCS.residue.x + DOCS.residue.width + 6, DOCS.residue.y + DOCS.residue.height / 2], items: ghostItems },
      links,
      frames,
      mind,
      flow,
      stick,
      agent,
      marquee: marqueeBox,
      selectBox: frame >= marquee.to + 8 && frame < saveAt ? bbox([FLOW_BOX, { ...STICK.end, ...STICK_END_SIZE }], 8) : undefined,
    };

    const rootNode = nodes[0];
    const hits: BoardHit[] = [
      { name: "spot:insert", rect: spotAt(20, 20) },
      { name: "select-to:shelf", rect: PDF_RECT },
      { name: "doc:residue", rect: rectOf(DOCS.residue) },
      { name: "ghost:single", rect: GHOST_RECTS[1] },
      { name: "ghost:reading", rect: GHOST_RECTS[2] },
      { name: "pdf", rect: PDF_RECT },
      { name: "select-from:link:notify", rect: spotAt(...USER_LINK.from, 12) },
      { name: "select-to:link:notify", rect: spotAt(...USER_LINK.to, 12) },
      { name: "select-from:frame:why", rect: spotAt(FRAMES.why.x, FRAMES.why.y, 12) },
      { name: "select-to:frame:why", rect: spotAt(FRAMES.why.x + FRAMES.why.width, FRAMES.why.y + FRAMES.why.height, 12) },
      { name: "select-from:frame:how", rect: spotAt(FRAMES.how.x, FRAMES.how.y, 12) },
      { name: "select-to:frame:how", rect: spotAt(FRAMES.how.x + FRAMES.how.width, FRAMES.how.y + FRAMES.how.height, 12) },
      { name: "frame-title:why", rect: { x: FRAMES.why.x, y: FRAMES.why.y - 50, width: 84, height: 40 } },
      { name: "frame-title:how", rect: { x: FRAMES.how.x, y: FRAMES.how.y - 50, width: 70, height: 40 } },
      { name: "spot:root", rect: nodeRect(MIND_LAYOUTS.mindmap[0]) },
      { name: "node:root", rect: nodeRect(rootNode) },
      ...PRACTICE.map(id => ({ name: `node:${id}`, rect: nodeRect(mindNode(id)) })),
      { name: "spot:stick", rect: { ...STICK.home, ...stickSize("overtime") } },
      { name: "select-from:stick-move", rect: spotAt(...center({ ...STICK.home, ...stickSize("idea") }), 20) },
      { name: "select-to:stick-move", rect: spotAt(STICK.end.x + STICK_END_SIZE.width / 2, STICK.home.y + stickSize("overtime").height / 2, 20) },
      { name: "select-from:marquee", rect: spotAt(...MARQUEE[0], 12) },
      { name: "select-to:marquee", rect: spotAt(...MARQUEE[1], 12) },
    ];
    return { content, hits };
  }
  /** 演示放映：每一帧用 500ms 的缓出适配到视口，四周留 50 */
  function slideView(frame: number): { view: BoardView; index: number } {
    const fit = (r: BoardRect): BoardView => ({ x: r.x + r.width / 2, y: r.y + r.height / 2, zoom: Math.min((FEATURE_WINDOW.width - 100) / r.width, (FEATURE_WINDOW.height - 100) / r.height) });
    const index = Math.max(
      0,
      nextAt.findLastIndex(t => frame >= t)
    );
    const target = fit(SLIDES[index]);
    if (index === 0) return { view: target, index };
    const t = progress(frame, nextAt[index], 30, (u: number) => 1 - (1 - u) ** 3);
    return { view: mixView(fit(SLIDES[index - 1]), target, t), index };
  }

  /** 激光笔：第 2 帧在摘录下面划一道波浪，第 3 帧圈「关掉通知」；轨迹保留最近 54 帧（900ms） */
  function laserPoints(frame: number): Vec[] {
    if (frame < laserAt + 8) return [];
    const pos = (f: number): Vec | null => {
      if (f < laserAt + 8) return null;
      if (f < nextAt[2]) {
        const u = Math.min(1, (f - laserAt - 8) / 40);
        return [EXCERPT_RECT.x + 20 + u * (EXCERPT_RECT.width - 40), EXCERPT_RECT.y + EXCERPT_RECT.height + 14 + Math.sin(u * Math.PI * 4) * 6];
      }
      if (f < nextAt[2] + 26) return null;
      const u = (f - nextAt[2] - 26) / 50;
      const [cx, cy] = center(rectOf(FLOW[0]));
      const angle = -Math.PI / 2 + u * Math.PI * 2.2;
      return [cx + Math.cos(angle) * 128, cy + Math.sin(angle) * 64];
    };
    const points: Vec[] = [];
    for (let i = 35; i >= 0; i--) {
      const point = pos(frame - i * 1.5);
      if (point) points.push(point);
    }
    return points;
  }

  const scene: Scene = tools => {
    const { frame, pressing, hit } = tools;
    const dock = dockAt(frame);
    const shelf = shelfAt(frame);
    const canvasW = CANVAS.width - DOCK_W * dock;
    const shelfW = SHELF_W * shelf;
    const view = boardView(frame);
    const sketch = frame >= sketchAt;
    const { content, hits } = boardAt(frame);
    const boardWNow = CANVAS.width - DOCK_W * dock - shelfW;
    if (content.excerpt && frame >= excerptFly && frame < excerptLand) {
      // 起点是阅读区里那句划线的中点（窗口坐标 → 板坐标）
      const a1 = hit("select-from:quote");
      const b1 = hit("select-to:quote");
      if (a1 && b1) {
        const cx = (a1.x + b1.x) / 2 - CANVAS.left - shelfW;
        const cy = (a1.y + b1.y) / 2 - CANVAS.top;
        const from = { x: view.x + (cx - boardWNow / 2) / view.zoom, y: view.y + (cy - CANVAS.height / 2) / view.zoom };
        const t = progress(frame, excerptFly, excerptLand - excerptFly, ease.inOut);
        const ex = content.excerpt;
        content.excerpt = { ...ex, x: mix(from.x - ex.width / 2, ex.x, t), y: mix(from.y - ex.height / 2, ex.y, t), scale: mix(0.7, 1, t), lift: Math.sin(t * Math.PI) };
      }
    }
    const boardW = canvasW - shelfW;
    /** 板坐标 → 纸面坐标（含素材架让出的宽度） */
    const bc = (bx: number, by: number) => {
      const c = toCanvas(view, boardW, CANVAS.height, bx, by);
      return { x: c.x + shelfW, y: c.y };
    };
    /** 窗口坐标的 data-hit → 纸面坐标 */
    const hc = (name: string) => {
      const h = hit(name);
      return h ? { x: h.x - CANVAS.left, y: h.y - CANVAS.top, w: h.w, h: h.h } : null;
    };
    const pressed = (...names: string[]) => names.find(name => pressing(name));

    // —— 工具栏当前工具
    let tool: BoardTool = "select";
    if ((frame >= o("frame:tool1") && frame < whyDrag.to) || (frame >= o("frame:tool2") && frame < howDrag.to)) tool = "frame";
    else if (frame >= m("mind:tool") && frame < rootAt + 4) tool = "mind";
    else if (frame >= k("ext:open") && frame < placeAt) tool = "ext";

    const overlays: ReactNode[] = [];

    // 放入文档
    const insertT = window01(frame, s("slash") + 2, insert + 2, 12, 10);
    if (insertT > 0) {
      const spot = bc(20, 20);
      const picked = INSERT_ROWS.slice(0, 3)
        .filter((_, i) => frame >= pickAt[i])
        .map(r => r.id);
      const active = frame >= keyAt(5) ? 2 : frame >= keyAt(2) ? 1 : 0;
      const query = typedText(S, "insert", frame);
      overlays.push(
        <QuickInsertPanel
          key="insert"
          x={spot.x + 10}
          y={spot.y + 10}
          t={insertT}
          query={query}
          caret={frame < picksEnd}
          rows={query ? INSERT_ROWS : INSERT_ROWS.slice(0, 4)}
          active={active}
          picked={picked}
        />
      );
    }

    // 素材架里拖出来的那一行
    if (frame >= shelfDrag.from - 4 && frame < shelfDrag.to + 2) {
      const from = hc("select-from:shelf");
      const to = hc("select-to:shelf");
      if (from && to) {
        const t = dragT(frame, shelfDrag);
        overlays.push(<DragGhost key="drag" x={mix(from.x, to.x, t)} y={mix(from.y, to.y, t)} title={PDF.title} kind="PDF" />);
      }
    }

    // 选中「注意力残留」：属性条里的「相关」
    const residueBar = window01(frame, s("select:residue") + 4, ghostsOff, 10, 8);
    if (residueBar > 0) {
      const top = bc(DOCS.residue.x + DOCS.residue.width / 2, DOCS.residue.y);
      overlays.push(
        <FloatingAttrBar
          key="residue-bar"
          x={top.x}
          y={top.y - 12}
          t={residueBar}
          buttons={[
            { key: "related", icon: Sparkles, label: "相关", active: frame >= s("related") },
            { key: "open", icon: Maximize2 },
            { key: "more", icon: MoreHorizontal },
          ]}
        />
      );
    }

    // 在白板上展开 PDF
    // 摘录卡飞出期间阅读区虽已收起，仍保留（透明）在原处：飞出的起点要量它里面那句划线的位置
    const readerT = Math.max(window01(frame, readerOpen + 2, readerClose + 2, 16, 14), frame >= excerptFly && frame < excerptLand ? 0.001 : 0);
    if (readerT > 0) {
      overlays.push(
        <PdfReader
          key="reader"
          width={Math.min(canvasW - 24, Math.max(640, Math.min(720, canvasW * 0.5)))}
          t={readerT}
          title={PDF.title}
          chapter={PDF.chapter}
          page={PDF.page}
          heading={PDF.heading}
          paragraphs={PDF.paragraphs}
          paragraph={EXCERPT.paragraph}
          quote={EXCERPT.quote}
          sel={dragT(frame, quote)}
          toolbar={window01(frame, quote.to + 4, toBoard + 6, 10, 8)}
          added={window01(frame, toBoard, toBoard + 18, 4, 24)}
          pressed={pressed("to-board", "reader-close")}
        />
      );
    }
    // 导图中心主题：「布局」，悬停先预览
    const rootBar = window01(frame, m("select:root") + 4, keepAt + 16, 10, 10);
    if (rootBar > 0) {
      const root = MIND_LAYOUTS.mindmap[0];
      const top = bc(root.x + root.width / 2, root.y);
      const open = window01(frame, m("layout:open") + 2, keepAt + 4, 12, 10);
      const under = tools.under();
      overlays.push(
        <FloatingAttrBar key="root-bar" x={top.x} y={top.y - 12} t={rootBar} buttons={mindRootButtons(pressed("attr:layout"), open > 0)}>
          {open > 0 && <LayoutPopover t={open} current="mindmap" hover={under?.startsWith("layout:") ? under.slice(7) : undefined} />}
        </FloatingAttrBar>
      );
    }

    // 扩展工具 → 人物 → 选姿势
    const extT = window01(frame, k("ext:open") + 2, k("pose:pick") + 4, 12, 10);
    if (extT > 0) {
      const btn = hc("tool:ext");
      const panel = frame >= k("person") + 2;
      const width = panel ? 340 : 236;
      if (btn) {
        const left = Math.min(btn.x - width / 2, canvasW - width - 12);
        overlays.push(
          <div key="ext" className="absolute z-[9]" style={{ left, top: btn.y + 24 }}>
            <ExtensionMenu t={extT} panel={panel} category={frame >= k("tab:work") ? "work" : "basic"} pressed={pressed("ext:person", "pose-tab:work", "pose:overtime")} />
          </div>
        );
      }
    }
    const hintT = window01(frame, k("pose:pick") + 6, placeAt, 10, 8);
    if (hintT > 0) overlays.push(<PlaceHint key="hint" t={hintT} text="点击放置「加班」" />);

    // 选中人物：属性条「姿态」→ 姿势面板
    const stickBar = window01(frame, placeAt + 6, k("sketch:menu"), 10, 8);
    if (stickBar > 0 && content.stick) {
      const stick = stickAt(frame);
      const dragging = frame >= stickDrag.from && frame < stickDrag.to + 8;
      const top = bc(stick.rect.x + stick.rect.width / 2, stick.rect.y);
      const first = window01(frame, k("pose:open1") + 2, stickDrag.from - 4, 12, 8);
      const second = window01(frame, k("pose:open2") + 2, k("sketch:menu"), 12, 8);
      const popT = Math.max(first, second);
      const category: StickCategory = first > 0 ? (frame >= k("tab:mood") ? "mood" : "work") : second > 0 ? (frame >= k("tab:work2") ? "work" : "mood") : (getStickPose(stick.pose)?.cat ?? "basic");
      overlays.push(
        <FloatingAttrBar key="stick-bar" x={top.x} y={top.y - 12} t={dragging ? 0 : stickBar} buttons={stickAttrButtons(pressed("attr:pose"))}>
          {popT > 0 && <PosePopover t={popT} category={category} value={stick.pose} pressed={pressed("pose-tab:mood", "pose-tab:work", "pose:frantic", "pose:idea", "pose:flag")} />}
        </FloatingAttrBar>
      );
    }

    // 画风菜单
    const sketchMenu = window01(frame, k("sketch:menu") + 2, sketchAt + 8, 10, 10);
    if (sketchMenu > 0) overlays.push(<SketchMenu key="sketch" t={sketchMenu} hand={frame >= sketchAt} pressed={pressing("sketch:hand")} />);

    // 演示序列：菜单 → 编辑面板
    const menu1 = window01(frame, p("present:menu") + 2, presentNew + 2, 10, 10);
    const menu2 = window01(frame, p("present:menu2") + 2, playAt + 2, 10, 10);
    if (menu1 > 0) overlays.push(<PresentMenu key="pm1" t={menu1} sequences={[]} pressed={pressed("present:new")} />);
    if (menu2 > 0) overlays.push(<PresentMenu key="pm2" t={menu2} sequences={[{ name: WB.sequence, frames: 3 }]} pressed={pressed("seq:0")} />);
    const creator = window01(frame, presentNew + 4, saveAt + 4, 14, 12);
    if (creator > 0) {
      const counts = [4, 5, 6];
      const frames = addAt.filter(t => frame >= t).map((t, i) => ({ count: counts[i], appear: ramp(frame, t + 2, t + 14) }));
      overlays.push(
        <PresentCreator
          key="creator"
          t={creator}
          name={typedText(P, "seq", frame)}
          caret={frame >= p("name") && frame < saveAt}
          frames={frames}
          active={frames.length - 1}
          pressed={pressed("add-frame", "seq-save")}
        />
      );
    }

    // —— AI 对话停靠栏
    const assist =
      dock > 0 ? (
        <DockShell open={dock} title="整理读书会白板" model={AI_CHAT.model} draft={frame < send ? typedText(A, "ai", frame) || undefined : undefined}>
          {frame >= send + 4 && <UserBubble text={ASK_BOARD.prompt} t={ramp(frame, send + 4, send + 18)} />}
          <div className="my-1.5 flex w-full flex-col gap-0.5">
            {ASK_BOARD.tools.map((t, i) => {
              const from = toolAt(i);
              if (frame < from) return null;
              const done = frame >= (i === 1 ? boundaryAt : i === 2 ? flowArrowAt(1) + 14 : from + 40);
              return <ToolRow key={i} name={t.name} done={done} note={t.note} style={appearStyle(ramp(frame, from, from + 10))} />;
            })}
          </div>
          {frame >= answerAt && (
            <div className="text-tau-body-lg text-ink-1 space-y-2 pb-2 leading-[1.7]">
              {ASK_BOARD.answer.map((line, i) => (
                <p key={i} style={appearStyle(ramp(frame, answerAt + i * 50, answerAt + i * 50 + 14))}>
                  <Rich text={line} />
                </p>
              ))}
            </div>
          )}
        </DockShell>
      ) : undefined;

    const canvas = (
      <div className="absolute inset-0">
        {shelf > 0 && (
          <MaterialShelf
            width={shelfW}
            rows={SHELF_ROWS}
            placed={frame >= pdfAt ? ["flow", "notify", "residue", "env"] : frame >= landAt.env ? ["notify", "residue", "env"] : []}
            dragging={frame >= shelfDrag.from && frame < shelfDrag.to ? "flow" : undefined}
          />
        )}
        <div className="absolute top-0 bottom-0" style={{ left: shelfW, width: boardW }}>
          <PromoBoard view={view} width={boardW} height={CANVAS.height} sketch={sketch} content={content} hits={hits} pdfFace={PDF_FACE} />
        </div>
      </div>
    );

    // —— 演示放映：白板铺满窗口
    const screen = window01(frame, playAt + 2, exitAt, 16, 14);
    const slide = slideView(frame);
    const presentation =
      screen > 0 ? (
        <WindowLayer>
          <div className="absolute inset-0" style={{ opacity: screen }}>
            <PresentationScreen
              canvas={
                <PromoBoard
                  view={slide.view}
                  width={FEATURE_WINDOW.width}
                  height={FEATURE_WINDOW.height}
                  sketch={sketch}
                  content={{ ...content, laser: { points: laserPoints(frame) } }}
                  pdfFace={PDF_FACE}
                />
              }
              index={slide.index + 1}
              total={SLIDES.length}
              hint={window01(frame, playAt + 10, playAt + 130, 10, 20)}
            />
          </div>
        </WindowLayer>
      ) : null;

    return (
      <>
        <AppWindow
          active="whiteboard"
          crumb={<BoardCrumb title={WB.title} shelfOpen={shelf > 0.5} pressed={pressing("shelf-toggle")} />}
          size={FEATURE_WINDOW}
          assist={assist}
          assistOpen={dock > 0.5}
          pressedNav={tools.pressedNav}
        >
          <WhiteboardPage
            canvas={canvas}
            tool={tool}
            sketch={sketch}
            sketchPressed={pressing("sketch-btn") ? 1 : 0}
            presentPressed={pressing("present-btn") ? 1 : 0}
            zoomText={`${Math.round(view.zoom * 100)}%`}
            extensions
            overlay={overlays}
          />
        </AppWindow>
        {presentation}
      </>
    );
  };

  if (snapshot) snapshot.boardAt = frame => boardAt(frame).content;
  return Object.fromEntries(timeline.chapters.map(c => [c.chapter.id, scene]));
}
