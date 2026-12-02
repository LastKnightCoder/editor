/**
 * 数据库宣传片的演示数据：书单（官网文档 database.md 的例子，书名与 mock/deepwork.ts 的 BOOKS 一致）、
 * 实时查询「读书卡片」与片中新写的那张卡片、文章「这一年读了什么」。纯 TS：回放脚本也读它。
 */
export type BookStatus = "想读" | "在读" | "读完";

export type ShelfBook = {
  id: string;
  title: string;
  author: string;
  status: BookStatus;
  rating: number;
  pages: number;
  read: number;
  /** 读完日期（11 月的日），没读完为空 */
  finished?: number;
  /** 封面渐变下标（app-kit/cover 的 COVER_GRADIENTS） */
  cover: number;
};

export const DB = { title: "书单", query: "读书卡片", article: "这一年读了什么" };

export const BOOKS: ShelfBook[] = [
  { id: "deep", title: "深度工作", author: "卡尔·纽波特", status: "在读", rating: 5, pages: 296, read: 184, cover: 3 },
  { id: "flow", title: "心流", author: "米哈里·契克森米哈赖", status: "在读", rating: 4, pages: 344, read: 318, cover: 10 },
  { id: "fast", title: "思考，快与慢", author: "丹尼尔·卡尼曼", status: "读完", rating: 5, pages: 424, read: 424, finished: 8, cover: 5 },
  { id: "learn", title: "认知天性", author: "彼得·布朗", status: "读完", rating: 4, pages: 288, read: 288, finished: 21, cover: 0 },
  { id: "span", title: "注意力曲线", author: "格洛丽亚·马克", status: "想读", rating: 0, pages: 312, read: 0, cover: 7 },
  { id: "principles", title: "原则", author: "瑞·达利欧", status: "想读", rating: 0, pages: 576, read: 0, cover: 1 },
];

/** 片中新录的一本：书名、作者、状态、评分、页数依次填 */
export const NEW_BOOK: ShelfBook = { id: "howto", title: "如何阅读一本书", author: "莫提默·艾德勒", status: "想读", rating: 3, pages: 412, read: 0, cover: 9 };

/** 看板里被拖到「读完」的那本，拖完读完日期填今天 */
export const DRAGGED = { id: "flow", finished: 28 };

/** 新列「读完日期」填好后的日期（拖动之前只有两本读完） */
export const MONTH = { year: 2026, month: 11, firstWeekday: 6, days: 30, today: 28 };

export const FORMULAS = {
  progress: { title: "阅读进度", sentence: "结果 = 已读页数 ÷ 页数" },
  size: {
    title: "篇幅",
    prompt: "页数超过 400 就显示「大部头」，否则显示「薄书」",
    sentence: "如果 页数 大于 400，显示「大部头」；都不满足时显示「薄书」",
    threshold: 400,
    yes: "大部头",
    no: "薄书",
  },
};

/** 读书卡片：实时查询的结果（按更新时间倒序），fresh 是片中新写的那张 */
export type QueryCard = { title: string; tags: string[]; updated: string };
export const QUERY_CARDS: QueryCard[] = [
  { title: "先改环境，再谈专注", tags: ["读书", "专注"], updated: "3 天前" },
  { title: "注意力残留", tags: ["读书", "专注"], updated: "上周" },
  { title: "单任务比多任务更快", tags: ["读书"], updated: "9月30日" },
  { title: "通知的代价", tags: ["读书"], updated: "10月8日" },
  { title: "写作是思考的外化", tags: ["读书", "写作"], updated: "10月2日" },
];
export const FRESH_CARD = {
  title: "番茄钟不是越长越好",
  body: "二十五分钟不是规矩。读《心流》时发现，真正难的是进入状态，一旦进去就别让闹钟把自己拽出来。",
  tag: "读书",
};

export const LIVE_QUERY = {
  prompt: "带读书标签的卡片，按最近修改排序",
  code: ['TABLE title AS "内容", tags AS "标签", updatedAt AS "更新时间"', "FROM cards", 'WHERE hasTag("读书")', "SORT updatedAt DESC"],
};

export const DATABASE_GLYPHS = [
  DB.title,
  DB.query,
  DB.article,
  ...BOOKS.flatMap(b => [b.title, b.author, b.status]),
  NEW_BOOK.title,
  NEW_BOOK.author,
  ...Object.values(FORMULAS).flatMap(f => Object.values(f).map(String)),
  ...QUERY_CARDS.flatMap(c => [c.title, ...c.tags, c.updated]),
  FRESH_CARD.title,
  FRESH_CARD.body,
  LIVE_QUERY.prompt,
  ...LIVE_QUERY.code,
].join("");
