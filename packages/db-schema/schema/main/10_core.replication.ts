import type { MainReplicationDeclarations } from "../../main-replication";
import { sqlValue, type TablePolicy } from "../../replication";

export const whiteboardPageReplicationPolicy = {
  slotKey: "page_key",
  columnScopes: {
    name: "projection",
    data: "projection",
    ref_count: "projection",
    img_url: "local",
  },
  triggerRoles: { trg_entity_identity_white_board_contents_delete: "fact" },
} satisfies TablePolicy;

export const whiteboardDirectoryReplicationPolicy = {
  columnScopes: {
    title: "projection",
    snapshot: "projection",
    white_board_content_ids: "projection",
    active_white_board_content_id: "local",
  },
  triggerRoles: {
    trg_entity_identity_white_boards_delete: "fact",
    linked_tags_white_boards_update: "fact",
  },
} satisfies TablePolicy;

export const cardReplicationPolicy = {
  references: [
    {
      columns: ["content_id"],
      targetTable: "contents",
      targetColumns: ["id"],
      retains: true,
      emptyValues: [[sqlValue(null)]],
    },
  ],
  codecs: { tags: "set@1" },
  triggerRoles: {
    dc_task_source_cards_insert: "notification",
    dc_task_source_cards_update: "notification",
    dc_task_source_cards_delete: "notification",
    trg_entity_identity_cards_delete: "fact",
    linked_tags_cards_insert: "fact",
    linked_tags_cards_update: "fact",
    linked_tags_cards_identity: "fact",
  },
} satisfies TablePolicy;

export const articleReplicationPolicy = {
  references: [
    {
      columns: ["content_id"],
      targetTable: "contents",
      targetColumns: ["id"],
      retains: true,
      emptyValues: [[sqlValue(null)]],
    },
  ],
  codecs: { tags: "set@1" },
  columnScopes: { title: "projection" },
  columnDefaults: { title: sqlValue("") },
  triggerRoles: {
    dc_task_source_articles_insert: "notification",
    dc_task_source_articles_update: "notification",
    dc_task_source_articles_delete: "notification",
    trg_entity_identity_articles_delete: "fact",
    content_article_title_intent: "projection",
    content_article_initial_title_intent: "projection",
    linked_tags_articles_insert: "fact",
    linked_tags_articles_update: "fact",
    linked_tags_articles_identity: "fact",
  },
} satisfies TablePolicy;

export const audioSourceReplicationPolicy = {
  triggerRoles: { trg_entity_identity_audio_note_sources_delete: "fact" },
} satisfies TablePolicy;

export const dailyNoteReplicationPolicy = {
  references: [
    { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"], retains: true },
  ],
} satisfies TablePolicy;
export const diaryEntryReplicationPolicy = {
  identity: "keyed",
  identityKey: ["date"],
  references: [
    { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"], retains: true },
  ],
  columnScopes: { word_count: "projection" },
  atomicGroups: [["type", "date"]],
  triggerRoles: {
    dc_task_source_diary_entries_insert: "notification",
    dc_task_source_diary_entries_update: "notification",
    dc_task_source_diary_entries_delete: "notification",
  },
} satisfies TablePolicy;
export const diarySegmentReplicationPolicy = {
  references: [
    { columns: ["diary_id"], targetTable: "diary_entries", targetColumns: ["id"] },
    { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"], retains: true },
  ],
  atomicGroups: [["diary_id", "content_id"]],
  triggerRoles: {
    dc_task_source_diary_segments_insert: "notification",
    dc_task_source_diary_segments_update: "notification",
    dc_task_source_diary_segments_delete: "notification",
    trg_entity_identity_diary_segments_delete: "fact",
  },
} satisfies TablePolicy;

export default {
  white_board_contents: {
    policy: whiteboardPageReplicationPolicy,
    pending: ["旧非文档页面、页面投影和全部持有者尚未接通"],
  },
  contents: {
    pending: ["正文权威状态、耐久日志与引用投影尚未装配"],
    policy: {
      columnScopes: { content: "projection", count: "projection", ref_count: "projection" },
      triggerRoles: {
        content_document_blocks_reset: "projection",
        dc_contents_update: "notification",
        dc_contents_delete: "notification",
        dc_task_contents_insert: "notification",
        dc_task_contents_update: "notification",
        dc_task_contents_split: "notification",
        dc_task_contents_delete: "notification",
        dc_task_content_identity: "notification",
        trg_entity_identity_contents_delete: "projection",
      },
    },
  },
  content_ai_meta: {
    policy: {
      identity: "natural",
      references: [{ columns: ["content_id"], targetTable: "contents", targetColumns: ["id"] }],
      atomicGroups: [["schema_ver", "text_digest", "meta", "model"]],
      triggerRoles: {
        dc_task_source_content_ai_meta_insert: "notification",
        dc_task_source_content_ai_meta_update: "notification",
        dc_task_source_content_ai_meta_delete: "notification",
      },
    },
  },
  content_ai_insights: {
    pending: ["洞见状态与载荷内引用的合并规则待核验"],
    policy: {
      identity: "natural",
      references: [{ columns: ["content_id"], targetTable: "contents", targetColumns: ["id"] }],
      atomicGroups: [["schema_ver", "text_digest", "result", "model"]],
    },
  },
  content_pending_releases: { policy: { scope: "local" } },
  compose_boards: { pending: ["拥有者引用与已忽略集合尚未接线"] },
  knowledge_ai_insights: { pending: ["成员／父级／项目引用与生成快照待接线"] },
  white_board_content_pending_releases: { policy: { scope: "local" } },
  white_boards: {
    policy: whiteboardDirectoryReplicationPolicy,
    pending: ["全部白板持有者和页面删除生命周期未接通"],
  },
  cards: {
    pending: ["完整正文资源、历史及其余拥有者生命周期尚未接线"],
    policy: cardReplicationPolicy,
  },
  articles: {
    pending: ["正文／链接与封面资源、完整历史及全部拥有者生命周期尚未接线"],
    policy: articleReplicationPolicy,
  },
  collaboration_bindings: { pending: ["外部共享绑定、出生保护与本机连接职责尚未接线"] },
  pdfs: { pending: ["托管资源与本机路径映射尚未接线"] },
  pdf_annotations: { pending: ["PDF 引用与批注载荷合并待核验"] },
  pdf_bookmarks: { pending: ["PDF 引用与书签载荷待核验"] },
  daily_notes: {
    policy: dailyNoteReplicationPolicy,
    pending: ["旧同日多记录的使用语义、完整正文历史和资源准备尚未接管"],
  },
  diary_entries: {
    policy: diaryEntryReplicationPolicy,
    pending: ["未分段旧正文准备、天气／心情图片资源及全库生命周期尚未接管"],
  },
  diary_segments: {
    policy: diarySegmentReplicationPolicy,
    pending: ["完整历史资源、全部正文生产者与普通移动宿主尚未装配"],
  },
  diary_tag_settings: { policy: {} },
  home_panel_layout: { policy: {} },
  workspace_preferences: { pending: ["不同偏好键的集合／寄存器类型尚未分型"] },
  operation: {
    pending: ["不可变事件、历史目标引用与出生保护尚未接线"],
    policy: {
      appendOnly: true,
      codecs: { subject: "operation-subject@2" },
      jsonReferences: {
        subject: [
          {
            path: ["target"],
            targetTable: "contents",
            required: false,
            discriminator: "table",
            targetCatalog: "single-key-facts",
          },
        ],
      },
      triggerRoles: {
        trg_operation_subject: "fact",
        trg_operation_daily_insert: "projection",
        trg_operation_daily_update: "projection",
        trg_operation_daily_delete: "projection",
      },
    },
  },
  operation_daily_counts: {
    pending: ["活动稳定目标身份及完整事实接管后的统计口径尚未装配"],
    policy: { scope: "projection" },
  },
  statistic: { pending: ["历史统计快照载荷与唯一性待核验"] },
  video_note_item: { pending: ["视频／正文引用与实体身份投影尚未接线"] },
  video_notes: { pending: ["媒体来源、转录与资源引用尚未接线"] },
  audio_note_sources: {
    policy: audioSourceReplicationPolicy,
    pending: ["音频来源资源、转录／说话人并发与完整生产者生命周期尚未接线"],
  },
  audio_note_entries: {
    policy: {
      references: [
        { columns: ["source_id"], targetTable: "audio_note_sources", targetColumns: ["id"] },
        { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"], retains: true },
      ],
    },
    pending: ["音频笔记正文持有、删除与实体身份生命周期尚未接线"],
  },
} satisfies MainReplicationDeclarations;
