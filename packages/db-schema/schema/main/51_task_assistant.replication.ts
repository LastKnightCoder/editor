import type { MainReplicationDeclarations } from "../../main-replication";

export default {
  task_assistant_content_pin: {
    policy: { scope: "local" },
    pending: [
      "本机撤销材料保留须纳入完整正文持有投影和回收边界，不能按另一设备的本机pin推断已保全",
    ],
  },
  task_assistant_operation: {
    pending: [
      "请求／快照／结果含任务出生引用和完整SQLite原行，运行中恢复执行权须留来源；跨端历史材料、幂等与安全撤销尚未分型，不能直接复制整行恢复",
    ],
  },
  doc_task_calendar_link: {
    pending: ["正文任务／系列出生证据、规范日程权威与全部日程生产者尚未统一"],
    policy: {
      identity: "natural",
      references: [
        { columns: ["calendar_event_id"], targetTable: "calendar_event", targetColumns: ["id"] },
        {
          columns: ["content_id", "content_created_at"],
          targetTable: "contents",
          targetColumns: ["id", "create_time"],
        },
      ],
      atomicGroups: [
        [
          "content_id",
          "content_created_at",
          "task_id",
          "series_id",
          "occurrence_date",
          "create_time",
        ],
      ],
      triggerRoles: {
        dc_doc_task_calendar_link_insert: "notification",
        dc_doc_task_calendar_link_update: "notification",
        dc_doc_task_calendar_link_delete: "notification",
      },
    },
  },
  todo_recurrence_projection_state: { policy: { scope: "projection" } },
  todo_schedule_occurrence: {
    pending: ["事件所属待办、系列生命期校验及全部安排生产者尚未统一"],
    policy: {
      identity: "natural",
      references: [
        { columns: ["calendar_event_id"], targetTable: "calendar_event", targetColumns: ["id"] },
        {
          columns: ["series_id"],
          targetTable: "todo_recurrence_history",
          targetColumns: ["series_id"],
        },
      ],
      atomicGroups: [["series_id", "occurrence_date"]],
      triggerRoles: {
        dc_todo_schedule_occurrence_delete: "notification",
        dc_todo_schedule_occurrence_insert: "notification",
        dc_todo_schedule_occurrence_update: "notification",
      },
    },
  },
  todo_recurrence_history: {
    pending: ["旧规则基线与未决历史引用保全、当前规则投影权威尚未统一"],
    policy: {
      identity: "keyed",
      identityKey: ["todo_item_id", "todo_created_at", "effective_date"],
      references: [{ columns: ["todo_item_id"], targetTable: "todo_item", targetColumns: ["id"] }],
      atomicGroups: [["rule_json"]],
      triggerRoles: {
        dc_todo_recurrence_history_delete: "notification",
        dc_todo_recurrence_history_insert: "notification",
        dc_todo_recurrence_history_update: "notification",
      },
    },
  },
  todo_occurrence_override: {
    pending: ["legacy series 编号需要同源迁移，发生状态与完成投影权威尚未统一"],
    policy: {
      identity: "natural",
      codecs: { state_json: "task-occurrence@2" },
      references: [
        {
          columns: ["todo_item_id", "todo_created_at", "series_id"],
          targetTable: "todo_recurrence_history",
          targetColumns: ["todo_item_id", "todo_created_at", "series_id"],
        },
      ],
      triggerRoles: {
        dc_todo_occurrence_override_delete: "notification",
        dc_todo_occurrence_override_insert: "notification",
        dc_todo_occurrence_override_update: "notification",
      },
    },
  },
  item_reminder: {
    policy: {
      identity: "natural",
      references: [
        {
          columns: ["owner_id"],
          targetTable: "todo_item",
          targetColumns: ["id"],
          discriminator: "owner_type",
          variants: { todo: "todo_item", event: "calendar_event" },
        },
      ],
      triggerRoles: {
        dc_item_reminder_delete: "notification",
        dc_item_reminder_insert: "notification",
        dc_item_reminder_update: "notification",
      },
    },
  },
} satisfies MainReplicationDeclarations;
