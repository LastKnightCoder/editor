/**
 * 数据库宣传片的演示数据：个人知识管理「阅读与学习库」、跨表关联「作者库」、
 * 关联库内内容（PDF / 白板 / 卡片）与脉络反查、AI 公式与 AI 对话工具卡、
 * 跨源 JavaScript 实时查询「读书知识汇总」、复盘文章与 ⌘K 全局搜索。
 * 纯 TS：回放脚本与音效导出都读它。
 */
export type BookStatus = "想读" | "在读" | "读完";

export type ContentLinkKind = "pdf" | "whiteboard" | "card" | "article";
export type ContentLinkItem = { kind: ContentLinkKind; id: string; title: string };

export type ShelfBook = {
  id: string;
  title: string;
  author: string;
  themes: string[];
  status: BookStatus;
  rating: number;
  pages: number;
  read: number;
  /** 11 月的计划阅读区间 [开始日, 截止日]；开始=截止时时间轴显示菱形里程碑 */
  plan: [number, number];
  /** 封面渐变下标（app-kit/cover 的 COVER_GRADIENTS） */
  cover: number;
  /** 关联库内内容 */
  links?: ContentLinkItem[];
  /** 行内正文摘要（供详情展示与 ⌘K 搜索命中） */
  note?: string;
};

export const DB = {
  title: "阅读与学习库",
  authors: "作者库",
  query: "读书知识汇总",
  article: "年度阅读复盘",
  file: "我的书单.xlsx",
};

export const BOOKS: ShelfBook[] = [
  {
    id: "deep",
    title: "深度工作",
    author: "卡尔·纽波特",
    themes: ["效率", "专注"],
    status: "在读",
    rating: 5,
    pages: 296,
    read: 184,
    plan: [2, 18],
    cover: 3,
    note: "每次从深度思考切去回消息，都会留下明显的注意力残留。真正拉开差距的不是更忙，而是守住每天两小时不被打断的整块时间。",
  },
  {
    id: "flow",
    title: "心流",
    author: "米哈里",
    themes: ["认知", "专注"],
    status: "在读",
    rating: 4,
    pages: 344,
    read: 318,
    plan: [8, 22],
    cover: 10,
  },
  {
    id: "fast",
    title: "思考，快与慢",
    author: "丹尼尔·卡尼曼",
    themes: ["认知"],
    status: "读完",
    rating: 5,
    pages: 424,
    read: 424,
    plan: [1, 11],
    cover: 5,
  },
  {
    id: "learn",
    title: "认知天性",
    author: "彼得·布朗",
    themes: ["方法论", "认知"],
    status: "读完",
    rating: 4,
    pages: 288,
    read: 288,
    plan: [5, 14],
    cover: 0,
  },
  {
    id: "design",
    title: "设计心理学",
    author: "唐·诺曼",
    themes: ["设计"],
    status: "在读",
    rating: 5,
    pages: 320,
    read: 120,
    plan: [14, 24],
    cover: 8,
  },
  {
    id: "pyramid",
    title: "金字塔原理",
    author: "芭芭拉·明托",
    themes: ["方法论"],
    status: "想读",
    rating: 4,
    pages: 260,
    read: 0,
    plan: [21, 21],
    cover: 4,
  },
  {
    id: "read",
    title: "高效能阅读",
    author: "原尻淳一",
    themes: ["效率"],
    status: "想读",
    rating: 0,
    pages: 210,
    read: 0,
    plan: [23, 28],
    cover: 7,
  },
  {
    id: "principles",
    title: "原则",
    author: "瑞·达利欧",
    themes: ["方法论"],
    status: "想读",
    rating: 0,
    pages: 576,
    read: 0,
    plan: [25, 30],
    cover: 1,
  },
];

/** 填充柄拖动后给 design 下方两行（pyramid、read）补上的已读页数 */
export const FILL_VALUES: Record<string, number> = { pyramid: 80, read: 40 };

/** 多行批量改值依次勾选的三行与追加的标签 */
export const BATCH_IDS = ["design", "pyramid", "read"] as const;
export const BATCH_TAG = "精读";

/** 看板拖动：《心流》拖到「读完」；时间轴拖动：《设计心理学》排期后移 */
export const KANBAN_DRAG_ID = "flow";
export const TIMELINE_DRAG = { id: "design", to: [18, 28] as [number, number] };

/** 日历周视图（11 月第 4 周：23–29 日） */
export const WEEK_DAYS = [
  { date: 23, weekday: "周一", items: [{ title: "高效能阅读 · 开读", time: "09:30", tone: "info" as const }] },
  { date: 24, weekday: "周二", items: [{ title: "设计心理学 · 精读", time: "20:00", tone: "accent" as const }] },
  { date: 25, weekday: "周三", items: [{ title: "原则 · 导读", time: "21:00", tone: "info" as const }] },
  { date: 26, weekday: "周四", items: [{ title: "心流 · 读后复盘", time: "19:30", tone: "ok" as const }] },
  { date: 27, weekday: "周五", items: [{ title: "深度工作 · 补进度", time: "20:00", tone: "danger" as const }] },
  { date: 28, weekday: "周六", today: true, items: [{ title: "周度读书笔记整理", time: "10:00", tone: "accent" as const }] },
  { date: 29, weekday: "周日", items: [{ title: "年度阅读复盘", time: "15:00", tone: "ok" as const }] },
];

/** 图表视图：6 个月阅读页数柱状 + 累计阅读面积折线；点击「11月」最高柱条下钻明细 */
export const CHART_KPIS = [
  { label: "半年累计阅读", value: "3,480 页", delta: "+24%" },
  { label: "精读书目", value: "8 本", delta: "已完成 3 本" },
  { label: "平均评分", value: "4.6 ★", delta: "高于均值" },
  { label: "沉淀笔记", value: "42 篇", delta: "关联 5 主题" },
];

export const CHART_SERIES = [
  { key: "6月", pages: 380, cumulative: 380, notes: 4, bookIds: ["learn"] },
  { key: "7月", pages: 520, cumulative: 900, notes: 6, bookIds: ["fast"] },
  { key: "8月", pages: 460, cumulative: 1360, notes: 5, bookIds: ["principles"] },
  { key: "9月", pages: 640, cumulative: 2000, notes: 8, bookIds: ["design", "pyramid"] },
  { key: "10月", pages: 590, cumulative: 2590, notes: 7, bookIds: ["read", "learn"] },
  { key: "11月", pages: 890, cumulative: 3480, notes: 12, bookIds: ["deep", "flow", "fast"] },
];

/** 跨表关联「作者库」的详情叠开数据（含反向关联与两个引用汇总列） */
export const AUTHOR_DETAIL = {
  name: "卡尔·纽波特",
  field: "计算机科学 · 深度工作",
  books: ["深度工作", "数字极简主义"],
  avgRating: "4.8",
  totalPages: "584",
};

/** 新版公式编辑器：AI 一句话生成带字段芯片高亮的阅读进度公式 */
export const AI_FORMULA = {
  title: "阅读进度",
  prompt: "算阅读进度百分比，没开始显示待读",
  tokens: [
    { kind: "fn" as const, text: "if" },
    { kind: "punct" as const, text: "(" },
    { kind: "field" as const, text: "已读页数" },
    { kind: "punct" as const, text: " == 0, " },
    { kind: "str" as const, text: '"待读"' },
    { kind: "punct" as const, text: ", " },
    { kind: "fn" as const, text: "concat" },
    { kind: "punct" as const, text: "(" },
    { kind: "fn" as const, text: "round" },
    { kind: "punct" as const, text: "(" },
    { kind: "field" as const, text: "已读页数" },
    { kind: "punct" as const, text: " / " },
    { kind: "field" as const, text: "页数" },
    { kind: "punct" as const, text: " * 100), " },
    { kind: "str" as const, text: '"%"' },
    { kind: "punct" as const, text: "))" },
  ],
};

export const formatProgress = (read: number, pages: number) => (read <= 0 ? "待读" : `${Math.round((read / pages) * 100)}%`);

/** 关联库内内容（挂在《深度工作》的「相关资料」列） */
export const CONTENT_LINKS: ContentLinkItem[] = [
  { kind: "pdf", id: "pdf-flow", title: "心流.pdf" },
  { kind: "whiteboard", id: "wb-focus", title: "专注导图" },
  { kind: "card", id: "card-residue", title: "注意力残留" },
];

/** 原文卡片「注意力残留」详情与「脉络 › 被使用」（严格对齐真实 CardDetailView 与 ContextBadge） */
export const LINKED_CARD = {
  title: "注意力残留",
  created: "11月12日",
  words: 148,
  tags: ["读书", "专注"],
  body: [
    "注意力残留：从任务 A 切到任务 B，大脑里仍有一部分注意力停留在 A 上。切换越频繁，能留给当下思考的带宽就越少。",
    "解决方式不是靠意志力硬撑，而是把碎片回复集中到固定时段，把连续两小时完整留给深度阅读与写作。",
  ],
  usage: { rowTitle: "深度工作", meta: "阅读与学习库 · 相关资料" },
};

/** 右侧停靠 AI 对话助手（MCP 闭环：写入新书 + 沙箱试跑并创建跨源 JS 实时查询） */
export const AI_ASSIST = {
  title: "整理阅读库",
  model: "Claude Sonnet",
  prompt: "把《刻意练习》和《卡片笔记写作法》加进书单，再用 JS 建一个跨库查询，把读书卡片、文章和书单按阅读量汇总",
  addedBooks: [
    {
      id: "peak",
      title: "刻意练习",
      author: "安德斯·艾利克森",
      themes: ["方法论"],
      status: "想读" as BookStatus,
      rating: 0,
      pages: 312,
      read: 0,
      plan: [25, 30] as [number, number],
      cover: 6,
    },
    {
      id: "slipbox",
      title: "卡片笔记写作法",
      author: "申克·阿伦斯",
      themes: ["方法论", "效率"],
      status: "在读" as BookStatus,
      rating: 5,
      pages: 248,
      read: 96,
      plan: [20, 29] as [number, number],
      cover: 2,
    },
  ],
  reply: "已新增 2 本书到「阅读与学习库」，并用 JavaScript 跨源查询试跑验证、建好「读书知识汇总」。",
};

/** 读书知识汇总：JavaScript 跨源实时查询结果（合并卡片 + 文章 + 阅读分钟计算） */
export type QueryRecord = {
  title: string;
  sourceKind: "卡片" | "文章";
  tags: string[];
  words: number;
  readMin: string;
  updated: string;
};

export const QUERY_RECORDS: QueryRecord[] = [
  { title: "深度工作读书笔记", sourceKind: "文章", tags: ["读书", "效率"], words: 2450, readMin: "5 分钟", updated: "今天" },
  { title: "先改环境，再谈专注", sourceKind: "卡片", tags: ["读书", "专注"], words: 420, readMin: "1 分钟", updated: "3 天前" },
  { title: "注意力残留", sourceKind: "卡片", tags: ["读书", "专注"], words: 380, readMin: "1 分钟", updated: "上周" },
  { title: "专注不是意志力问题", sourceKind: "文章", tags: ["读书", "认知"], words: 1860, readMin: "4 分钟", updated: "11月18日" },
  { title: "写作是思考的外化", sourceKind: "卡片", tags: ["读书", "写作"], words: 620, readMin: "2 分钟", updated: "11月5日" },
];

export const FRESH_CARD = {
  /** 卡片没有独立标题；数据库汇总时自动取首句展示 */
  title: "番茄钟不是越长越好",
  body: "番茄钟不是越长越好。读《心流》时发现，真正难的是进入状态，一旦进去就别让闹钟把自己拽出来。",
  tag: "读书",
  words: 290,
};

/** 文章正文里「查询数据库」块展开展示的 DSL 查询代码 */
export const ARTICLE_QUERY_CODE = [
  'TABLE title AS "内容", tags AS "标签", wordCount AS "字数", updatedAt AS "更新时间"',
  "FROM cards",
  'WHERE hasTag("读书") AND wordCount >= 200',
  "SORT updatedAt DESC",
];

/** 真实 JavaScript 跨源实时查询代码（完全符合 query-database.md API 约定） */
export const LIVE_QUERY = {
  lang: "JavaScript",
  params: { tag: "读书", minWords: 200 },
  code: [
    "const [cards, articles] = await Promise.all([",
    "  data.cards.collect({ tag: ctx.params.tag }),",
    "  data.articles.collect({ tag: ctx.params.tag }),",
    "]);",
    'const all = [...cards.map(c => ({ ...c, kind: "卡片" })), ...articles.map(a => ({ ...a, kind: "文章" }))]',
    "  .filter(item => item.wordCount >= ctx.params.minWords)",
    "  .sort((a, b) => b.updatedAt - a.updatedAt);",
    "return {",
    '  columns: [{ key: "title", title: "内容", type: "text" }, { key: "kind", title: "来源", type: "select" }, ...],',
    "  rows: all.map(item => ({ id: item.id, detail: ctx.detail(item), values: { ...item, min: Math.ceil(item.wordCount / 500) } })),",
    "};",
  ],
};

/** ⌘K 全局搜索（FTS5 命中数据库行内正文） */
export const GLOBAL_SEARCH = {
  query: "注意力残留",
  hits: [
    {
      id: "db-deep",
      kind: "数据库记录",
      title: "深度工作",
      meta: "阅读与学习库 · 正文：…每次从深度思考切去回消息，都会留下明显的注意力残留…",
      isDbRow: true,
    },
    {
      id: "card-residue",
      kind: "卡片",
      title: "注意力残留",
      meta: "卡片库 · 读书 · 专注 · 上周更新",
      isDbRow: false,
    },
  ],
};

/** 汇总所有文字供 Root.tsx 预载字体字形，防止渲染掉字 */
export const DATABASE_GLYPHS = [
  ...Object.values(DB),
  ...BOOKS.flatMap(b => [b.title, b.author, b.status, ...b.themes, b.note ?? ""]),
  BATCH_TAG,
  ...WEEK_DAYS.flatMap(d => [d.weekday, ...d.items.map(i => i.title)]),
  ...CHART_KPIS.flatMap(k => [k.label, k.value, k.delta]),
  ...CHART_SERIES.map(s => s.key),
  AUTHOR_DETAIL.name,
  AUTHOR_DETAIL.field,
  ...AUTHOR_DETAIL.books,
  AI_FORMULA.title,
  AI_FORMULA.prompt,
  ...AI_FORMULA.tokens.map(t => t.text),
  ...CONTENT_LINKS.map(l => l.title),
  LINKED_CARD.title,
  LINKED_CARD.created,
  ...LINKED_CARD.tags,
  ...LINKED_CARD.body,
  LINKED_CARD.usage.rowTitle,
  LINKED_CARD.usage.meta,
  AI_ASSIST.title,
  AI_ASSIST.prompt,
  AI_ASSIST.reply,
  ...AI_ASSIST.addedBooks.flatMap(b => [b.title, b.author, b.status, ...b.themes]),
  ...QUERY_RECORDS.flatMap(c => [c.title, c.sourceKind, ...c.tags, c.readMin, c.updated]),
  FRESH_CARD.title,
  FRESH_CARD.body,
  FRESH_CARD.tag,
  ...LIVE_QUERY.code,
  ...ARTICLE_QUERY_CODE,
  GLOBAL_SEARCH.query,
  ...GLOBAL_SEARCH.hits.flatMap(h => [h.kind, h.title, h.meta]),
  "导入为新数据库列与类型点类型可以改创建数据库文本多选单选评分数字日期区间关联引用公式关联内容已选批量改值追加应用到分组高亮红色预警待读在读读完想读看板泳道时间轴里程碑画廊日历周图表柱折组合累计点击图形查看明细查看详情脉络被使用返回新建列常用模板用一句话描述公式生成中预览前打开查询已更新新增行已创建实时查询已验证源码与结果预览全局搜索数据库记录创建于最后修改刚刚字处关联洞见添加标签新增填充格跨源参数来源分钟今天本月更早",
].join("");
