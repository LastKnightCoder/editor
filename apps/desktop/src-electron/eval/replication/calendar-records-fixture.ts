import Database from "better-sqlite3";
import type { ReplicaCheckpoint, TablePolicy } from "@tau/db-schema/replication";
import declarations from "@tau/db-schema/schema/main/50_learning.replication";
import { calendarEventRecordPolicy } from "@tau/db-schema/schema/main/58_calendar_event_records.replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { calendarRecordProjection } from "@tau/database-replication/main/calendar-record-projection";
import CalendarEventTable from "../../main/modules/tables/calendar-event";
import TodoCalendarSyncTable from "../../main/modules/tables/todo-calendar-sync";
import type { TodoItem } from "@/types";
import { dateTime } from "../../main/modules/task-assistant/common";
import recoveryDeclarations from "@tau/db-schema/schema/main/57_recovery_records.replication";

const stores: ReplicaStore[] = [];
export function closeCalendarRecordReplicas() {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
}
export function calendarRecordPolicies(db: Database.Database) {
  const policies: Record<string, TablePolicy> = Object.fromEntries(
    readReplicationCatalog(db).map(table => [table.name, { scope: "local" }])
  );
  for (const name of [
    "calendar_group",
    "calendar",
    "todo_group",
    "todo_item",
    "pomodoro_presets",
    "pomodoro_sessions",
    "pomodoro_calendar_mapping",
  ] as const)
    policies[name] = declarations[name].policy;
  policies.calendar_event_records = calendarEventRecordPolicy;
  for (const name of ["recovery_records", "recovery_record_parts"] as const)
    policies[name] = recoveryDeclarations[name].policy;
  for (const [table, column] of [
    ["todo_item", "description_content_id"],
    ["calendar", "description_content_id"],
    ["calendar_event_records", "detail_content_id"],
  ]) {
    const policy = policies[table];
    policies[table] = {
      ...policy,
      columnScopes: { [column]: "local" },
      references: policy.references?.filter(reference => !reference.columns.includes(column)),
    };
  }
  for (const name of ["calendar_event", "calendar_event_origins", "todo_calendar_mapping"])
    policies[name] = { scope: "projection" };
  return policies;
}
export async function calendarRecordReplica(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  filename = ":memory:",
  options: {
    initialize?(db: Database.Database): void;
    fault?: { fail: boolean };
    seed?: boolean;
    eventWindow?: false;
  } = {}
) {
  const db = new Database(filename);
  ensureMainSchema(db);
  if (
    options.seed !== false &&
    !checkpoint &&
    !db.prepare("SELECT 1 FROM calendar WHERE title='record-calendar'").get()
  ) {
    db.exec(
      "INSERT INTO calendar_group(id,name,create_time,update_time)VALUES(1,'record-group',1,1); INSERT INTO calendar(id,title,color,group_id,create_time,update_time)VALUES(1,'record-calendar','blue',1,1,1); INSERT INTO todo_group(id,title,create_time,update_time)VALUES(1,'tasks',1,1); INSERT INTO todo_item(id,group_id,title,type,create_time,update_time)VALUES(1,1,'record-task','recurring',1,1)"
    );
    TodoCalendarSyncTable.getTodoCalendars(db);
  }
  options.initialize?.(db);
  const driver = new ReplicaDriver({}, db),
    policies = calendarRecordPolicies(db);
  try {
    const store = await ReplicaStore.open(
      driver,
      { source: "calendar-records", epoch: "epoch", actor },
      policies,
      checkpoint,
      undefined,
      standardReplicaCodecs,
      {
        eventWindow: options.eventWindow,
        projector: (database, profile) => {
          const projection = calendarRecordProjection(database, profile);
          return {
            tables: projection.tables,
            apply(changes) {
              const affected = projection.apply(changes);
              if (affected.length && options.fault?.fail)
                throw new Error("after-calendar-projection");
              return affected;
            },
          };
        },
      }
    );
    store.reconcile();
    stores.push(store);
    return { store, db: managedReplicaDatabase(store), policies };
  } catch (error) {
    driver.close();
    throw error;
  }
}
export type CalendarRecordReplica = Awaited<ReturnType<typeof calendarRecordReplica>>;
export function manualEvent(replica: CalendarRecordReplica, title = "manual") {
  const calendar = replica.db
    .prepare("SELECT id FROM calendar WHERE title='record-calendar'")
    .pluck()
    .get() as number;
  return CalendarEventTable.createEvent(
    replica.db,
    {
      calendarId: calendar,
      title,
      detailContentId: 0,
      startDate: dateTime("2026-02-01"),
      endDate: dateTime("2026-02-01"),
      startTime: 60,
      endTime: 120,
      color: null,
      allDay: false,
    },
    false
  );
}
export function marker(replica: CalendarRecordReplica, title?: string) {
  const query =
    title === undefined
      ? replica.db.prepare(
          "SELECT id,group_id,create_time,update_time,title FROM todo_item WHERE title LIKE 'record-task%' ORDER BY id LIMIT 1"
        )
      : replica.db.prepare(
          "SELECT id,group_id,create_time,update_time,title FROM todo_item WHERE title=?"
        );
  const row = (title === undefined ? query.get() : query.get(title)) as {
    id: number;
    group_id: number;
    create_time: number;
    update_time: number;
    title: string;
  };
  const item: TodoItem = {
    id: row.id,
    groupId: row.group_id,
    parentId: null,
    title: row.title,
    type: "recurring",
    descriptionContentId: 0,
    isCompleted: false,
    startAt: null,
    dueAt: null,
    remindBefore: null,
    completedAt: null,
    sortIndex: 0,
    isArchived: false,
    createTime: row.create_time,
    updateTime: row.update_time,
  };
  return TodoCalendarSyncTable.syncTodoItem(replica.db, {
    todoItem: item,
    recurrenceDate: dateTime("2026-02-01"),
  });
}
export async function exchangeCalendarRecords(
  left: CalendarRecordReplica,
  right: CalendarRecordReplica
) {
  for (const frame of left.store.frames().reverse()) await right.store.receive(frame);
  right.store.reconcile();
}
