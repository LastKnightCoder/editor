/**
 * 数据库宣传版的脚本：时间轴按配乐 Cat Walk 的小节排（整首不剪），段落切换卡小节线，关键动作（录入、切视图、拖卡片、公式填满一列、新卡片进结果）卡拍。
 * 分镜与小节表见 docs/数据库宣传版-分镜.md。纯 TS：回放时间轴、音效导出都读它，不要引用 React 或 remotion。
 */
import { FORMULAS, FRESH_CARD, LIVE_QUERY, NEW_BOOK } from "../../../mock/database.ts";
import { mark, type Step } from "../shared/run.ts";
import type { Card, Chapter, EndingAt, View } from "../shared/timeline.ts";
import { cameraPath, FULL } from "../shared/views.ts";
import { beatGrid, onBeat } from "../shared/beats.ts";

export const DB_BEATS = beatGrid();
const { bar, beat } = DB_BEATS;
/** 第 n 小节（可带小数，.25 一拍）在影片里的帧号 */
const at = (n: number) => beat(Math.round(n * 4));

/** 机位（窗口 1760×990）。特写里底部 120px 留给模块标签 */
const V = {
  /** 表格：书名到评分几列和底部的新行 */
  table: { x: 720, y: 360, zoom: 1.3 },
  /** 居中的小弹窗（新视图、新建列、新建实时查询） */
  dialog: { x: 880, y: 520, zoom: 1.3 },
  /** 880 宽的公式弹窗 */
  formula: { x: 880, y: 500, zoom: 1.05 },
  /** 表尾汇总 */
  footer: { x: 900, y: 520, zoom: 1.2 },
} satisfies Record<string, View>;

export const DB_INTRO: Card = { text: "记下的东西，怎么一眼看全？", sub: "Tau · 数据库", accent: [7, 13] };
export const DB_INTRO_AT = { at: 6, out: bar(7) + 10 };
export const DB_WINDOW_FROM = bar(7) - 30;
export const DB_ENDING = { line: "免费下载，不用注册", url: "taunote.app" };
/** 片尾：第 55 小节停拍时收起，字标落在第 56 小节第一拍，片子停在第 60 小节 */
export const DB_ENDING_AT: EndingAt = { at: bar(56) - 30, length: bar(60) - bar(56) + 30 };

const CARDS: Record<string, Card> = {
  views: { text: "换个视图，换种看法。", sub: "表格、看板、画廊、日历，同一份数据", accent: [0, 4] },
  query: { text: "笔记，会自己归队。", sub: "实时查询：结果随原内容自动更新", accent: [3, 8] },
};

/** 宣言入场早于停拍 8 帧（虚化先起），在第 to 小节第一拍散开 */
const cardSpan = (from: number, to: number) => ({ at: bar(from) - 8, cardLength: bar(to) - (bar(from) - 8) });

export const DB_TAGS = [
  { module: "建表", feature: "每本书一行，每个属性一列", from: 7.5, to: 11.25 },
  { module: "视图", feature: "表格、看板、画廊、日历，同一份数据", from: 11.5, to: 22.75 },
  { module: "公式", feature: "点选就能算，不用记语法", from: 24.5, to: 31 },
  { module: "AI 公式", feature: "一句话描述，构造器自动填好", from: 31.25, to: 36.75 },
  { module: "汇总", feature: "表尾一点，求和、平均、计数", from: 37, to: 38 },
  { module: "实时查询", feature: "把已有的笔记汇成一张表", from: 38.25, to: 44.5 },
  { module: "自动更新", feature: "新写的卡片自己进表，还能插进文章", from: 47.25, to: 54.75 },
].map(tag => ({ module: tag.module, feature: tag.feature, at: at(tag.from), out: at(tag.to) }));

const shotsWith =
  (start: View, stops: (at: (name: string) => number) => [number, View][], move = 44) =>
  (timing: Parameters<NonNullable<Chapter["shots"]>>[0]) =>
    cameraPath(
      start,
      stops(name => mark(timing.replay, name)),
      move
    );

const clickAt = (n: number, hit: string, as = hit): Step[] => onBeat(at(n), { click: hit, as });
const dragAt = (n: number, hit: string, as = hit): Step[] => onBeat(at(n), { drag: hit, as });
const keysAt = (n: number, keys: string, as: string, after = 0): Step[] => onBeat(at(n), { keys, as, after });

export const DB_CHAPTERS: Chapter[] = [
  /** 轻鼓（第 7–14 小节）：添加行 → 书名、作者 → 状态下拉选「想读」→ 三颗星 → 页数 → 新视图「看板」按状态分组 */
  {
    id: "entry",
    shots: shotsWith(FULL, at => [
      [at("row:add") - 40, V.table],
      [at("view:kanban:open") + 4, V.dialog],
      [at("view:kanban") + 4, FULL],
    ]),
    steps: [
      ...clickAt(7.25, "add-row", "row:add"),
      { type: NEW_BOOK.title, input: "title", pace: 0.8 },
      ...keysAt(8, "⇥", "tab:author"),
      { type: NEW_BOOK.author, input: "author", pace: 0.8 },
      ...keysAt(8.75, "⇥", "tab:status"),
      ...clickAt(9.25, "option:想读", "status"),
      ...clickAt(9.75, "star:3", "rating"),
      ...clickAt(10.25, "cell:new:pages", "pages:focus"),
      { type: String(NEW_BOOK.pages), input: "pages" },
      ...keysAt(10.75, "↵", "pages:done"),
      ...clickAt(11.5, "view-add", "view:kanban:open"),
      ...clickAt(12, "viewtype:kanban", "pick:kanban"),
      ...clickAt(12.5, "view-field", "field:kanban"),
      ...clickAt(13, "field:状态", "field:status"),
      ...clickAt(13.5, "view-create", "view:kanban"),
      { at: at(14.25) },
    ],
  },
  /** 爆发（第 15–22 小节）：拖「心流」到「读完」→ 新视图「画廊」→ 新视图「日历」按读完日期 → 回表格 */
  {
    id: "views",
    at: at(14.25),
    shots: shotsWith(FULL, at => [
      [at("view:gallery:open") + 4, V.dialog],
      [at("view:gallery") + 4, FULL],
      [at("view:calendar:open") + 4, V.dialog],
      [at("view:calendar") + 4, FULL],
    ]),
    steps: [
      ...dragAt(15, "kanban", "drag"),
      ...clickAt(16, "view-add", "view:gallery:open"),
      ...clickAt(16.5, "viewtype:gallery", "pick:gallery"),
      ...clickAt(17, "view-create", "view:gallery"),
      ...clickAt(18.25, "view-add", "view:calendar:open"),
      ...clickAt(18.75, "viewtype:calendar", "pick:calendar"),
      ...clickAt(19.25, "view-field", "field:calendar"),
      ...clickAt(19.75, "field:读完日期", "field:date"),
      ...clickAt(20.25, "view-create", "view:calendar"),
      ...clickAt(21.5, "tab:table", "view:table"),
      { at: bar(23) - 8 },
    ],
  },
  /** 停一拍（第 23 小节）宣言 → 高潮后半（第 24–30 小节）：新建列「阅读进度」→ 公式 → 计算：已读页数 ÷ 页数 → 保存，一列填满 */
  {
    id: "formula",
    ...cardSpan(23, 24),
    card: CARDS.views,
    shots: shotsWith(FULL, at => [
      [at("col:open") + 4, V.dialog],
      [at("type:formula") + 4, V.formula],
      [at("col:save") + 6, FULL],
    ]),
    steps: [
      ...clickAt(24.25, "col-add", "col:open"),
      ...clickAt(24.75, "col-title", "col:title"),
      { type: FORMULAS.progress.title, input: "col-title", pace: 0.6 },
      ...clickAt(25.5, "col-type", "col:type"),
      ...onBeat(at(26.25), { hover: "type:公式", as: "hover:formula", hold: 16 }),
      ...clickAt(26.75, "type:公式", "type:formula"),
      ...clickAt(27.25, "intent:calc", "intent"),
      ...clickAt(27.75, "term:0", "term0"),
      ...clickAt(28.25, "pick:已读页数", "pick:read"),
      ...clickAt(28.75, "add-term", "add"),
      ...clickAt(29.25, "op:÷", "op"),
      ...clickAt(29.75, "term:1", "term1"),
      ...clickAt(30.25, "pick:页数", "pick:pages"),
      ...clickAt(30.75, "col-save", "col:save"),
      { at: at(31) - 10 },
    ],
  },
  /** 回落前半（第 31–37 小节）：再建一列「篇幅」→ 公式 → 一句话让 AI 写 →「生成」→ 构造器填好 → 保存 → 表尾页数「汇总」→「求和」 */
  {
    id: "ai",
    at: at(31) - 10,
    shots: shotsWith(FULL, at => [
      [at("col2:open") + 4, V.dialog],
      [at("type2:formula") + 4, V.formula],
      [at("col2:save") + 6, FULL],
      [at("sum:open") - 30, V.footer],
    ]),
    steps: [
      ...clickAt(31.25, "col-add", "col2:open"),
      ...clickAt(31.75, "col-title", "col2:title"),
      { type: FORMULAS.size.title, input: "col-title2", pace: 0.6 },
      ...clickAt(32.5, "col-type", "col2:type"),
      ...onBeat(at(33.25), { hover: "type:公式", as: "hover2:formula", hold: 16 }),
      ...clickAt(33.75, "type:公式", "type2:formula"),
      ...clickAt(34.25, "ai-input", "ai:focus"),
      { type: FORMULAS.size.prompt, input: "ai", pace: 0.28 },
      ...clickAt(35.25, "ai-generate", "ai:gen"),
      { at: at(36) },
      { mark: "ai:filled" },
      ...clickAt(36.5, "col-save", "col2:save"),
      ...clickAt(37, "agg:pages", "sum:open"),
      ...clickAt(37.5, "agg:求和", "sum"),
      { at: at(38) - 10 },
    ],
  },
  /** 回落后半（第 37–44 小节）：侧栏「数据库」→「新建数据库」→「实时查询」→ 描述 →「生成并打开」→ AI 写查询 → 结果表 */
  {
    id: "query",
    at: at(38) - 10,
    shots: shotsWith(FULL, at => [
      [at("live:open") + 4, V.dialog],
      [at("live:gen") + 6, FULL],
    ]),
    steps: [
      ...clickAt(38.25, "nav:databases", "nav:db"),
      ...clickAt(38.75, "db-new", "db:new"),
      ...clickAt(39.25, "db-new:live", "live:open"),
      ...clickAt(39.75, "live-input", "live:focus"),
      { type: LIVE_QUERY.prompt, input: "live", pace: 0.4 },
      ...clickAt(40.75, "live-generate", "live:gen"),
      { at: at(41.25) },
      { mark: "live:code" },
      { at: at(42.75) },
      { mark: "live:result" },
      { at: bar(45) - 8 },
    ],
  },
  /**
   * 回落末尾（第 45–46 小节）宣言 → 再爆发（第 47–54 小节）：卡片库「新建卡片」→ 写一句、加标签「读书」→ 保存 →
   * 回到「读书卡片」，结果顶上多出这一行 → 文章「这一年读了什么」→ `/` →「查询数据库」→ 选「卡片」
   */
  {
    id: "fresh",
    ...cardSpan(45, 47),
    card: CARDS.query,
    shots: shotsWith(FULL, at => [
      [at("card:new") + 4, V.dialog],
      [at("card:save") + 4, FULL],
    ]),
    steps: [
      ...clickAt(47.25, "nav:cards", "nav:cards"),
      ...clickAt(47.75, "card-new", "card:new"),
      ...clickAt(48.25, "card-editor", "card:focus"),
      { type: FRESH_CARD.title, input: "card", pace: 0.35 },
      ...clickAt(49, "add-tag", "tag:open"),
      ...clickAt(49.5, `tag:${FRESH_CARD.tag}`, "tag"),
      ...clickAt(50, "card-save", "card:save"),
      ...clickAt(50.5, "nav:databases", "nav:db2"),
      ...clickAt(51, "db:query", "open:query"),
      { at: at(51.5) },
      { mark: "arrive" },
      ...clickAt(52.25, "nav:articles", "nav:articles"),
      ...clickAt(52.75, "article:0", "open:article"),
      ...keysAt(53.25, "/", "slash", 8),
      { type: "查询", input: "slash" },
      ...clickAt(54, "slash:query", "insert"),
      ...clickAt(54.5, "source:卡片", "pick:cards"),
      { at: at(55) },
    ],
  },
  /** 停拍（第 55 小节）：镜头看整篇文章 */
  { id: "outro", at: at(55), steps: [{ at: bar(56) - 30 }] },
];

export const DB_GLYPHS = Object.values(CARDS)
  .map(card => card.text + (card.sub ?? ""))
  .concat(
    DB_TAGS.map(tag => tag.module + tag.feature),
    [DB_INTRO.text, DB_INTRO.sub ?? ""]
  )
  .join("");
