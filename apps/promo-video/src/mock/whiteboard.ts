/**
 * 白板宣传片 v2 的演示数据（方向 A：硬核论文/课程研读 ——《Attention Is All You Need》精读与架构推导）。
 * 纯 TS：回放脚本、时间轴打印与音效导出都读它，不要引用 React 或 remotion。
 */
import type { ComposeDoc } from "./compose.ts";
import type { ChatExchange } from "./videonote.ts";

export type BoardRect = { x: number; y: number; width: number; height: number };

export const WB = {
  title: "Transformer 精读与推导",
  sequence: "组会分享",
  pages: [
    { id: "study", name: "论文精读" },
    { id: "arch", name: "架构推导" },
    { id: "talk", name: "组会汇报" },
  ] as const,
};

// —— 左侧 PDF 论文（Attention Is All You Need，第 3 页）

export const PAPER_PDF = {
  id: "pdf-attention",
  title: "Attention Is All You Need",
  file: "Attention_Is_All_You_Need.pdf",
  page: 3,
  pages: 15,
  section: "3.2 Attention",
  caption: "Figure 2: Scaled Dot-Product Attention",
  sourceFooter: "Attention Is All You Need · 第 3 页",
  /** 论文里带公式的一段节选（前一句高亮可直接拖进白板） */
  leadText: "An attention function can be described as mapping a query and a set of key-value pairs to an output, where the query, keys, values, and output are all vectors.",
  highlightSentence: "In practice, we compute the attention function on a set of queries simultaneously, packed together into a matrix Q.",
  bodyTail: " The keys and values are also packed together into matrices K and V.",
};

/** 区域截图摘录卡：直接按住 Figure 2 区域框拖入白板，落在画布左上 */
export const EXCERPT = {
  id: "excerpt-attention",
  quote: "区域截图 · 第 3 页",
  source: PAPER_PDF.sourceFooter,
  x: 0,
  y: 20,
  width: 320,
  height: 240,
};

/** 高亮原文摘录卡：直接按住论文黄色高亮拖入白板，在全屏画布落于公式框右侧空位 */
export const EXCERPT_QUOTE = {
  id: "excerpt-quote",
  quote: PAPER_PDF.highlightSentence,
  source: PAPER_PDF.sourceFooter,
  x: 592,
  y: 654,
  width: 280,
  height: 152,
};

// —— 画布内 B 站精讲视频与右侧 420px 视频笔记抽屉

export const VIDEO_CARD = {
  id: "video-transformer",
  title: "【精讲】30 分钟彻底搞懂 Transformer 与自注意力机制",
  shortTitle: "30 分钟彻底搞懂 Transformer",
  channel: "Bilibili",
  status: "已转录",
  time: "08:24",
  duration: "31:42",
  progress: 0.27,
  x: 356,
  y: 20,
  width: 512,
  height: 288,
  transcriptMeta: "18 段 · 4 章",
  transcript: [
    { time: "07:58", speaker: "讲师", text: "为什么 RNN 很难并行训练？因为第 t 步必须等第 t-1 步算完。" },
    { time: "08:15", speaker: "讲师", text: "自注意力直接让每个词同时看见整句话，矩阵乘法一步算完。", active: true, quoted: true },
    { time: "08:36", speaker: "讲师", text: "但维度 $d_k$ 一大，点积数值会炸，所以必须除以 $\\sqrt{d_k}$ 再进 Softmax。" },
    { time: "08:52", speaker: "讲师", text: "多头注意力本质上是把空间切成 h 份，让不同头各自关注不同关系。" },
  ],
  noteTitle: "核心笔记",
  noteQuoteTime: "08:15",
  noteQuote: "自注意力直接让每个词同时看见整句话，矩阵乘法一步算完。",
  noteBody: "对照论文第 3 页 Figure 2：矩阵 Q/K/V 打包计算，彻底摆脱 RNN 串行依赖。",
};

// —— 知识卡片（`/` 放入 + `R` 长出相关）

const card = (id: string, heading: string, body: string, x: number, y: number, updated: string, tags = ["深度学习"]): ComposeDoc => ({
  id,
  kind: "card",
  tags,
  heading,
  body: [body],
  why: "",
  updated,
  x,
  y,
  width: 260,
  height: 218,
});

export const DOCS = {
  /** `/` 放入居中位，按 R 后右侧浮出 3 张建议：点第 1 张飞去左侧、点第 2 张留在右侧，三张横向排开互不遮挡 */
  scale: card(
    "doc-scale",
    "为什么除以 $\\sqrt{d_k}$？",
    "当向量维度 $d_k$ 较大时，$Q\\cdot K^\\top$ 的点积方差按 $d_k$ 放大，Softmax 进入梯度极小的饱和区，除以 $\\sqrt{d_k}$ 把方差拉回 1。",
    304,
    348,
    "昨天"
  ),
  softmax: card("doc-softmax", "Softmax 梯度消失", "输入绝对值过大时，Softmax 输出趋近 one-hot，反向传播梯度接近 0；温度缩放与 $1/\\sqrt{d_k}$ 异曲同工。", 0, 348, "3天前"),
  rope: card("doc-rope", "位置编码：正余弦 vs RoPE", "自注意力本身置换不变，必须显式注入位置；RoPE 用旋转矩阵把相对位置自然融进内积。", 0, 620, "上周"),
  rnn: {
    id: "doc-rnn",
    kind: "article",
    tags: [],
    title: "从 RNN 到 Transformer",
    body: ["循环网络用隐藏状态串联上下文，长距离依赖逐步衰减；自注意力把任意两词的路径长度压到 $O(1)$，换来极强并行能力。"],
    why: "",
    updated: "11月28日",
    cover: 2,
    x: 608,
    y: 348,
    width: 264,
    height: 258,
  } as ComposeDoc,
} satisfies Record<string, ComposeDoc>;

export const INSERT_QUERY = "注意力";
export const INSERT_ROWS = [
  { id: "scale", title: "为什么除以 $\\sqrt{d_k}$？", kind: "卡片", meta: "昨天" },
  { id: "softmax", title: "Softmax 梯度消失", kind: "卡片", meta: "3天前" },
  { id: "rnn", title: "从 RNN 到 Transformer", kind: "文章", meta: "11月28日" },
  { id: "rope", title: "位置编码：正余弦 vs RoPE", kind: "卡片", meta: "上周" },
] as const;

export const RELATED = [
  { doc: DOCS.softmax, reason: "内容相近" },
  { doc: DOCS.rnn, reason: "引用了它" },
  { doc: DOCS.rope, reason: "已连接" },
];

// —— 富文本内容框（双击建框 → `/` 插入公式与表格 → 4 种外观 + 字号 → 右键创建为卡片）

export type ContentBoxVariant = "plain" | "band" | "tinted" | "none";

export const CONTENT_BOX = {
  id: "content-formula",
  x: 0,
  y: 638,
  width: 560,
  height: 316,
  heading: "核心推导 · 缩放点积注意力",
  tex: "\\mathrm{Attention}(Q,K,V)=\\mathrm{softmax}\\!\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right)V",
  tableHeaders: ["架构", "单层复杂度", "最大路径", "并行训练"] as const,
  tableRows: [
    ["RNN", "$O(n \\cdot d^2)$", "$O(n)$", "串行"],
    ["Self-Attention", "$O(n^2 \\cdot d)$", "$O(1)$", "全并行"],
  ] as const,
  slashItems: [
    { id: "math", badge: "∑", label: "数学公式", hint: "$$" },
    { id: "table", badge: "▦", label: "表格", hint: "/表格" },
    { id: "code", badge: "</>", label: "代码块", hint: "```" },
    { id: "todo", badge: "☑", label: "任务列表", hint: "[]" },
    { id: "db", badge: "⌸", label: "数据库视图", hint: "/数据库" },
  ] as const,
};

export const FRAMES = {
  research: { id: "frame-research", name: "论文与公式推导", x: -32, y: -32, width: 932, height: 1018 },
  arch: { id: "frame-arch", name: "Encoder → Decoder 架构流", x: 992, y: 556, width: 1446, height: 396 },
};

// —— 架构流程节点（⌥ 拖副本 + ⌘D 等距复制 + 复制样式 + 正交避障 + 流动动画 + AI Decoder）

export type ArchNode = BoardRect & { id: string; label: string; sub?: string; tag: number };

const ENC_Y = 636;
const ENC_W = 166;
const ENC_H = 74;
const ENC_GAP = 48;

export const ENCODER_NODES: ArchNode[] = [
  { id: "enc-0", label: "词嵌入 + 位置", tag: 2, x: 1024, y: ENC_Y, width: ENC_W, height: ENC_H },
  { id: "enc-1", label: "多头自注意力", tag: 2, x: 1024 + (ENC_W + ENC_GAP), y: ENC_Y, width: ENC_W, height: ENC_H },
  { id: "enc-2", label: "残差与归一化", tag: 2, x: 1024 + (ENC_W + ENC_GAP) * 2, y: ENC_Y, width: ENC_W, height: ENC_H },
  { id: "enc-3", label: "前馈网络 FFN", tag: 3, x: 1024 + (ENC_W + ENC_GAP) * 3, y: ENC_Y, width: ENC_W, height: ENC_H },
];

/** 拖动挡路的注释卡：从右下空处拖到残差正交连线正中，触发 A* 自动避障 */
export const OBSTACLE_CARD = {
  id: "obs-scale",
  label: "缩放 $1/\\sqrt{d_k}$",
  tag: 4,
  width: 152,
  height: 52,
  from: { x: 1120, y: 856 },
  to: { x: 1244, y: 742 },
};

/** AI 在架构右侧补全的 Decoder 三步 */
export const DECODER_NODES: ArchNode[] = [
  { id: "dec-0", label: "掩码注意力", tag: 3, x: 1898, y: ENC_Y, width: 146, height: ENC_H },
  { id: "dec-1", label: "交叉注意力", tag: 4, x: 2078, y: ENC_Y, width: 146, height: ENC_H },
  { id: "dec-2", label: "线性输出", tag: 1, x: 2258, y: ENC_Y, width: 146, height: ENC_H },
];

// —— 原生思维导图（中心 Transformer）

export type MindNode = BoardRect & { id: string; text: string; level: number; branch: number; parent?: string; side: 1 | -1 };
export type MindLayout = "mindmap" | "org";

const FONT = 15;
export const MIND_FONT = FONT;
export const NODE_H = FONT * 1.57 + 32;
const nodeWidth = (text: string) => [...text].reduce((w, ch) => w + (/[\x20-\x7e]/.test(ch) ? FONT * 0.62 : FONT), 0) + 32;
const MARGIN_X = 36;
const GAP_L2 = 24;
const GAP_L3 = 14;

export const MIND_TREE = {
  root: "Transformer",
  branches: [
    { text: "输入表示", side: -1 as const, children: ["词嵌入", "位置编码"] },
    { text: "注意力机制", side: 1 as const, children: ["缩放点积", "多头并行", "Mask 掩码"] },
    { text: "训练技巧", side: 1 as const, children: ["残差连接", "LayerNorm", "Warmup"] },
  ],
};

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
  { key: "↵", node: "b2-2" },
];

export const MIND_CENTER = { x: 1470, y: 214 };

const subtreeHeight = (count: number) => count * NODE_H + (count - 1) * GAP_L3;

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

function layoutOrg(): MindNode[] {
  const { x: cx, y: cy } = MIND_CENTER;
  const rootW = nodeWidth(MIND_TREE.root);
  const rootY = cy - 120;
  const nodes: MindNode[] = [{ id: "root", text: MIND_TREE.root, level: 1, branch: -1, side: 1, x: cx - rootW / 2, y: rootY, width: rootW, height: NODE_H }];
  const columns = MIND_TREE.branches.map(b => Math.max(nodeWidth(b.text), ...b.children.map(t => nodeWidth(t) + 24)));
  const gap = 42;
  const total = columns.reduce((a, b) => a + b, 0) + gap * (columns.length - 1);
  let left = cx - total / 2;
  const l2y = rootY + NODE_H + 54;
  MIND_TREE.branches.forEach((branch, i) => {
    const id = `b${i}`;
    const w2 = nodeWidth(branch.text);
    nodes.push({ id, text: branch.text, level: 2, branch: i, parent: "root", side: 1, x: left, y: l2y, width: w2, height: NODE_H });
    branch.children.forEach((text, c) => {
      nodes.push({ id: `${id}-${c}`, text, level: 3, branch: i, parent: id, side: 1, x: left + 22, y: l2y + (NODE_H + GAP_L3) * (c + 1) + 6, width: nodeWidth(text), height: NODE_H });
    });
    left += columns[i] + gap;
  });
  return nodes;
}

export const MIND_LAYOUTS: Record<MindLayout, MindNode[]> = { mindmap: layoutMindmap(), org: layoutOrg() };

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

/** 概要与 AI 外框围住「注意力机制」三个子节点 */
export const ATTENTION_CHILDREN = ["b1-0", "b1-1", "b1-2"];
const attentionBox = (() => {
  const nodes = ATTENTION_CHILDREN.map(mindNode);
  const x = Math.min(...nodes.map(n => n.x));
  const y = Math.min(...nodes.map(n => n.y));
  const right = Math.max(...nodes.map(n => n.x + n.width));
  const bottom = Math.max(...nodes.map(n => n.y + n.height));
  return { x, y, width: right - x, height: bottom - y };
})();

export const SUMMARY = {
  text: "并行捕捉全局依赖",
  brace: { x: attentionBox.x + attentionBox.width + 16, y: attentionBox.y, width: 24, height: attentionBox.height },
  node: { x: attentionBox.x + attentionBox.width + 16 + 24 + 20, y: attentionBox.y + attentionBox.height / 2 - NODE_H / 2, width: nodeWidth("并行捕捉全局依赖"), height: NODE_H },
};

export const BOUNDARY = {
  title: "核心模块",
  x: attentionBox.x - 14,
  y: attentionBox.y - 24,
  width: SUMMARY.node.x + SUMMARY.node.width - attentionBox.x + 28,
  height: attentionBox.height + 38,
};

export const MIND_RELATION = {
  fromId: "b0-0",
  toId: "b1-0",
  label: "生成 Q/K/V",
};

export const FIND_QUERY = "Warmup";
export const FIND_TARGET_NODE = "b2-2";

// —— AI 协同对话

export const ASK_BOARD: ChatExchange = {
  prompt: "给注意力机制分支加一个「核心模块」外框，再在右侧补出 Decoder 三步：掩码注意力、交叉注意力、线性输出",
  tools: [
    { name: "read_whiteboard_mindmap", note: "Transformer" },
    { name: "apply_whiteboard_mindmap_operations", note: "外框 1 个" },
    { name: "apply_whiteboard_operations", note: "形状 3 个，正交线 3 条" },
  ],
  answer: ["已完成：", "已用**核心模块**外框标出注意力分支，并在架构右侧补齐 Decoder 三步且接入流动连线。"],
};

// —— 标签贴纸插件（tau-plugin-tag）与火柴人（tau-plugin-stickman）

export type TagStickerSpec = {
  id: string;
  text: string;
  shape: "pill" | "hang" | "tape";
  tint: "ink" | "1" | "2" | "3" | "4" | "5";
  x: number;
  y: number;
  rotation: number;
};

export const TAG_STICKERS: readonly TagStickerSpec[] = [
  { id: "tag-exam", text: "必考推导", shape: "tape", tint: "4", x: 428, y: 594, rotation: 3 },
  { id: "tag-bottleneck", text: "O(n²) 瓶颈", shape: "hang", tint: "5", x: 1244, y: 582, rotation: -5 },
];

export const STICK = {
  pose: "idea" as const,
  x: 2266,
  y: 742,
};

// —— 演示序列（组会分享 · 3 帧）与全览边界

export const SLIDES: BoardRect[] = [
  { x: FRAMES.research.x, y: FRAMES.research.y - 46, width: FRAMES.research.width, height: FRAMES.research.height + 46 },
  { x: FRAMES.arch.x, y: FRAMES.arch.y - 46, width: FRAMES.arch.width, height: FRAMES.arch.height + 46 },
  { x: 1090, y: -64, width: 1020, height: 526 },
];

export const BOARD_BOUNDS: BoardRect = { x: -56, y: -70, width: 2516, height: 1080 };

// —— 多页白板第 2 页「架构推导」：独立画布内容（WMT14 训练流程 + 消融实验卡片 + 贴纸 + 火柴人）

export const ARCH_PAGE = {
  frame: { id: "arch-page-frame", name: "WMT14 翻译训练与消融实验", x: 60, y: 60, width: 1160, height: 640 },
  nodes: [
    { id: "ap-0", label: "BPE 分词 37k", tag: 1, x: 112, y: 148, width: 168, height: 74 },
    { id: "ap-1", label: "6 层编码 ×8 头", tag: 2, x: 336, y: 148, width: 184, height: 74 },
    { id: "ap-2", label: "Warmup 4000步", tag: 4, x: 576, y: 148, width: 176, height: 74 },
    { id: "ap-3", label: "Label Smoothing", tag: 3, x: 808, y: 148, width: 176, height: 74 },
    { id: "ap-4", label: "BLEU 28.4", tag: 1, x: 1040, y: 148, width: 136, height: 74 },
  ] as ArchNode[],
  docs: [
    {
      id: "ap-doc-opt",
      kind: "card",
      tags: ["优化器"],
      heading: "Adam 优化与学习率预热",
      body: ["$\\beta_1=0.9,\\ \\beta_2=0.98$；前 4000 步线性升温，随后按步数平方根倒数衰减，稳住深层梯度。"],
      why: "",
      updated: "今天",
      x: 112,
      y: 336,
      width: 300,
      height: 224,
    },
    {
      id: "ap-doc-head",
      kind: "card",
      tags: ["消融实验"],
      heading: "多头数 h 的消融对比",
      body: ["单头 BLEU 掉 0.9；h=8 兼顾多子空间表征与吞吐；过多（h=32）单头维度太窄反降质。"],
      why: "",
      updated: "昨天",
      x: 472,
      y: 336,
      width: 310,
      height: 224,
    },
    {
      id: "ap-doc-cost",
      kind: "article",
      tags: [],
      title: "训练成本对比（WMT14）",
      body: ["8 × P100 仅训 3.5 天达 28.4 BLEU，算力消耗不到此前 SOTA 集成模型的 1/4。"],
      why: "",
      updated: "3天前",
      cover: 1,
      x: 842,
      y: 336,
      width: 334,
      height: 224,
    },
  ] as ComposeDoc[],
  tags: [
    { id: "ap-tag-sota", shape: "pill", text: "BLEU +2.0 SOTA", tint: "1", rotation: -4, x: 996, y: 84 },
    { id: "ap-tag-hp", shape: "tape", text: "关键超参", tint: "4", rotation: 3, x: 486, y: 266 },
  ] as readonly TagStickerSpec[],
  stick: { x: 1068, y: 574, pose: "cheer" as const },
};

export const WHITEBOARD_GLYPHS = [
  WB.title,
  WB.sequence,
  ...WB.pages.map(p => p.name),
  PAPER_PDF.title,
  PAPER_PDF.sourceFooter,
  PAPER_PDF.section,
  PAPER_PDF.caption,
  VIDEO_CARD.title,
  VIDEO_CARD.shortTitle,
  VIDEO_CARD.status,
  VIDEO_CARD.transcriptMeta,
  ...VIDEO_CARD.transcript.flatMap(t => [t.speaker, t.text]),
  VIDEO_CARD.noteTitle,
  VIDEO_CARD.noteQuote,
  VIDEO_CARD.noteBody,
  ...Object.values(DOCS).flatMap(d => [d.heading ?? "", d.title ?? "", ...d.body, d.updated]),
  INSERT_QUERY,
  ...INSERT_ROWS.flatMap(r => [r.title, r.kind, r.meta]),
  ...RELATED.map(r => r.reason),
  CONTENT_BOX.heading,
  ...CONTENT_BOX.tableHeaders,
  ...CONTENT_BOX.tableRows.flat(),
  ...CONTENT_BOX.slashItems.flatMap(s => [s.label, s.hint]),
  ...Object.values(FRAMES).map(f => f.name),
  ...ENCODER_NODES.map(n => n.label),
  OBSTACLE_CARD.label,
  ...DECODER_NODES.map(n => n.label),
  MIND_TREE.root,
  ...MIND_TREE.branches.flatMap(b => [b.text, ...b.children]),
  ...LAYOUT_OPTIONS.map(o => o.label),
  SUMMARY.text,
  BOUNDARY.title,
  MIND_RELATION.label,
  FIND_QUERY,
  ASK_BOARD.prompt,
  ...ASK_BOARD.answer,
  ...TAG_STICKERS.map(t => t.text),
  ARCH_PAGE.frame.name,
  ...ARCH_PAGE.nodes.map(n => n.label),
  ...ARCH_PAGE.docs.flatMap(d => [d.heading ?? "", d.title ?? "", ...d.body, ...d.tags, d.updated]),
  ...ARCH_PAGE.tags.map(t => t.text),
  "按住高亮直接拖进白板区域截图返回第页在页面中打开已定位",
  "打开视频笔记转录笔记输入内容或键入插入公式表格视频样式字号标准大特大适应高度创建为卡片文章项目文档已创建卡片",
  "线型正交线流动动画重置自动路由搜索当前窗口无结果区分大小写扩展工具标签来自人物火柴人所有页新建页普通手绘自然演示序列",
].join("");

/** 手绘字体要用到的字：切手绘后画框、导图、流程、贴纸、名签与联系线都换小赖 SC */
export const WHITEBOARD_HAND_TEXT = [
  ...Object.values(FRAMES).map(f => f.name),
  ...ENCODER_NODES.map(n => n.label),
  OBSTACLE_CARD.label,
  ...DECODER_NODES.map(n => n.label),
  MIND_TREE.root,
  ...MIND_TREE.branches.flatMap(b => [b.text, ...b.children]),
  SUMMARY.text,
  BOUNDARY.title,
  MIND_RELATION.label,
  ...TAG_STICKERS.map(t => t.text),
  ARCH_PAGE.frame.name,
  ...ARCH_PAGE.nodes.map(n => n.label),
  ...ARCH_PAGE.tags.map(t => t.text),
].join("");
