/**
 * 通用实体检索（EntityPicker 的数据）：按类型检索可关联的实体，空关键字按最近更新。
 * 类型命名沿用问题材料（question_link.target_type）口径，另加日记。
 */

export type EntityKind =
  | "card"
  | "article"
  | "project_item"
  | "project"
  | "white_board"
  // Notebook（vibe_learning_project）：没有正文
  | "notebook"
  // 日记里的一条碎碎念（diary_segments）：id 是片段 id，所属那一天见 EntityCandidate.diaryId
  | "diary-moment"
  // 一整份 PDF（pdfs）：没有正文，只供白板放成文档卡
  | "pdf"
  // 外部材料与对话：只供问题「关联已有」选择（问题材料 / 探究对话），没有正文
  | "excerpt"
  | "pdf-annotation"
  | "web-clip"
  | "chat-session"
  // 独立待办与日历日程：只供插件「关联已有」选择，id 为主键，身份另需 createdAt
  | "todo"
  | "calendar-event"
  // 插件自建的内容（plugin_entities），正文身份同卡片等
  | "plugin-entity";

export interface EntityCandidate {
  kind: EntityKind;
  /** 实体主键；对话没有整数主键，为 0，地址在 sessionId */
  id: number;
  /** 对话（chat-session）的会话 id */
  sessionId?: string;
  /** 承载正文的 content（项目、白板没有） */
  contentId: number | null;
  title: string;
  excerpt: string;
  /** 次级信息：所属项目、页数等 */
  meta: string;
  /** 最近更新时间 */
  time: number;
  /** 碎碎念所属的日期容器，不作为正文实体身份 */
  diaryId?: number;
  /** 待办与日程的创建时间：与 id 一起构成插件使用的稳定身份 */
  createdAt?: number;
}

export interface EntitySearchParams {
  /** 单个类型，或多个类型合并（按更新时间倒序取前 limit 条，即「全部」） */
  kind: EntityKind | EntityKind[];
  keyword?: string;
  limit?: number;
}

/** 由正文 content 反查所属实体时可命中的类型（除通用检索实体外，补充音视频笔记条目） */
export type EntityLocationKind = EntityKind | "video-note-item" | "audio-note-item";

/** 由正文 content 反查所属实体（只存了 contentId 的关联用来跳转） */
export interface EntityLocation {
  kind: EntityLocationKind;
  id: number;
  /** 项目文档所在项目 */
  projectId?: number | null;
  /** 日记日期键 */
  date?: string;
  /** 碎碎念所属的日期容器 */
  diaryId?: number;
  /** 视频笔记条目所属的视频 ID */
  videoNoteId?: number;
  /** 音频笔记条目所属的音频 ID */
  audioNoteId?: number;
  /** 文章、项目文档、音视频笔记的标题（卡片标题取自正文，不在此给出） */
  title?: string;
}
