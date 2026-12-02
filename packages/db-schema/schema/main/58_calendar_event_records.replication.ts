import type { MainReplicationDeclarations } from "../../main-replication";
import { sqlValue, type TablePolicy } from "../../replication";

export const calendarEventRecordPolicy: TablePolicy = {
  allocator: "calendar_event",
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
};
export default {
  calendar_event_records: {
    pending: ["用户日程规范权威、旧来源证明、正文持有与正式生产者尚未完成切换"],
    policy: { ...calendarEventRecordPolicy, scope: "local" },
  },
  calendar_event_origins: { policy: { scope: "projection" } },
} satisfies MainReplicationDeclarations;
