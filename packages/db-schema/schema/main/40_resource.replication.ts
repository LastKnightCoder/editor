import type { MainReplicationDeclarations } from "../../main-replication";
import type { TablePolicy } from "../../replication";

export const lineageTargetTables = {
  card: "cards",
  article: "articles",
  "project-item": "project_item",
  project_item: "project_item",
  "diary-moment": "diary_segments",
  "plugin-entity": "plugin_entities",
  excerpt: "excerpt",
  "pdf-annotation": "pdf_annotations",
  "web-clip": "web_clip",
  "chat-session": "chat_session",
  "vl-note": "vl_note",
  flashcard: "flashcards",
  "vl-project": "vibe_learning_project",
} as const;
export const entityLineageReplicationPolicy = {
  identity: "keyed",
  identityKey: ["src_kind", "src_id", "dst_kind", "dst_id", "relation"],
  references: [
    {
      columns: ["src_id"],
      targetTable: "cards",
      targetColumns: ["id"],
      discriminator: "src_kind",
      variants: lineageTargetTables,
      required: false,
    },
    {
      columns: ["dst_id"],
      targetTable: "cards",
      targetColumns: ["id"],
      discriminator: "dst_kind",
      variants: lineageTargetTables,
      required: false,
    },
  ],
  atomicGroups: [
    ["src_kind", "src_id", "src_anchor", "dst_kind", "dst_id", "relation", "create_time"],
  ],
} satisfies TablePolicy;
export const webClipReplicationPolicy = {
  references: [
    { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"], retains: true },
  ],
  atomicGroups: [["content_id", "url"]],
} satisfies TablePolicy;
export const webNoteReplicationPolicy = {
  references: [
    { columns: ["project_item_id"], targetTable: "project_item", targetColumns: ["id"] },
    { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"], retains: true },
  ],
  atomicGroups: [["project_item_id", "content_id"]],
} satisfies TablePolicy;
export const webViewPreferenceReplicationPolicy = {
  identity: "natural",
  references: [
    { columns: ["project_item_id"], targetTable: "project_item", targetColumns: ["id"] },
    {
      columns: ["preferred_content_id"],
      targetTable: "contents",
      targetColumns: ["id"],
      required: false,
    },
  ],
} satisfies TablePolicy;

export default {
  resource_blobs: {
    policy: { identity: "natural", appendOnly: true, codecs: { manifest: "resource-manifest@1" } },
  },
  resource_local_files: { policy: { scope: "local" } },
  web_link: {
    policy: { atomicGroups: [["url", "source_type"]] },
    pending: ["local来源的本机地址须规范资源化并确认拥有者，不能直接当远端可用地址"],
  },
  web_clip: {
    policy: webClipReplicationPolicy,
    pending: ["完整网页条目持有／移除及正文历史来源仍待接管"],
  },
  web_note: {
    policy: webNoteReplicationPolicy,
    pending: ["全部项目网页拥有者与笔记创建／删除的正文持有尚未接管"],
  },
  web_view_preference: {
    policy: webViewPreferenceReplicationPolicy,
    pending: ["偏好正文的归属校验与目标释放生命周期尚未装配"],
  },
  entity_lineage: {
    policy: entityLineageReplicationPolicy,
    pending: ["旧弱引用与所有实体类型出生边界尚未准备，不能凭当前同号对象推断历史目标"],
  },
  publish_selections: {
    policy: {
      identity: "keyed",
      identityKey: ["content_type", "content_id"],
      references: [
        {
          columns: ["content_id"],
          targetTable: "cards",
          targetColumns: ["id"],
          discriminator: "content_type",
          variants: { card: "cards", article: "articles", project: "project" },
          required: false,
        },
      ],
      atomicGroups: [["parent_path", "selected", "update_time"]],
    },
    pending: ["完整发布来源及目标配置边界尚未装配，接收选择不执行发布"],
  },
  publish_history: { pending: ["发布账目尚未绑定目标命名空间，跨端不能据其清理另一发布目标"] },
  resource_sync_blacklist: {
    pending: ["排除项仍以旧本机文件名寻址，目标归属及规范资源键尚未转换"],
  },
  transcriptions: {
    pending: ["源地址／宿主目标引用、规范资源、字节与正文拥有者及保留计数尚未装配"],
  },
} satisfies MainReplicationDeclarations;
