import type Database from "better-sqlite3";
import { readDatabaseTables } from "./database-replication/driver";
import type { DatabaseReadResponse } from "../../../shared/database-reads";
import type { DatabaseConnection } from "@/types/database-connection";

const asynchronousHandlers = new WeakSet<object>();

/** 异步编排自行在最终写入处开启同步事务，不能跨 IPC 或网络等待持有事务。 */
export function asynchronousDatabaseCommand<A extends unknown[], R>(
  handler: (...args: A) => Promise<R>
): (...args: A) => Promise<R> {
  asynchronousHandlers.add(handler);
  return handler;
}

export function executeDatabaseCommand<A extends unknown[], R>(
  database: Database.Database,
  handler: (...args: A) => R,
  ...args: A
): R {
  if (asynchronousHandlers.has(handler)) return handler(...args);
  return database.transaction(() => handler(...args))();
}

function executeTrackedDatabaseCommand<A extends unknown[], R>(
  database: Database.Database,
  handler: (...args: A) => R,
  ...args: A
): { value: R; tables: readonly string[] | null } {
  if (asynchronousHandlers.has(handler)) return { value: handler(...args), tables: null };
  return readDatabaseTables(database, () => executeDatabaseCommand(database, handler, ...args));
}

export async function executeDatabaseCommandWithReads<A extends unknown[], R>(
  database: Database.Database,
  connection: DatabaseConnection,
  handler: (...args: A) => R,
  ...args: A
): Promise<DatabaseReadResponse<Awaited<R>>> {
  const tracked = executeTrackedDatabaseCommand(database, handler, ...args);
  return {
    databaseReadTracking: 1,
    receipt: { ...connection, tables: tracked.tables },
    value: await tracked.value,
  };
}
