/**
 * 数据库宣传片脚本（悬浮单行大花字 + 从容节奏）：
 * 每一步留足 1.5–2.5 秒观看时间（尤其放慢多选逐行勾选与结果停留），批注精简为 5–10 字单行大花字，
 * 直接出现在操作和结果的旁边，零卡片框、零提前剧透。
 * 纯 TS：回放时间轴与音效导出都读它，不要引用 React 或 remotion。
 */
import { AI_ASSIST, AI_FORMULA, FRESH_CARD, GLOBAL_SEARCH } from "../../../mock/database.ts";
import { mark } from "../shared/run.ts";
import type { Card, Chapter, View } from "../shared/timeline.ts";
import { cameraPath, FULL } from "../shared/views.ts";

/** 机位（窗口 1760×990）：不过度裁切边缘，让操作旁的大花字始终完整入画 */
const V = {
  hook: { x: 860, y: 390, zoom: 1.2 },
  dialog: { x: 880, y: 500, zoom: 1.03 },
  formula: { x: 880, y: 495, zoom: 1.02 },
  detail: { x: 880, y: 495, zoom: 1.02 },
  tableRight: { x: 1060, y: 400, zoom: 1.08 },
  contextCard: { x: 880, y: 300, zoom: 1.08 },
  assistRight: { x: 1040, y: 470, zoom: 1.02 },
  search: { x: 920, y: 360, zoom: 1.04 },
} satisfies Record<string, View>;

export const DB_INTRO: Card = { text: "把你的笔记，变成数据库。", sub: "Tau · 数据库", accent: [6, 11] };
export const DB_ENDING = { line: "免费下载，不用注册", url: "taunote.app" };

const CARDS: Record<string, Card> = {
  import: { text: "手头的表格，拖进来就能用。", sub: "自动识别列类型 · 填充、批改、分组与高亮", accent: [6, 12] },
  views: { text: "一份数据，换着角度看。", sub: "看板泳道 · 时间轴 · 画廊 · 日历 · 10 种图表", accent: [5, 10] },
  connect: { text: "几张表、一堆资料，怎么串起来？", sub: "跨表关联 · AI 公式 · 关联全库内容与脉络", accent: [9, 15] },
  assist: { text: "对话里，直接管数据库。", sub: "AI 写数据 · JavaScript 跨源实时查询", accent: [4, 10] },
  alive: { text: "表会跟着你的笔记一起长。", sub: "新笔记自动同步 · 嵌进文章 · ⌘K 全局直搜", accent: [4, 11] },
};

/** 极短单行大花字文案（5–10 字，0.3 秒一眼读完；统一导出给字形预载） */
export const CALLOUT_COPY = {
  drop: "拖入表格，**秒建库**",
  importDlg: "自动识别 **7 列类型**",
  fill: "下拉**自动填充**",
  checkRows: "逐行多选**批量处理**",
  batchApply: "一键**批量追加标签**",
  groupHl: "自动**组小计** · 逾期**标红**",
  kanban: "一拖**改状态**",
  timeline: "拖条排期 · 单日**里程碑**",
  gallery: "秒切**书架画廊**",
  calendar: "按周**排阅读日程**",
  chart: "点柱条**下钻明细**",
  relCreate: "新建**双向关联**连作者库",
  relation: "跨表算**均分与总数**",
  formulaAsk: "说一句话，**AI 写公式**",
  formulaPreview: "**芯片高亮** + 实时预览",
  formulaDone: "整列**进度条**自动算满",
  links: "挂上 **PDF · 白板 · 卡片**",
  context: "脉络里**一键跳回**数据库",
  aiAsk: "直接对 AI 说，**帮你管表**",
  aiWrite: "实时**写入 2 本新书**",
  aiBuildQuery: "AI 试跑建好 **JS 跨源查询**",
  aiQuery: "**JS 跨源**合并卡片与文章",
  cardNew: "平时照常**记一条读书卡片**",
  syncNew: "新笔记**自动同步进表**",
  articleBlock: "/查询 **代码+活表**嵌文章",
  searchHit: "**⌘K** 秒搜数据库记录",
  searchOpen: "直达行详情 · **正文定位**",
} as const;

const shotsWith =
  (start: View, stops: (at: (name: string) => number) => [number, View][], move = 52) =>
  (timing: Parameters<NonNullable<Chapter["shots"]>>[0]) =>
    cameraPath(
      start,
      stops(name => mark(timing.replay, name)),
      move
    );

export const DB_CHAPTERS: Chapter[] = [
  /** 片头成品：展示已建好的「阅读与学习库」全貌，宣言叠在上面缓缓拉开 */
  {
    id: "teaser",
    shots: timing => cameraPath(V.hook, [[timing.replay.start + 150, FULL]], 85),
    steps: [{ wait: 250 }],
  },
  /** 第一章：Excel 拖入秒建库 → 填充柄 → 慢节奏逐行勾选三行 → 批量改标签 → 分组算小计 → 条件高亮 */
  {
    id: "import",
    card: CARDS.import,
    shots: shotsWith(FULL, at => [
      [at("drop") + 52, V.dialog],
      [at("imported") + 10, FULL],
    ]),
    steps: [
      { wait: 35 },
      { drag: "drop-file", as: "drop" },
      { wait: 115 },
      { click: "import-confirm", as: "imported" },
      { wait: 65 },
      { drag: "fill", as: "fill" },
      { wait: 105 },
      { click: "check:design", as: "check:1" },
      { wait: 38 },
      { click: "check:pyramid", as: "check:2" },
      { wait: 38 },
      { click: "check:read", as: "check:3" },
      { wait: 52 },
      { click: "batch-edit", as: "batch:open" },
      { wait: 95 },
      { click: "batch-apply", as: "batch:done" },
      { wait: 95 },
      { click: "tool:group", as: "grouped" },
      { wait: 80 },
      { click: "tool:highlight", as: "highlighted" },
      { wait: 135 },
    ],
  },
  /** 第二章：六种视图切换（看板泳道拖拽 → 时间轴甘特图拖条 → 画廊 → 日历周视图 → 高冲击力图表点击下钻） */
  {
    id: "views",
    card: CARDS.views,
    view: FULL,
    steps: [
      { wait: 24 },
      { click: "tab:kanban", as: "view:kanban" },
      { wait: 60 },
      { drag: "kanban", as: "kanban:drag" },
      { wait: 105 },
      { click: "tab:timeline", as: "view:timeline" },
      { wait: 65 },
      { drag: "timeline", as: "timeline:drag" },
      { wait: 105 },
      { click: "tab:gallery", as: "view:gallery" },
      { wait: 115 },
      { click: "tab:calendar", as: "view:calendar" },
      { wait: 115 },
      { click: "tab:chart", as: "view:chart" },
      { wait: 85 },
      { click: "chart-bar:11月", as: "chart:drill" },
      { wait: 145 },
    ],
  },
  /** 第三章：跨表双向关联 + 叠开作者汇总 + AI 一句话公式 + 关联全库资料与脉络反查 */
  {
    id: "connect",
    card: CARDS.connect,
    shots: shotsWith(FULL, at => [
      [at("rel:open") + 8, V.dialog],
      [at("rel:save") + 8, FULL],
      [at("detail:open") + 8, V.detail],
      [at("detail:close") + 8, FULL],
      [at("formula:open") + 8, V.formula],
      [at("formula:save") + 8, FULL],
      [at("links:open") + 8, V.tableRight],
      [at("open:card") + 8, V.contextCard],
      [at("ctx:jump") + 8, V.detail],
      [at("ctx:close") + 8, FULL],
    ]),
    steps: [
      { wait: 22 },
      { click: "col-add", as: "col1:open" },
      { wait: 36 },
      { click: "inline-type:关联", as: "rel:open" },
      { wait: 75 },
      { click: "rel-save", as: "rel:save" },
      { wait: 50 },
      { click: "open-row:deep", as: "detail:open" },
      { wait: 52 },
      { click: "detail-author", as: "detail:author" },
      { wait: 140 },
      { click: "detail-close", as: "detail:close" },
      { wait: 35 },
      { click: "col-add", as: "col2:open" },
      { wait: 32 },
      { click: "inline-type:公式", as: "formula:open" },
      { wait: 36 },
      { click: "ai-input", as: "ai:focus" },
      { type: AI_FORMULA.prompt, input: "formula-ai", pace: 0.48 },
      { wait: 24 },
      { click: "ai-generate", as: "ai:gen" },
      { wait: 52 },
      { mark: "ai:filled" },
      { wait: 130 },
      { click: "formula-save", as: "formula:save" },
      { wait: 85 },
      { click: "cell:deep:links", as: "links:open" },
      { wait: 68 },
      { click: "pick-links-done", as: "links:save" },
      { wait: 105 },
      { click: "link:card-residue", as: "open:card" },
      { wait: 68 },
      { click: "context-toggle", as: "ctx:open" },
      { wait: 115 },
      { click: "context-usage:deep", as: "ctx:jump" },
      { wait: 105 },
      { click: "detail-close", as: "ctx:close" },
      { wait: 32 },
    ],
  },
  /** 第四章：⌘J 展开右侧 AI 对话栏，直接写入新书（左侧高亮 + 大花字指向）+ 用 JavaScript 建跨源实时查询 */
  {
    id: "assist",
    card: CARDS.assist,
    shots: shotsWith(FULL, at => [
      [at("assist:open") + 10, FULL],
      [at("tool2:done") + 10, V.assistRight],
      [at("open:query") + 10, FULL],
    ]),
    steps: [
      { wait: 24 },
      { keys: "⌘J", as: "assist:open", after: 26 },
      { click: "assist-input", as: "assist:focus" },
      { type: AI_ASSIST.prompt, input: "assist", pace: 0.28 },
      { wait: 24 },
      { click: "send", as: "assist:send" },
      { wait: 54 },
      { mark: "tool1:done" },
      { wait: 135 },
      { mark: "tool2:done" },
      { wait: 95 },
      { click: "tool-open-query", as: "open:query" },
      { wait: 155 },
    ],
  },
  /** 第五章：卡片库新建卡片 → 实时查询自动归队 → 复盘文章 /查询 嵌入代码与活表 → ⌘K 全局直搜行内正文 */
  {
    id: "alive",
    card: CARDS.alive,
    shots: shotsWith(FULL, at => [
      [at("card:new") + 8, V.dialog],
      [at("card:save") + 8, FULL],
      [at("search:open") + 8, V.search],
      [at("search:openRow") + 8, V.detail],
    ]),
    steps: [
      { wait: 24 },
      { click: "nav:cards", as: "nav:cards" },
      { wait: 65 },
      { click: "card-new", as: "card:new" },
      { wait: 36 },
      { click: "card-editor", as: "card:focus" },
      { type: FRESH_CARD.body, input: "card-body", pace: 0.28 },
      { wait: 26 },
      { click: "add-tag", as: "tag:open" },
      { wait: 26 },
      { click: `tag:${FRESH_CARD.tag}`, as: "tag:pick" },
      { wait: 26 },
      { click: "card-save", as: "card:save" },
      { wait: 68 },
      { click: "nav:databases", as: "reopen:query" },
      { wait: 48 },
      { mark: "arrive" },
      { wait: 135 },
      { click: "nav:articles", as: "open:article" },
      { wait: 52 },
      { keys: "/", as: "slash", after: 10 },
      { type: "查询", input: "slash", pace: 0.5 },
      { wait: 26 },
      { click: "slash:query", as: "insert:query" },
      { wait: 42 },
      { click: "source:卡片", as: "pick:cards" },
      { wait: 62 },
      { mark: "block:result" },
      { wait: 135 },
      { keys: "⌘K", as: "search:open", after: 18 },
      { type: GLOBAL_SEARCH.query, input: "search", pace: 0.48 },
      { wait: 115 },
      { keys: "↵", as: "search:openRow", after: 18 },
      { wait: 135 },
    ],
  },
];

const calloutText = Object.values(CALLOUT_COPY).join("");

export const DB_GLYPHS = Object.values(CARDS)
  .map(card => card.text + (card.sub ?? ""))
  .concat([DB_INTRO.text, DB_INTRO.sub ?? "", DB_ENDING.line, calloutText])
  .join("");
