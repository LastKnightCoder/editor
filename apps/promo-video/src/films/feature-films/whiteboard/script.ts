/**
 * 白板宣传版的脚本：时间轴按配乐 Cat Walk 的小节排（整首不剪），段落切换卡小节线，关键动作（放下、连上、长出节点、换姿势、换画风）卡拍。
 * 分镜与小节表见 docs/白板宣传版-分镜.md。纯 TS：回放时间轴、音效导出都读它，不要引用 React 或 remotion。
 */
import { ASK_BOARD, EXCERPT, FRAMES, INSERT_QUERY, MIND_KEYS, WB } from "../../../mock/whiteboard.ts";
import { mark, type Step } from "../shared/run.ts";
import type { Card, Chapter, EndingAt, View } from "../shared/timeline.ts";
import { cameraPath, FULL } from "../shared/views.ts";
import { beatGrid, onBeat } from "../shared/beats.ts";

export const WB_BEATS = beatGrid();
const { bar, beat } = WB_BEATS;
/** 第 n 小节（可带小数，.25 一拍）在影片里的帧号 */
const at = (n: number) => beat(Math.round(n * 4));

/**
 * 机位（窗口 1760×990）：白板自己在画布里平移缩放（scenes.tsx 的 BOARD_VIEWS），窗口镜头只在要看清面板时推近。
 * 特写里底部 120px 留给模块标签。
 */
const V = {
  /** 「放入文档」面板：光标落点在画布左上 */
  insert: { x: 650, y: 460, zoom: 1.35 },
  /** 素材架：画布左侧的列表和《心流》要放下的空处（「先改环境」右边） */
  shelf: { x: 980, y: 400, zoom: 1.08 },
  /** 展开阅读的 PDF（画布正中） */
  reader: { x: 1330, y: 460, zoom: 1.25 },
  /** AI 对话停靠在右侧：画布右半与对话栏；输入框（窗口 y≈880–960）要整个落在底部模块标签上面 */
  ai: { x: 1250, y: 625, zoom: 1.15 },
  /** 扩展工具菜单与火柴人的姿势面板（工具栏右端下方） */
  pose: { x: 1180, y: 400, zoom: 1.3 },
  /** 属性条里换姿势：人物和它上方的姿势面板 */
  attr: { x: 640, y: 480, zoom: 1.25 },
} satisfies Record<string, View>;

export const WB_INTRO: Card = { text: "资料都在，思路在哪？", sub: "Tau · 白板", accent: [7, 9] };
export const WB_INTRO_AT = { at: 6, out: bar(7) + 10 };
export const WB_WINDOW_FROM = bar(7) - 30;
export const WB_ENDING = { line: "免费下载，不用注册", url: "taunote.app" };
/** 片尾：第 55 小节停拍时退出放映、全览，字标落在第 56 小节第一拍，片子停在第 60 小节 */
export const WB_ENDING_AT: EndingAt = { at: bar(56) - 30, length: bar(60) - bar(56) + 30 };

const CARDS: Record<string, Card> = {
  see: { text: "摊开了，关系就看见了。", sub: "卡片、PDF、摘录，放在一张画布上", accent: [4, 10] },
  talk: { text: "画完，就能讲。", sub: "选好几帧，这块白板直接放映", accent: [0, 2] },
};

/** 宣言入场早于停拍 8 帧（虚化先起），在第 to 小节第一拍散开 */
const cardSpan = (from: number, to: number) => ({ at: bar(from) - 8, cardLength: bar(to) - (bar(from) - 8) });

/** 底部模块标签：进场晚于段首，退场早于段尾 */
export const WB_TAGS = [
  { module: "摊开资料", feature: "卡片、PDF 放上来，还能长出相关的那几篇", from: 7.5, to: 14.75 },
  { module: "摘录", feature: "在白板上读 PDF，划一句放成卡片", from: 15.25, to: 17.25 },
  { module: "连线与画框", feature: "箭头连起关系，画框分出区域", from: 17.5, to: 22.75 },
  { module: "思维导图", feature: "键盘一路长出分支，换布局先预览", from: 24.5, to: 31.25 },
  { module: "AI 画图", feature: "说一句，AI 直接改导图、画流程", from: 31.75, to: 36.25 },
  { module: "火柴人", feature: "火柴人插件：放个小人，把情绪和动作画出来", from: 36.5, to: 44.25 },
  { module: "手绘风格", feature: "一键换成手绘线条和手写字体", from: 44.5, to: 45 },
  { module: "演示", feature: "选好几帧，这块白板直接拿来讲", from: 47.5, to: 54.75 },
].map(tag => ({ module: tag.module, feature: tag.feature, at: at(tag.from), out: at(tag.to) }));

const shotsWith =
  (start: View, stops: (at: (name: string) => number) => [number, View][], move = 44) =>
  (timing: Parameters<NonNullable<Chapter["shots"]>>[0]) =>
    cameraPath(
      start,
      stops(name => mark(timing.replay, name)),
      move
    );

/** 在第 n 小节点一下（关键那一刻卡拍） */
const clickAt = (n: number, hit: string, as = hit): Step[] => onBeat(at(n), { click: hit, as });
const dragAt = (n: number, hit: string, as = hit): Step[] => onBeat(at(n), { drag: hit, as });

export const WB_CHAPTERS: Chapter[] = [
  /**
   * 轻鼓（第 7–14 小节）：`/` 打开「放入文档」→ 搜「专注」→ ⌘↵ 勾三张 → ↵ 一起放下，一拍落一张 →
   * 素材架把《心流》拖到「先改环境」上 → 选中「注意力残留」按 R，三张虚框建议一拍浮一张 → 点两张
   */
  {
    id: "spread",
    shots: shotsWith(FULL, at => [
      [at("slash") - 10, V.insert],
      [at("insert") + 6, FULL],
      [at("shelf:open") + 4, V.shelf],
      [at("shelf:close") - 10, FULL],
    ]),
    steps: [
      ...onBeat(at(7.25), { hover: "spot:insert", as: "aim", hold: 6 }),
      ...onBeat(at(7.5), { keys: "/", as: "slash", sound: "key", after: 8 }),
      { type: INSERT_QUERY, input: "insert" },
      // 三次 ⌘↵ 勾选、中间 ↓ 换行：最后一下 ↵ 落在第 8 小节第四拍
      ...onBeat(at(8.75), { keys: "⌘↵↓⌘↵↓⌘↵", as: "picks", sound: "key", after: 8 }),
      ...onBeat(at(9), { keys: "↵", as: "insert", after: 20 }),
      ...clickAt(10.25, "shelf-toggle", "shelf:open"),
      ...dragAt(11, "shelf", "shelf:drag"),
      ...clickAt(12, "shelf-toggle", "shelf:close"),
      ...clickAt(12.5, "doc:residue", "select:residue"),
      ...onBeat(at(13), { keys: "R", as: "related", after: 10 }),
      ...clickAt(13.75, "ghost:single", "pick:single"),
      ...clickAt(14.25, "ghost:reading", "pick:reading"),
      { at: at(14.25) + 20 },
    ],
  },
  /** 爆发（第 15–17 小节）：点开《心流》在白板上读 → 划一句 →「放到白板」→ 收起，摘录卡落在 PDF 旁边，虚线连回去 */
  {
    id: "excerpt",
    at: at(14.25) + 20,
    shots: shotsWith(FULL, at => [
      [at("pdf:open") + 6, V.reader],
      [at("pdf:close") + 4, FULL],
    ]),
    steps: [...clickAt(15, "pdf", "pdf:open"), ...dragAt(15.75, "quote", "quote"), ...clickAt(16.75, "to-board"), ...clickAt(17.25, "reader-close", "pdf:close"), { at: at(17.25) + 16 }],
  },
  /** 爆发后半（第 17–22 小节）：拉两条箭头 → 画框「为什么难」「怎么练」→ 把摘录卡拖进「怎么练」，画框高亮、松手归入 */
  {
    id: "organize",
    at: at(17.25) + 16,
    steps: [
      ...dragAt(17.75, "link:notify"),
      ...clickAt(18.75, "tool:frame", "frame:tool1"),
      ...dragAt(19.25, "frame:why"),
      ...clickAt(20.25, "frame-title:why", "title:why"),
      { type: FRAMES.why.name, input: "frame:why", pace: 0.7 },
      ...clickAt(21, "tool:frame", "frame:tool2"),
      ...dragAt(21.5, "frame:how"),
      ...clickAt(22.5, "frame-title:how", "title:how"),
      { type: FRAMES.how.name, input: "frame:how", pace: 0.7 },
      { at: bar(23) - 8 },
    ],
  },
  /**
   * 停一拍（第 23 小节）宣言 → 高潮后半（第 24–31 小节）：画布滑到右边空处 →「思维导图」→ 点下「深度工作」→ 一拍一键长出十个节点 →
   * 点选三个练习节点 ⌘⇧S 加概要 → 选中中心主题「布局」→ 悬停预览组织结构图 → 点回「思维导图」
   */
  {
    id: "mind",
    ...cardSpan(23, 24),
    card: CARDS.see,
    steps: [
      ...clickAt(24.25, "tool:mind", "mind:tool"),
      ...clickAt(24.75, "spot:root", "root"),
      ...MIND_KEYS.flatMap((k, i) => onBeat(at(25 + i * 0.25), { keys: k.key, as: `key:${k.node}`, after: 0 })),
      ...clickAt(27.75, "node:b1-0", "pick:0"),
      ...clickAt(28.25, "node:b1-1", "pick:1"),
      ...clickAt(28.75, "node:b1-2", "pick:2"),
      ...onBeat(at(29.25), { keys: "⌘⇧S", as: "summary", after: 10 }),
      ...clickAt(29.75, "node:root", "select:root"),
      ...clickAt(30.25, "attr:layout", "layout:open"),
      ...onBeat(at(30.75), { hover: "layout:org", as: "layout:preview", hold: 10 }),
      ...clickAt(31.25, "layout:mindmap", "layout:keep"),
      { at: at(31.25) + 14 },
    ],
  },
  /** 回落前半（第 31–36 小节）：「AI 对话」停靠到右栏 → 一句话 → 工具行读导图、改导图、画形状 →「行动计划」外框描出来，流程三步一拍一个，箭头连上 → 收起对话 */
  {
    id: "ai",
    at: at(31.25) + 14,
    shots: shotsWith(FULL, at => [
      [at("ai:focus") - 10, V.ai],
      [at("ai:send") + 30, FULL],
    ]),
    steps: [
      ...clickAt(31.75, "assist", "ai:open"),
      ...clickAt(32.25, "assist-input", "ai:focus"),
      { type: ASK_BOARD.prompt, input: "ai", pace: 0.35 },
      ...clickAt(34, "send", "ai:send"),
      { at: at(34.75) },
      { mark: "boundary" },
      { at: at(35.25) },
      { mark: "flow" },
      ...clickAt(36.25, "assist", "ai:close"),
      { at: at(36.25) + 14 },
    ],
  },
  /**
   * 回落后半（第 36–44 小节）：「扩展工具」→「人物」→ 选「加班」→ 点在「常见阻碍」旁 → 属性栏「姿态」换成抓狂、灵感 →
   * 拖到流程起点 → 换「走路」→ 沿流程拖到终点 → 换「达成」→ 画风切「手绘」，整页一起变
   */
  {
    id: "stick",
    at: at(36.25) + 14,
    shots: shotsWith(FULL, at => [
      [at("ext:open") - 10, V.pose],
      [at("stick:place") - 40, FULL],
      [at("pose:open1") - 6, V.attr],
      [at("stick:move") - 30, FULL],
    ]),
    steps: [
      ...clickAt(36.75, "tool:ext", "ext:open"),
      ...clickAt(37.25, "ext:person", "person"),
      ...clickAt(37.75, "pose-tab:work", "tab:work"),
      ...clickAt(38.25, "pose:overtime", "pose:pick"),
      ...clickAt(38.75, "spot:stick", "stick:place"),
      ...clickAt(39.25, "attr:pose", "pose:open1"),
      ...clickAt(39.75, "pose-tab:mood", "tab:mood"),
      ...clickAt(40.25, "pose:frantic", "pose:frantic"),
      ...clickAt(40.75, "pose:idea", "pose:idea"),
      ...dragAt(41.25, "stick-move", "stick:move"),
      ...clickAt(42.25, "attr:pose", "pose:open2"),
      ...clickAt(42.75, "pose-tab:work", "tab:work2"),
      ...clickAt(43.25, "pose:flag", "pose:flag"),
      ...clickAt(43.75, "sketch-btn", "sketch:menu"),
      ...clickAt(44.25, "sketch:hand", "sketch"),
      { at: bar(45) - 8 },
    ],
  },
  /**
   * 回落末尾（第 45–46 小节）宣言 → 再爆发（第 47–54 小节）：「演示」→「新建演示序列」→ 选画框、添加帧 ×2 → 框选流程、添加帧 →
   * 起名「读书会分享」→「保存」→ 再点「演示」选序列 → 全屏放映 → → 翻帧 → 激光笔 → 翻到流程终点举旗的小人
   */
  {
    id: "present",
    ...cardSpan(45, 47),
    card: CARDS.talk,
    steps: [
      ...clickAt(47.25, "present-btn", "present:menu"),
      ...clickAt(47.75, "present:new", "present:new"),
      ...clickAt(48.25, "frame-title:why", "sel:why"),
      ...clickAt(48.75, "add-frame", "add:0"),
      ...clickAt(49.25, "frame-title:how", "sel:how"),
      ...clickAt(49.75, "add-frame", "add:1"),
      ...dragAt(50.25, "marquee", "sel:flow"),
      ...clickAt(51.25, "add-frame", "add:2"),
      ...clickAt(51.75, "seq-name", "name"),
      { type: WB.sequence, input: "seq", pace: 0.6 },
      ...clickAt(52.5, "seq-save", "save"),
      ...clickAt(53, "present-btn", "present:menu2"),
      ...clickAt(53.5, "seq:0", "play"),
      ...onBeat(at(54), { keys: "→", as: "next:1", after: 0 }),
      ...clickAt(54.5, "laser", "laser"),
      ...onBeat(at(55), { keys: "→", as: "next:2", after: 0 }),
      { at: at(55) + 4 },
    ],
  },
  /** 停拍（第 55 小节）：退出放映 → Z 全览，镜头看完整块白板 */
  {
    id: "outro",
    at: at(55) + 4,
    steps: [...onBeat(at(55.25), { keys: "⎋", as: "exit", after: 0 }), ...onBeat(at(55.5), { keys: "Z", as: "overview", after: 0 }), { at: bar(56) - 30 }],
  },
];

export const WB_GLYPHS = Object.values(CARDS)
  .map(card => card.text + (card.sub ?? ""))
  .concat(
    WB_TAGS.map(tag => tag.module + tag.feature),
    [WB_INTRO.text, WB_INTRO.sub ?? "", EXCERPT.quote]
  )
  .join("");
