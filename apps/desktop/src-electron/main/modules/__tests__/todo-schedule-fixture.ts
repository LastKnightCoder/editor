import Database from "better-sqlite3";
import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import TodoGroupTable from "../tables/todo-group";
import TodoCalendarSyncTable from "../tables/todo-calendar-sync";

export function createTestDatabase(filename = ":memory:") {
  const db = new Database(filename);
  db.exec(MAIN_SCHEMA_SQL);
  TodoGroupTable.ensureSystemGroups(db);
  (TodoCalendarSyncTable as unknown as { cachedCalendars: unknown }).cachedCalendars = null;
  TodoCalendarSyncTable.ensureTodoCalendars(db);
  return db;
}
