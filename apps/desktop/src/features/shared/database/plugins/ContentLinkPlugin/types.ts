export const CONTENT_LINK_TYPE = "content-link";

/** 数据库「关联内容」列支持关联的库内实体类型（展示顺序即选择器类型栏顺序） */
export const CONTENT_LINK_KINDS = [
  "card",
  "article",
  "project_item",
  "white_board",
  "pdf",
  "diary-moment",
] as const;

export type ContentLinkKind = (typeof CONTENT_LINK_KINDS)[number];

export interface ContentLinkRef {
  kind: ContentLinkKind;
  id: number;
}

export interface ContentLinkItem extends ContentLinkRef {
  /** 选中时记录的展示标题缓存，仅作离线/导出/目标删除后兜底，不作为定位身份 */
  title?: string;
}

export interface ContentLinkColumnConfig {
  /** 缺省或空数组表示允许全部支持的内容类型 */
  allowedKinds?: ContentLinkKind[];
  /** 默认 "many" */
  limit?: "one" | "many";
}

export interface ResolvedContentLink extends ContentLinkRef {
  title: string;
  meta: string;
  missing: boolean;
  /** 日记片段打开定位所需日期 */
  date?: string;
}
