import type { MainReplicationDeclarations } from "../../main-replication";
import { sqlValue, type TablePolicy } from "../../replication";

export const vibeLearningResourceReplicationPolicy = {
  references: [
    { columns: ["project_id"], targetTable: "vibe_learning_project", targetColumns: ["id"] },
  ],
  atomicGroups: [
    [
      "original_path",
      "resource_type",
      "file_size",
      "duration",
      "source_type",
      "source_meta_info",
      "transcript_segments",
    ],
  ],
  columnScopes: { markdown_path: "local" },
} satisfies TablePolicy;

export const vibeLearningNoteReplicationPolicy = {
  references: [
    { columns: ["project_id"], targetTable: "vibe_learning_project", targetColumns: ["id"] },
    { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"], retains: true },
  ],
  atomicGroups: [["type", "content_id"]],
} satisfies TablePolicy;

export const vibeLearningQuizSetReplicationPolicy = {
  references: [
    { columns: ["project_id"], targetTable: "vibe_learning_project", targetColumns: ["id"] },
  ],
  jsonReferences: {
    resource_ids: [{ path: ["*"], targetTable: "vibe_learning_resources", required: false }],
  },
} satisfies TablePolicy;

export const vibeLearningQuizItemReplicationPolicy = {
  references: [{ columns: ["quiz_set_id"], targetTable: "vl_quiz_set", targetColumns: ["id"] }],
  atomicGroups: [["type", "prompt", "detail", "data", "difficulty"]],
  codecs: { tags: "set@1" },
} satisfies TablePolicy;

export const vibeLearningQuizRecordReplicationPolicy = {
  references: [
    { columns: ["quiz_set_id"], targetTable: "vl_quiz_set", targetColumns: ["id"] },
    { columns: ["project_id"], targetTable: "vibe_learning_project", targetColumns: ["id"] },
  ],
  jsonReferences: {
    answers: [{ path: ["*", "itemId"], targetTable: "vl_quiz_item", required: false }],
  },
  atomicGroups: [
    [
      "quiz_set_id",
      "project_id",
      "score",
      "correct_count",
      "total_count",
      "answers",
      "duration",
      "create_time",
    ],
  ],
} satisfies TablePolicy;

export const excerptReplicationPolicy = {
  identity: "keyed",
  identityKey: ["source_type", "external_id"],
  atomicGroups: [["source_key", "quote", "anchor", "location", "url", "source_time"]],
} as const;

export const webPageReplicationPolicy = {
  identity: "natural",
  atomicGroups: [["host", "page_title"]],
} as const;

export const wereadNotebookReplicationPolicy = {
  identity: "natural",
  atomicGroups: [
    ["chapter_highlights", "note_count", "bookmark_count", "synckey_highlights"],
    ["book_review", "review_count", "synckey_reviews"],
    [
      "reading_progress",
      "reading_time",
      "reading_book_date",
      "finished_date",
      "marked_status",
      "total_read_day",
      "continue_read_days",
      "reading_status",
      "last_read_date",
      "synckey_progress",
    ],
  ],
} as const;

export const walkTargetTables = {
  card: "cards",
  article: "articles",
  "project-item": "project_item",
  "diary-moment": "diary_segments",
  "pdf-annotation": "pdf_annotations",
} as const;
export const walkVisitsReplicationPolicy = {
  identity: "natural",
  references: [
    {
      columns: ["entity_id"],
      targetTable: "cards",
      targetColumns: ["id"],
      discriminator: "kind",
      variants: walkTargetTables,
      required: false,
    },
  ],
  codecs: { seen_count: "counter-zero@1", last_seen_time: "max-integer@1", muted: "max-integer@1" },
} satisfies TablePolicy;
export const walkDailyDeckReplicationPolicy = {
  identity: "natural",
  jsonReferences: {
    items: [
      {
        path: ["*", "ref", "id"],
        targetTable: "cards",
        discriminator: "kind",
        variants: walkTargetTables,
        required: false,
      },
    ],
  },
  atomicGroups: [["items", "cursor", "update_time"]],
} satisfies TablePolicy;

export default {
  walk_visits: {
    policy: walkVisitsReplicationPolicy,
    pending: ["旧足迹目标出生证据和全部实体类型接管仍未完成，不能以当前同号对象推断历史目标"],
  },
  walk_daily_decks: {
    policy: walkDailyDeckReplicationPolicy,
    pending: ["旧牌堆目标出生证据、全部类型及移动读取入口尚未接管"],
  },
  flashcard_decks: {
    policy: { atomicGroups: [["meta"]] },
    pending: ["牌组meta中的完整来源引用及全部生产者尚未核验"],
  },
  flashcards: {
    policy: {
      references: [{ columns: ["deck_id"], targetTable: "flashcard_decks", targetColumns: ["id"] }],
      atomicGroups: [["type", "prompt", "detail", "data", "difficulty"], ["schedule_seed"]],
      codecs: { tags: "set@1" },
      columnScopes: {
        due_time: "projection",
        last_review_time: "projection",
        review_count: "projection",
        memory_stability: "projection",
        memory_difficulty: "projection",
        status: "projection",
        reference_summary: "projection",
      },
      columnDefaults: { due_time: sqlValue(0n) },
    },
    pending: ["旧排期共同起点、题面／答案内资源与实体、全部写入口及普通移动宿主尚未接管"],
  },
  flashcard_reviews: {
    policy: {
      atomicGroups: [
        [
          "card_id",
          "deck_id",
          "rating",
          "review_time",
          "interval",
          "stability",
          "difficulty",
          "notes",
          "schedule_version",
        ],
      ],
    },
    pending: ["旧评分与共同排期起点的边界准备、全部复习与撤销入口尚未装配"],
  },
  flashcard_references: {
    policy: {
      references: [
        { columns: ["card_id"], targetTable: "flashcards", targetColumns: ["id"] },
        { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"], retains: true },
      ],
      atomicGroups: [["content_id", "ref_type", "title"]],
    },
    pending: ["全部自定义正文拥有者、引用更换／释放及历史资源准备尚未接管"],
  },
  vibe_learning_resources: {
    policy: vibeLearningResourceReplicationPolicy,
    pending: ["来源多态快照中的宿主引用、本机原文件和转换材料尚未规范资源化"],
  },
  vl_note: {
    policy: vibeLearningNoteReplicationPolicy,
    pending: ["学习笔记的全部正文生产者、持有与完整历史资源生命周期尚未接管"],
  },
  vl_quiz_set: {
    policy: vibeLearningQuizSetReplicationPolicy,
    pending: ["全部资源类型与项目级联删除的业务发布边界尚未装配"],
  },
  vl_quiz_item: {
    policy: vibeLearningQuizItemReplicationPolicy,
    pending: ["内联题面／解析／答案中的资源及内嵌实体引用尚未类型化"],
  },
  vl_quiz_record: {
    policy: vibeLearningQuizRecordReplicationPolicy,
    pending: ["全部题型userAnswer中的资源与实体语义尚未核验，当前结果允许来源删除"],
  },
  excerpt: {
    policy: excerptReplicationPolicy,
  },
  excerpt_provider: { policy: { identity: "natural" } },
  web_page: {
    policy: webPageReplicationPolicy,
  },
  weread_notebook: { policy: wereadNotebookReplicationPolicy },
  weread_config: { policy: { scope: "local" } },
  todo_group: {
    policy: {
      slotKey: "system_type",
      atomicGroups: [["is_system", "system_type"]],
      triggerRoles: {
        dc_task_group_delete: "notification",
        dc_task_group_insert: "notification",
        dc_task_group_update: "notification",
        dc_todo_group_delete: "notification",
        dc_todo_group_insert: "notification",
        dc_todo_group_update: "notification",
        trg_plugin_create_todo_list_delete: "projection",
      },
    },
  },
  todo_item: {
    pending: ["截止／周期任务的日历权威与全部写入口尚未装配"],
    policy: {
      slotKey: "document_task_origin",
      references: [
        { columns: ["group_id"], targetTable: "todo_group", targetColumns: ["id"] },
        { columns: ["parent_id"], targetTable: "todo_item", targetColumns: ["id"] },
        {
          columns: ["description_content_id"],
          targetTable: "contents",
          targetColumns: ["id"],
          retains: true,
          emptyValues: [[sqlValue(0n)]],
        },
      ],
      hierarchy: { parent: "parent_id", partition: ["group_id"] },
      atomicGroups: [
        ["is_completed", "completed_at"],
        ["group_id", "parent_id", "sort_index"],
        ["type", "start_at", "due_at", "remind_before"],
      ],
      codecs: { tags: "set@1" },
      triggerRoles: {
        dc_todo_item_delete: "notification",
        dc_todo_item_insert: "notification",
        dc_todo_item_meta_update: "notification",
        dc_todo_item_update: "notification",
        trg_item_reminder_todo_delete: "fact",
        trg_item_reminder_todo_reset: "fact",
        trg_plugin_create_todo_delete: "projection",
      },
    },
  },
  todo_note_link: {
    policy: {
      slotKey: "document_task_origin",
      references: [
        { columns: ["todo_id"], targetTable: "todo_item", targetColumns: ["id"] },
        { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"], retains: true },
      ],
      atomicGroups: [["title", "type"]],
      triggerRoles: {
        dc_todo_note_link_delete: "notification",
        dc_todo_note_link_insert: "notification",
        dc_todo_note_link_update: "notification",
      },
    },
  },
  doc_task_settings: {
    pending: ["全部正文任务出生证据、旧转出来源准备与日历副作用发布边界尚未接管"],
    policy: {
      identity: "keyed",
      identityKey: ["content_id", "task_id", "kind"],
      references: [
        { columns: ["content_id"], targetTable: "contents", targetColumns: ["id"] },
        {
          columns: ["todo_item_id"],
          targetTable: "todo_item",
          targetColumns: ["id"],
          required: false,
        },
      ],
      atomicGroups: [["todo_item_id", "create_time"]],
      triggerRoles: {
        dc_task_source_doc_task_settings_insert: "notification",
        dc_task_source_doc_task_settings_update: "notification",
        dc_task_source_doc_task_settings_delete: "notification",
      },
    },
  },
  doc_task_group_names: {
    pending: ["旧名称缺失目标的出生证据、全部正文分组token和自动改名生命周期尚未接管"],
    policy: {
      identity: "natural",
      references: [
        {
          columns: ["group_id", "group_created_at"],
          targetTable: "todo_group",
          targetColumns: ["id", "create_time"],
          required: false,
        },
      ],
    },
  },
  todo_recurrence: {
    pending: ["规则变更与历史分段／发生例外的一致提交尚未接入发布策略"],
    policy: {
      identity: "keyed",
      identityKey: ["todo_item_id"],
      references: [{ columns: ["todo_item_id"], targetTable: "todo_item", targetColumns: ["id"] }],
      atomicGroups: [
        [
          "type",
          "interval",
          "weekdays",
          "month_day",
          "year_month",
          "year_day",
          "exclude_holidays",
          "start_date",
          "end_date",
          "max_occurrences",
        ],
      ],
      triggerRoles: {
        dc_todo_recurrence_delete: "notification",
        dc_todo_recurrence_insert: "notification",
        dc_todo_recurrence_update: "notification",
      },
    },
  },
  todo_recurrence_completion: {
    pending: ["完成／跳过与发生例外状态的同源权威尚未统一"],
    policy: {
      identity: "keyed",
      identityKey: ["recurrence_id", "scheduled_date"],
      references: [
        { columns: ["recurrence_id"], targetTable: "todo_recurrence", targetColumns: ["id"] },
      ],
      atomicGroups: [["completed_at", "skipped"]],
      triggerRoles: {
        dc_todo_recurrence_completion_delete: "notification",
        dc_todo_recurrence_completion_insert: "notification",
        dc_todo_recurrence_completion_update: "notification",
      },
    },
  },
  todo_calendar_mapping: {
    pending: ["同一发生实例的派生日程映射身份与权威尚未统一"],
    policy: {
      references: [
        { columns: ["todo_item_id"], targetTable: "todo_item", targetColumns: ["id"] },
        { columns: ["calendar_event_id"], targetTable: "calendar_event", targetColumns: ["id"] },
      ],
      atomicGroups: [["sync_type", "recurrence_date"]],
      triggerRoles: {
        dc_todo_calendar_mapping_delete: "notification",
        dc_todo_calendar_mapping_insert: "notification",
        dc_todo_calendar_mapping_update: "notification",
        trg_calendar_todo_record_guard: "guard",
        trg_calendar_todo_record_update_guard: "guard",
        trg_calendar_todo_record_source: "fact",
        trg_calendar_todo_record_update: "fact",
      },
    },
  },
  calendar_group: {
    policy: {
      slotKey: "system_key",
      references: [
        { columns: ["parent_group_id"], targetTable: "calendar_group", targetColumns: ["id"] },
      ],
      hierarchy: { parent: "parent_group_id" },
      atomicGroups: [["parent_group_id", "order_index"]],
      triggerRoles: {
        dc_calendar_group_delete: "notification",
        dc_calendar_group_insert: "notification",
        dc_calendar_group_update: "notification",
      },
    },
  },
  calendar: {
    policy: {
      slotKey: "system_key",
      references: [
        { columns: ["group_id"], targetTable: "calendar_group", targetColumns: ["id"] },
        {
          columns: ["description_content_id"],
          targetTable: "contents",
          targetColumns: ["id"],
          emptyValues: [[sqlValue(0n)]],
        },
      ],
      atomicGroups: [["group_id", "order_index"]],
      triggerRoles: {
        dc_calendar_delete: "notification",
        dc_calendar_insert: "notification",
        dc_calendar_update: "notification",
        trg_plugin_create_calendar_delete: "projection",
      },
    },
  },
  calendar_event: {
    pending: ["周期实例与派生日程的权威、时间一致性及全部写入口尚未装配"],
    policy: {
      references: [
        { columns: ["calendar_id"], targetTable: "calendar", targetColumns: ["id"] },
        { columns: ["todo_item_id"], targetTable: "todo_item", targetColumns: ["id"] },
        {
          columns: ["detail_content_id"],
          targetTable: "contents",
          targetColumns: ["id"],
          emptyValues: [[sqlValue(0n)]],
        },
      ],
      atomicGroups: [
        [
          "start_date",
          "end_date",
          "start_time",
          "end_time",
          "all_day",
          "start_utc_ms",
          "end_utc_ms",
          "start_time_zone",
          "end_time_zone",
        ],
      ],
      triggerRoles: {
        calendar_time_legacy_edit: "guard",
        dc_calendar_event_delete: "notification",
        dc_calendar_event_insert: "notification",
        dc_calendar_event_update: "notification",
        dc_calendar_event_zone_update: "notification",
        trg_item_reminder_event_delete: "fact",
        trg_plugin_create_event_delete: "projection",
        trg_calendar_records_insert: "fact",
        trg_calendar_records_update: "fact",
        trg_calendar_records_plan_metadata: "fact",
        trg_calendar_records_plan_time_guard: "guard",
        trg_calendar_records_delete: "fact",
      },
    },
  },
  pomodoro_presets: { policy: { atomicGroups: [["mode", "duration_min"]] } },
  pomodoro_sessions: {
    pending: ["历史日程快照、运行中执行权、全部生产者及旧引用尚未完成装配"],
    policy: {
      codecs: { calendar_plan: "pomodoro-plan@1" },
      jsonReferences: {
        calendar_plan: [
          {
            path: ["*", "eventId"],
            targetTable: "calendar_event_records",
            relation: {
              table: "pomodoro_calendar_mapping",
              owner: "pomodoro_session_id",
              target: "calendar_event_id",
            },
          },
        ],
      },
      references: [
        { columns: ["preset_id"], targetTable: "pomodoro_presets", targetColumns: ["id"] },
        {
          columns: ["bound_event_id"],
          targetTable: "calendar_event_records",
          targetColumns: ["id"],
        },
        { columns: ["bound_todo_id"], targetTable: "todo_item", targetColumns: ["id"] },
      ],
      atomicGroups: [
        [
          "start_time",
          "end_time",
          "expected_ms",
          "focus_ms",
          "pause_total_ms",
          "pause_count",
          "pauses",
          "status",
          "calendar_plan",
        ],
        ["bound_event_id", "bound_todo_id", "bound_title"],
      ],
    },
  },
  pomodoro_calendar_mapping: {
    pending: ["历史日程来源证明、完整生命周期与两端原生写入口尚未统一"],
    policy: {
      unique: [["calendar_event_id"]],
      identity: "keyed",
      identityKey: ["pomodoro_session_id", "calendar_event_id"],
      references: [
        {
          columns: ["pomodoro_session_id"],
          targetTable: "pomodoro_sessions",
          targetColumns: ["id"],
        },
        {
          columns: ["calendar_event_id"],
          targetTable: "calendar_event_records",
          targetColumns: ["id"],
        },
      ],
      triggerRoles: {
        trg_calendar_pomodoro_record_guard: "guard",
        trg_calendar_pomodoro_record_update_guard: "guard",
        trg_calendar_pomodoro_record_source: "projection",
        trg_calendar_pomodoro_record_update: "projection",
      },
    },
  },
} satisfies MainReplicationDeclarations;
