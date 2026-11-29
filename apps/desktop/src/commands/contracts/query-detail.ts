export interface QueryDetailDocument {
  contentId: number;
  createdAt: number;
  owner?: { kind: "card" | "article" | "project-item" | "diary-moment"; id: number };
  /** 日记分段的写下时间，用作段首时间标签 */
  writtenAt?: number;
}

export interface QueryDetail {
  documents: QueryDetailDocument[];
  original?: {
    kind: "card" | "article" | "document" | "diary" | "database";
    id: number;
    date?: string;
    /** 来源标题；卡片没有标题时缺省，由界面用类型名代替 */
    title?: string;
  };
  /** 目标是日记单段时，它在整篇里的位置（从 0 开始）与总段数 */
  segment?: { index: number; total: number };
}
