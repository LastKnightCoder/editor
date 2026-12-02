import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { Descendant } from "slate";

export interface ICreateArticle {
  contracts?: ContentContractDictionary;
  title: string;
  author: string;
  tags: string[];
  links: number[];
  content: Descendant[];
  bannerBg: string;
  bannerPosition?: string;
  isTop: boolean;
  isDelete: boolean;
  count: number;
}

export interface IUpdateArticle extends Omit<ICreateArticle, "content" | "contracts" | "count"> {
  id: number;
  contentId: number;
}

export interface IArticle extends ICreateArticle {
  id: number;
  create_time: number;
  update_time: number;
  contentId: number;
}

export type ArticleMetadataPatch = Partial<Pick<IArticle, "tags" | "isTop" | "title">> & {
  expectedTitle?: string;
};

export interface ArticleDatabaseScope {
  databaseName: string;
}

/** 文章页分页排序（置顶始终在前）：网格按更新时间分月，列表可点列头切换 */
export type ArticlePageSort = "updated" | "created" | "words";

/** 文章页列表条目：轻量分页契约（不携带正文全文） */
export interface ArticlePageItem {
  contentId?: number;
  id: number;
  title: string;
  author: string;
  createTime: number;
  updateTime: number;
  tags: string[];
  bannerBg: string;
  bannerPosition: string;
  isTop: boolean;
  words: number;
  /** Slate JSON 前缀原文（可能截断），摘要由渲染端派生 */
  excerpt: string;
}

/** 文章标签聚合（过滤 pills 数据源） */
export interface ArticleTagCount {
  tag: string;
  count: number;
  /** 带这个标签的文章里最近一次更新的时间（ms） */
  lastUsedAt: number;
}
