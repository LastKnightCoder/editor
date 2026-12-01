/**
 * 白板宣传片的演示数据：白板「深度工作读书会」，例子取自官网文档 whiteboard.md 的「深度工作读书计划」。
 * 卡片、文章标题与 mock/notebook.ts、mock/deepwork.ts 一致；正文、摘录与 AI 回答是示意文字。
 * 板坐标原点在第一张卡片左上角；导图按 packages/whiteboard 的布局常量排（同 mock/board.ts）。纯 TS：回放脚本也读它。
 */
import type { ComposeDoc } from "./compose.ts";
import type { ChatExchange } from "./videonote.ts";
import { FLOW_TEXT } from "./notebook.ts";

export type BoardRect = { x: number; y: number; width: number; height: number };

export const WB = { title: "深度工作读书会", sequence: "读书会分享" };

const card = (id: string, heading: string, body: string, x: number, y: number, updated: string): ComposeDoc => ({
  id,
  kind: "card",
  tags: ["专注"],
  heading,
  body: [body],
  why: "",
  updated,
  x,
  y,
  width: 260,
  height: 240,
});

/** 资料卡：notify / residue / env 由 `/` 一次放下，single / reading 是「相关」建议里点出来的，diary 是没被选中的那张建议 */
export const DOCS = {
  notify: card("doc-notify", "通知的代价", "每一次提醒，都是一次被打断。手机亮一下，要二十多分钟才能完全回到手头的事。", 0, 0, "10月8日"),
  residue: card("doc-residue", "注意力残留", "从任务 A 切到 B，一部分注意力还留在 A 上。切得越频繁，留下的越多。", 300, 0, "上周"),
  env: card("doc-env", "先改环境，再谈专注", "意志力会耗尽，环境不会。把手机放到另一个房间，比提醒自己别看更管用。", 940, 0, "3天前"),
  single: card("doc-single", "单任务比多任务更快", "切换本身就是成本。一次只做一件事，反而做得更快、错得更少。", 300, 300, "9月30日"),
  diary: {
    ...card("doc-diary", "番茄钟用了一个月", "前两周总想看手机，第三周开始能连着做完两个番茄。", 0, 300, "10月12日"),
    kind: "diary",
    tags: [],
    moment: { day: "10月12日", time: "21:40" },
  } as ComposeDoc,
  reading: {
    id: "doc-reading",
    kind: "article",
    tags: [],
    title: "深度工作读书笔记",
    body: ["我们总以为专注是一种意志力。读完《深度工作》才发现，它更像一种安排：你把什么放在手边，把什么放到另一个房间。"],
    why: "",
    updated: "9月28日",
    cover: 6,
    x: 940,
    y: 300,
    width: 280,
    height: 360,
  } as ComposeDoc,
} satisfies Record<string, ComposeDoc>;

/** 「放入文档」面板里搜「专注」的结果：前三行依次 ⌘↵ 勾上 */
export const INSERT_ROWS = [
  { id: "notify", title: "通知的代价", kind: "卡片", meta: "10月8日" },
  { id: "residue", title: "注意力残留", kind: "卡片", meta: "上周" },
  { id: "env", title: "先改环境，再谈专注", kind: "卡片", meta: "3天前" },
  { id: "flow", title: "心流", kind: "PDF", meta: "读到第 12 页" },
  { id: "reading", title: "深度工作读书笔记", kind: "文章", meta: "9月28日" },
] as const;
export const INSERT_QUERY = "专注";

/** 素材架列表（全部类型），心流被拖到「先改环境，再谈专注」上 */
export const SHELF_ROWS = [
  { id: "flow", title: "心流", kind: "PDF", meta: "268 页" },
  { id: "notify", title: "通知的代价", kind: "卡片", meta: "10月8日" },
  { id: "residue", title: "注意力残留", kind: "卡片", meta: "上周" },
  { id: "env", title: "先改环境，再谈专注", kind: "卡片", meta: "3天前" },
  { id: "reading", title: "深度工作读书笔记", kind: "文章", meta: "9月28日" },
  { id: "diary", title: "番茄钟用了一个月", kind: "日记", meta: "10月12日" },
  { id: "plan", title: "每周复盘模板", kind: "项目文档", meta: "9月3日" },
] as const;

/** 选中「注意力残留」按 R 浮出的三张建议（虚框）：理由同 insert.zh-CN.json 的 reason.* */
export const RELATED = [
  { doc: DOCS.diary, reason: "内容相近" },
  { doc: DOCS.single, reason: "内容相近" },
  { doc: DOCS.reading, reason: "引用了它" },
];

/** PDF 卡：放在「先改环境」右边，卡面是上次读到的第 12 页（软件默认 240×340，这里矮一点给摘录留位置） */
export const PDF = {
  id: "pdf-flow",
  title: "心流",
  page: 12,
  pages: 268,
  x: 1240,
  y: 0,
  width: 240,
  height: 320,
  /** 页眉右侧的章名、页里的小节标题 */
  chapter: "第三章 享受与生活品质",
  heading: "挑战与能力",
  paragraphs: FLOW_TEXT.paragraphs,
};

/** 在白板上展开 PDF 划的那一句（取第一段末句）；摘录卡放在 PDF 下面，虚线连回去 */
export const EXCERPT = {
  id: "excerpt-flow",
  quote: "只有两者相当，人才会全神贯注，忘记时间的流逝。",
  /** 划线所在段落与句子在段落里的起点 */
  paragraph: 0,
  width: 260,
  height: 150,
  placed: { x: 1240, y: 370 },
};

/** 两个画框（名签在框外上方 50px）：拖出的范围就是最终的框 */
export const FRAMES = {
  why: { id: "frame-why", name: "为什么难", x: -30, y: -60, width: 620, height: 630 },
  how: { id: "frame-how", name: "怎么练", x: 910, y: -60, width: 600, height: 750 },
};

/** 连线：放资料时自动连的（shelf / related / excerpt）与手拉的（user） */
export type Link = { id: string; from: string; to: string; dashed?: boolean };
export const LINKS = {
  shelf: { id: "link-shelf", from: "env", to: "pdf" },
  single: { id: "link-single", from: "residue", to: "single" },
  reading: { id: "link-reading", from: "residue", to: "reading" },
  excerpt: { id: "link-excerpt", from: "pdf", to: "excerpt", dashed: true },
  notify: { id: "link-notify", from: "notify", to: "residue" },
  env: { id: "link-env", from: "residue", to: "env" },
} satisfies Record<string, Link>;

// —— 思维导图

export type MindNode = BoardRect & { id: string; text: string; level: number; branch: number; parent?: string; side: 1 | -1 };
export type MindLayout = "mindmap" | "org";

const FONT = 15;
export const MIND_FONT = FONT;
export const NODE_H = FONT * 1.57 + 32;
const nodeWidth = (text: string) => [...text].reduce((w, ch) => w + (/[\x20-\x7e]/.test(ch) ? FONT * 0.6 : FONT), 0) + 32;
const MARGIN_X = 36;
const GAP_L2 = 24;
const GAP_L3 = 16;

/** 按键长出的顺序（深度优先：Tab 子节点、Enter 同级、⇧Tab 升一级）；branch 1 在右、2 在右、3 在左 */
export const MIND_TREE = {
  root: "深度工作",
  branches: [
    { text: "为什么重要", side: 1 as const, children: ["注意力残留", "深度产出"] },
    { text: "怎么练习", side: 1 as const, children: ["专注时段", "关掉通知", "固定仪式"] },
    { text: "常见阻碍", side: -1 as const, children: ["消息提醒", "临时会议"] },
  ],
};
/** 每次按键：键帽与这一下长出的节点 id */
export const MIND_KEYS = [
  { key: "⇥", node: "b0" },
  { key: "⇥", node: "b0-0" },
  { key: "↵", node: "b0-1" },
  { key: "⇧⇥", node: "b1" },
  { key: "⇥", node: "b1-0" },
  { key: "↵", node: "b1-1" },
  { key: "↵", node: "b1-2" },
  { key: "⇧⇥", node: "b2" },
  { key: "⇥", node: "b2-0" },
  { key: "↵", node: "b2-1" },
];

export const MIND_CENTER = { x: 2060, y: 300 };

const subtreeHeight = (count: number) => count * NODE_H + (count - 1) * GAP_L3;

/** 思维导图布局：分支在中心主题左右两侧展开（右侧两支、左侧一支） */
function layoutMindmap(): MindNode[] {
  const { x: cx, y: cy } = MIND_CENTER;
  const rootW = nodeWidth(MIND_TREE.root);
  const root: MindNode = { id: "root", text: MIND_TREE.root, level: 1, branch: -1, side: 1, x: cx - rootW / 2, y: cy - NODE_H / 2, width: rootW, height: NODE_H };
  const nodes: MindNode[] = [root];
  for (const side of [1, -1] as const) {
    const branches = MIND_TREE.branches.map((b, i) => ({ ...b, i })).filter(b => b.side === side);
    const total = branches.reduce((n, b) => n + subtreeHeight(b.children.length), 0) + GAP_L2 * (branches.length - 1);
    let top = cy - total / 2;
    for (const branch of branches) {
      const h = subtreeHeight(branch.children.length);
      const w2 = nodeWidth(branch.text);
      const l2x = side === 1 ? root.x + rootW + MARGIN_X : root.x - MARGIN_X - w2;
      const id = `b${branch.i}`;
      nodes.push({ id, text: branch.text, level: 2, branch: branch.i, parent: "root", side, x: l2x, y: top + h / 2 - NODE_H / 2, width: w2, height: NODE_H });
      branch.children.forEach((text, c) => {
        const w3 = nodeWidth(text);
        const x = side === 1 ? l2x + w2 + MARGIN_X : l2x - MARGIN_X - w3;
        nodes.push({ id: `${id}-${c}`, text, level: 3, branch: branch.i, parent: id, side, x, y: top + c * (NODE_H + GAP_L3), width: w3, height: NODE_H });
      });
      top += h + GAP_L2;
    }
  }
  return nodes;
}

/** 组织结构图布局：一级分支在中心主题下方横排，子项在分支下方竖排 */
function layoutOrg(): MindNode[] {
  const { x: cx, y: cy } = MIND_CENTER;
  const rootW = nodeWidth(MIND_TREE.root);
  const rootY = cy - NODE_H / 2;
  const nodes: MindNode[] = [{ id: "root", text: MIND_TREE.root, level: 1, branch: -1, side: 1, x: cx - rootW / 2, y: rootY, width: rootW, height: NODE_H }];
  const columns = MIND_TREE.branches.map(b => Math.max(nodeWidth(b.text), ...b.children.map(t => nodeWidth(t) + 24)));
  const gap = 48;
  const total = columns.reduce((a, b) => a + b, 0) + gap * (columns.length - 1);
  let left = cx - total / 2;
  const l2y = rootY + NODE_H + 56;
  MIND_TREE.branches.forEach((branch, i) => {
    const id = `b${i}`;
    const w2 = nodeWidth(branch.text);
    nodes.push({ id, text: branch.text, level: 2, branch: i, parent: "root", side: 1, x: left, y: l2y, width: w2, height: NODE_H });
    branch.children.forEach((text, c) => {
      nodes.push({ id: `${id}-${c}`, text, level: 3, branch: i, parent: id, side: 1, x: left + 24, y: l2y + (NODE_H + GAP_L3) * (c + 1) + 8, width: nodeWidth(text), height: NODE_H });
    });
    left += columns[i] + gap;
  });
  return nodes;
}

export const MIND_LAYOUTS: Record<MindLayout, MindNode[]> = { mindmap: layoutMindmap(), org: layoutOrg() };
/** 「布局」面板的四张卡（悬停预览只演组织结构图） */
export const LAYOUT_OPTIONS = [
  { id: "mindmap", label: "思维导图" },
  { id: "logic", label: "逻辑图" },
  { id: "org", label: "组织结构图" },
  { id: "tree", label: "树状图" },
] as const;

export const mindNode = (id: string) => {
  const node = MIND_LAYOUTS.mindmap.find(n => n.id === id);
  if (!node) throw new Error(`导图里没有节点 ${id}`);
  return node;
};
/** ⇧ 点选的三个练习节点 → ⌘⇧S 概要「先保护时间」，AI 再加「行动计划」外框 */
export const PRACTICE = ["b1-0", "b1-1", "b1-2"];
const practiceBox = (() => {
  const nodes = PRACTICE.map(mindNode);
  const x = Math.min(...nodes.map(n => n.x));
  const y = Math.min(...nodes.map(n => n.y));
  const right = Math.max(...nodes.map(n => n.x + n.width));
  const bottom = Math.max(...nodes.map(n => n.y + n.height));
  return { x, y, width: right - x, height: bottom - y };
})();
export const SUMMARY = {
  text: "先保护时间",
  /** 大括号：贴着三个节点右缘外 16px，宽 24 */
  brace: { x: practiceBox.x + practiceBox.width + 16, y: practiceBox.y, width: 24, height: practiceBox.height },
  node: { x: practiceBox.x + practiceBox.width + 16 + 24 + 20, y: practiceBox.y + practiceBox.height / 2 - NODE_H / 2, width: nodeWidth("先保护时间"), height: NODE_H },
};
export const BOUNDARY = {
  title: "行动计划",
  x: practiceBox.x - 14,
  y: practiceBox.y - 22,
  width: SUMMARY.node.x + SUMMARY.node.width - practiceBox.x + 28,
  height: practiceBox.height + 36,
};

// —— AI 在导图下面画的三步流程

export type FlowShape = BoardRect & { id: string; label: string; tag: number };
const FLOW_Y = 700;
export const FLOW: FlowShape[] = [
  { id: "flow-1", label: "关掉通知", tag: 5, x: 1740, y: FLOW_Y, width: 190, height: 76 },
  { id: "flow-2", label: "专注 90 分钟", tag: 2, x: 2030, y: FLOW_Y, width: 190, height: 76 },
  { id: "flow-3", label: "写一句复盘", tag: 4, x: 2320, y: FLOW_Y, width: 190, height: 76 },
];

export const ASK_BOARD: ChatExchange = {
  prompt: "给三个练习加一个「行动计划」外框，再在导图下面画三步：关掉通知、专注 90 分钟、写一句复盘",
  tools: [
    { name: "read_whiteboard_mindmap", note: "深度工作" },
    { name: "apply_whiteboard_mindmap_operations", note: "外框 1 个" },
    { name: "apply_whiteboard_operations", note: "形状 3 个，箭头 2 条" },
  ],
  answer: ["好了：", "「专注时段」「关掉通知」「固定仪式」圈进了**行动计划**外框；导图下面画了三步，用箭头连成一条线。"],
};

// —— 火柴人：在「常见阻碍」旁放下，换几个姿势，拖到流程起点，沿流程走到终点举旗

export const STICK = {
  /** 放在「常见阻碍」左下的空处，正好在流程起点的左上方；拖着它沿流程上方走到终点右侧 */
  home: { x: 1580, y: FLOW_Y - 176 },
  end: { x: 2530, y: FLOW_Y - 176 },
  /** 依次换的姿势：加班 → 抓狂 → 灵感 → 达成 */
  poses: ["overtime", "frantic", "idea", "flag"] as const,
};
export const POSE_LABEL: Record<string, string> = {
  overtime: "加班",
  frantic: "抓狂",
  think: "思考",
  idea: "灵感",
  walk: "走路",
  flag: "达成",
};

/** 演示序列的三帧（含画框名签） */
export const SLIDES: BoardRect[] = [
  { x: FRAMES.why.x, y: FRAMES.why.y - 50, width: FRAMES.why.width, height: FRAMES.why.height + 50 },
  { x: FRAMES.how.x, y: FRAMES.how.y - 50, width: FRAMES.how.width, height: FRAMES.how.height + 50 },
  { x: STICK.home.x - 20, y: STICK.home.y - 20, width: STICK.end.x + 180 - STICK.home.x, height: FLOW_Y + 76 + 40 - STICK.home.y },
];

/** 全部内容（全览用） */
export const BOARD_BOUNDS: BoardRect = { x: -60, y: -140, width: 2760, height: 1000 };

export const WHITEBOARD_GLYPHS = [
  WB.title,
  WB.sequence,
  ...Object.values(DOCS).flatMap(d => [d.heading ?? "", d.title ?? "", ...d.body, d.updated]),
  ...INSERT_ROWS.flatMap(r => [r.title, r.kind, r.meta]),
  ...SHELF_ROWS.flatMap(r => [r.title, r.kind, r.meta]),
  ...RELATED.map(r => r.reason),
  PDF.title,
  ...PDF.paragraphs,
  PDF.heading,
  PDF.chapter,
  EXCERPT.quote,
  ...Object.values(FRAMES).map(f => f.name),
  MIND_TREE.root,
  ...MIND_TREE.branches.flatMap(b => [b.text, ...b.children]),
  ...LAYOUT_OPTIONS.map(o => o.label),
  SUMMARY.text,
  BOUNDARY.title,
  ...FLOW.map(f => f.label),
  ASK_BOARD.prompt,
  ...ASK_BOARD.answer,
  ...Object.values(POSE_LABEL),
].join("");

/** 手绘字体要用到的字：切手绘后画框、导图、流程与名签都换小赖 */
export const WHITEBOARD_HAND_TEXT = [
  ...Object.values(FRAMES).map(f => f.name),
  MIND_TREE.root,
  ...MIND_TREE.branches.flatMap(b => [b.text, ...b.children]),
  SUMMARY.text,
  BOUNDARY.title,
  ...FLOW.map(f => f.label),
].join("");
