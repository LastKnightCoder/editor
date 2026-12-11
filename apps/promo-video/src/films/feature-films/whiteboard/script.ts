/**
 * 白板宣传片 v2 脚本（方向 A：Transformer 精读与推导 + 轻亮悬浮手绘花字 + 从容节奏）：
 * 不再硬卡 Cat Walk 节拍赶场，改按操作步骤与人眼停顿编排，每个爽点留足 1.5–2.8 秒停留；
 * 彻底移除底部模块标签，改用操作焦点旁的轻亮版 CalloutTag（variant="airy"）。
 * 纯 TS：回放时间轴与音效导出都读它，不要引用 React 或 remotion。
 */
import { ASK_BOARD, CONTENT_BOX, FIND_QUERY, INSERT_QUERY } from "../../../mock/whiteboard.ts";
import { mark } from "../shared/run.ts";
import type { Card, Chapter, View } from "../shared/timeline.ts";
import { cameraPath, FULL } from "../shared/views.ts";

/** 窗口级镜头机位（1760×990）：保持边沿舒展，让轻亮花字完整入画 */
const V = {
  hook: { x: 860, y: 470, zoom: 1.14 },
  pdfFocus: { x: 840, y: 485, zoom: 1.04 },
  vdrawer: { x: 1020, y: 495, zoom: 1.04 },
  insert: { x: 760, y: 470, zoom: 1.08 },
  contentFocus: { x: 860, y: 495, zoom: 1.04 },
  ai: { x: 1030, y: 495, zoom: 1.02 },
  findFocus: { x: 960, y: 460, zoom: 1.05 },
  extFocus: { x: 1020, y: 430, zoom: 1.08 },
} satisfies Record<string, View>;

export const WB_INTRO: Card = { text: "这不止是一块白板。", sub: "Tau · 无限知识画布", accent: [5, 9] };
export const WB_ENDING = { line: "免费下载 · 本地优先 · 不用注册", url: "taunote.app" };

const CARDS: Record<string, Card> = {
  sources: { text: "PDF、网课、笔记，全摊开。", sub: "高亮直拖白板 · 原地回跳 · B 站视频笔记 · 按 R 长出相关", accent: [10, 13] },
  contentBox: { text: "每张卡，都是完整编辑器。", sub: "数学公式 · 表格 · 4 种外观 · 字号调节 · 一键沉淀为卡片", accent: [6, 11] },
  craft: { text: "画图、连线，全按直觉来。", sub: "等距排布 · 正交自动避障 · 流动动画 · 思维导图 · ⌘F 查找", accent: [6, 11] },
  ai: { text: "说一句，AI陪你一起画。", sub: "读懂当前白板 · 自动加外框、补全架构流程", accent: [4, 11] },
  present: { text: "画完，直接当PPT讲。", sub: "倾斜标签 · 灵感小人 · 一键手绘风 · 多页 · 激光笔放映", accent: [3, 10] },
};

/** 轻亮单行大花字文案（5–10 字，紧贴操作与结果焦点；统一导出做字形预载） */
export const WB_CALLOUT_COPY = {
  pdfDrop: "按住高亮，**直接拖进白板**",
  pdfJump: "点页码，**一秒跳回原文**",
  videoDrawer: "B 站网课，**画布上直接记笔记**",
  related: "按 R **自动长出相关笔记**",
  contentSlash: "框里打 /，**插入公式与表格**",
  contentStyle: "**4 种外观** · 自由调字号",
  contentSave: "右键**一键沉淀为卡片**",
  dupGap: "⌘D **等距连续排布**",
  copyStyle: "⌘⌥C/V **一键刷统一样式**",
  orthoAvoid: "正交线**自动绕开障碍**",
  orthoFlow: "微调拐点 · 开启**流动动画**",
  mindLayout: "键盘速绘 · **多布局悬停预览**",
  canvasFind: "⌘F **折叠分支也能秒找到**",
  aiAsk: "说一句话，**AI 直接动手画**",
  aiDone: "加外框 · **自动补全 Decoder**",
  tagStick: "倾斜标签 + 小人，**随手标重点**",
  sketchMode: "一键切换**手绘风 + 手写体**",
  multiPage: "**多页白板**，装下整套资料",
  presentStart: "不用做 PPT，**画完直接讲**",
  presentLaser: "自带**激光笔**，边指边讲",
} as const;

const shotsWith =
  (start: View, stops: (at: (name: string) => number) => [number, View][], move = 48) =>
  (timing: Parameters<NonNullable<Chapter["shots"]>>[0]) =>
    cameraPath(
      start,
      stops(name => mark(timing.replay, name)),
      move
    );

export const WB_CHAPTERS: Chapter[] = [
  /** 0. 成品王炸开场：已完成的手绘风 Transformer 活白板特写缓缓拉开 */
  {
    id: "teaser",
    shots: timing => cameraPath(V.hook, [[timing.replay.start + 150, FULL]], 88),
    steps: [{ wait: 255 }],
  },
  /**
   * 1. 活资料互通：PDF 宽分屏直接按住高亮与图表框拖进右侧白板 → 点页码原地跳回左页 → 点「在页面中打开」展开全屏白板 →
   *    右键 B 站精讲视频打开 420px 视频笔记抽屉 → `/` 放旧卡片 → 按 R 长出相关建议并点选两张自动连线
   */
  {
    id: "sources",
    card: CARDS.sources,
    shots: shotsWith(FULL, at => [
      [at("hl:drag") + 4, V.pdfFocus],
      [at("dock:open") + 8, FULL],
      [at("vdrawer:open") + 8, V.vdrawer],
      [at("vdrawer:close") + 8, FULL],
      [at("slash") + 4, V.insert],
      [at("insert") + 8, FULL],
    ]),
    steps: [
      { wait: 22 },
      { drag: "pdf-hl", as: "hl:drag" },
      { sfx: "pop" },
      { wait: 28 },
      { drag: "pdf-area", as: "area:drag" },
      { sfx: "pop" },
      { wait: 88 },
      { click: "excerpt-source", as: "jump:pdf" },
      { sfx: "pop" },
      { wait: 112 },
      { click: "dock-open-page", as: "dock:open" },
      { wait: 48 },
      { click: "video-note-btn", as: "vmenu:open" },
      { wait: 34 },
      { click: "ctx:open-video-note", as: "vdrawer:open" },
      { wait: 135 },
      { click: "vdrawer-close", as: "vdrawer:close" },
      { wait: 34 },
      { keys: "/", as: "slash", sound: "key", after: 10 },
      { type: INSERT_QUERY, input: "insert", pace: 0.45 },
      { wait: 22 },
      { keys: "↵", as: "insert", after: 20 },
      { sfx: "pop" },
      { wait: 36 },
      { click: "doc:scale", as: "sel:scale" },
      { wait: 16 },
      { keys: "R", as: "related", after: 14 },
      { wait: 42 },
      { click: "ghost:softmax", as: "pick:softmax" },
      { sfx: "pop" },
      { wait: 24 },
      { click: "ghost:rnn", as: "pick:rnn" },
      { sfx: "pop" },
      { wait: 90 },
    ],
  },
  /**
   * 2. 富文本内容框：按 T / 双击新建内容框 → 输入标题 → `/` 插入 KaTeX 公式与对比表 →
   *    浮动条切换 4 种外观 + 调节相对字号 → 右键「创建为 › 卡片」一键沉淀回知识库
   */
  {
    id: "contentBox",
    card: CARDS.contentBox,
    shots: shotsWith(FULL, at => [
      [at("box:create") + 6, V.contentFocus],
      [at("as:card") + 20, FULL],
    ]),
    steps: [
      { wait: 24 },
      { keys: "T", as: "tool:t", sound: "key", after: 10 },
      { click: "spot:newbox", as: "box:create" },
      { wait: 24 },
      { type: CONTENT_BOX.heading, input: "cbox-title", pace: 0.32 },
      { wait: 18 },
      { keys: "/", as: "cslash:open", sound: "key", after: 12 },
      { wait: 24 },
      { click: "cslash:math", as: "cbox:formula" },
      { sfx: "pop" },
      { wait: 56 },
      { keys: "/", as: "cslash:open2", sound: "key", after: 10 },
      { wait: 18 },
      { click: "cslash:table", as: "cbox:table" },
      { sfx: "pop" },
      { wait: 75 },
      { click: "cattr:style", as: "cstyle:open" },
      { wait: 28 },
      { click: "cstyle:band:2", as: "style:band" },
      { wait: 38 },
      { click: "cstyle:tinted:2", as: "style:tinted" },
      { wait: 38 },
      { click: "cstyle:none", as: "style:none" },
      { wait: 34 },
      { click: "cstyle:band:2", as: "style:band2" },
      { wait: 32 },
      { click: "cattr:font", as: "cfont:open" },
      { wait: 24 },
      { click: "fscale:135", as: "font:135" },
      { wait: 66 },
      { click: "fscale:100", as: "font:100" },
      { wait: 30 },
      { click: "cbox-menu", as: "cctx:open" },
      { hover: "ctx:create-as", as: "cctx:sub", hold: 24 },
      { click: "ctx:as-card", as: "as:card" },
      { sfx: "pop" },
      { wait: 100 },
    ],
  },
  /**
   * 3. 丝滑画图与查找：⌘D 等距连续复制（亮出 48 测距线）+ ⌘⌥C/V 刷样式 →
   *    拖注释卡挡路触发正交线 A* 自动避障 → 拖胶囊手柄微调拐点 → 开流动动画 →
   *    键盘速绘导图 + ⌘⇧S 概要 + ⌘L 联系线 + 悬停布局预览 → 折叠后 ⌘F 搜 Warmup 自动展开高亮
   */
  {
    id: "craft",
    card: CARDS.craft,
    shots: shotsWith(FULL, at => [
      [at("find:open") + 6, V.findFocus],
      [at("find:hit") + 90, FULL],
    ]),
    steps: [
      { wait: 24 },
      { keys: "⌘D", as: "dup:2", after: 18 },
      { sfx: "pop" },
      { wait: 38 },
      { keys: "⌘D", as: "dup:3", after: 18 },
      { sfx: "pop" },
      { wait: 74 },
      { keys: "⌘⌥C", as: "style:copy", after: 14 },
      { click: "arch:enc-3", as: "sel:enc3" },
      { keys: "⌘⌥V", as: "style:paste", after: 18 },
      { sfx: "pop" },
      { wait: 64 },
      { mark: "ortho:show", hold: 46 },
      { drag: "obstacle", as: "obs:drag" },
      { sfx: "pop" },
      { wait: 92 },
      { click: "ortho-skip", as: "ortho:sel" },
      { wait: 26 },
      { drag: "bend", as: "ortho:bend" },
      { wait: 28 },
      { click: "aattr:flow", as: "ortho:flow" },
      { sfx: "pop" },
      { wait: 112 },
      { mark: "pan:mind", hold: 48 },
      { keys: "⇥", as: "mind:grow1", after: 10 },
      { sfx: "pop" },
      { wait: 26 },
      { keys: "↵", as: "mind:grow2", after: 10 },
      { sfx: "pop" },
      { wait: 34 },
      { keys: "⌘⇧S", as: "mind:summary", after: 14 },
      { sfx: "pop" },
      { wait: 36 },
      { keys: "⌘L", as: "mind:rel", after: 14 },
      { sfx: "pop" },
      { wait: 48 },
      { click: "attr:layout", as: "layout:open" },
      { hover: "layout:org", as: "layout:preview", hold: 78 },
      { click: "layout:mindmap", as: "layout:keep" },
      { wait: 28 },
      { mark: "mind:collapse", hold: 38 },
      { keys: "⌘F", as: "find:open", after: 14 },
      { type: FIND_QUERY, input: "find", pace: 0.45 },
      { wait: 16 },
      { mark: "find:hit" },
      { sfx: "pop" },
      { wait: 120 },
    ],
  },
  /** 4. AI 协同画图：⌘J 打开右侧停靠对话栏，一句话给导图加外框并在右侧补全 Decoder 三步 */
  {
    id: "ai",
    card: CARDS.ai,
    shots: shotsWith(FULL, at => [
      [at("ai:open") + 8, V.ai],
      [at("ai:close") + 8, FULL],
    ]),
    steps: [
      { wait: 22 },
      { keys: "⌘J", as: "ai:open", after: 24 },
      { click: "assist-input", as: "ai:focus" },
      { type: ASK_BOARD.prompt, input: "ai", pace: 0.25 },
      { wait: 20 },
      { click: "send", as: "ai:send" },
      { wait: 44 },
      { mark: "ai:boundary" },
      { sfx: "pop" },
      { wait: 56 },
      { mark: "ai:decoder" },
      { sfx: "pop" },
      { wait: 112 },
      { click: "assist", as: "ai:close" },
      { wait: 34 },
    ],
  },
  /**
   * 5. 贴纸、一键手绘、多页与直接放映：扩展工具贴两张倾斜胶带/吊牌标签 + 1 个灵感火柴人 →
   *    一键切换「手绘 · 自然」（停足 2.8 秒！）→ 多页页签轻切一瞥 → 直接点「组会分享」全屏运镜 3 帧 + 激光笔
   */
  {
    id: "present",
    card: CARDS.present,
    shots: shotsWith(FULL, at => [
      [at("ext:open") + 4, V.extFocus],
      [at("tag:1") + 4, FULL],
    ]),
    steps: [
      { wait: 22 },
      { click: "tool:ext", as: "ext:open" },
      { wait: 34 },
      { click: "ext:tag", as: "tag:pick" },
      { wait: 18 },
      { click: "spot:tag1", as: "tag:1" },
      { sfx: "pop" },
      { wait: 26 },
      { click: "spot:tag2", as: "tag:2" },
      { sfx: "pop" },
      { wait: 26 },
      { mark: "stick:drop" },
      { sfx: "pop" },
      { wait: 76 },
      { click: "sketch-btn", as: "sketch:menu" },
      { wait: 28 },
      { click: "sketch:hand", as: "sketch:on" },
      { sfx: "pop" },
      { wait: 168 },
      { click: "sheet:arch", as: "sheet:switch" },
      { wait: 52 },
      { click: "sheet:study", as: "sheet:back" },
      { wait: 30 },
      { click: "present-btn", as: "present:menu" },
      { wait: 28 },
      { click: "seq:0", as: "present:play" },
      { wait: 100 },
      { keys: "→", as: "slide:2", after: 28 },
      { click: "laser", as: "laser:on" },
      { wait: 120 },
      { keys: "→", as: "slide:3", after: 20 },
      { wait: 92 },
    ],
  },
  /** 6. 全览与收尾：Esc 退出放映 → Z 全览整张手绘 Transformer 白板 → 片尾字标 */
  {
    id: "outro",
    view: FULL,
    steps: [{ keys: "⎋", as: "exit", after: 18 }, { keys: "Z", as: "overview", after: 18 }, { wait: 145 }],
  },
];

const calloutText = Object.values(WB_CALLOUT_COPY).join("");

export const WB_GLYPHS = Object.values(CARDS)
  .map(card => card.text + (card.sub ?? ""))
  .concat([WB_INTRO.text, WB_INTRO.sub ?? "", WB_ENDING.line, calloutText])
  .join("");
