import type { QueryClient, QueryFunctionContext, UseQueryOptions } from "@tanstack/react-query";
import type { DatabaseConnection } from "@/types/database-connection";
import type { DatabaseReadReceipt, DatabaseReplicaNotice } from "../../shared/database-reads";
import { bindDatabaseCommands } from "./command-context";

interface ReadState {
  readonly connection: DatabaseConnection;
  tables: ReadonlySet<string> | null;
  version: number;
  attempt: number;
  running?: number;
  dirty: boolean;
}
const databaseName = (name: string) => name.replace(/\.db$/, "");
const sameConnection = (left: DatabaseConnection, right: DatabaseConnection) =>
  databaseName(left.databaseName) === databaseName(right.databaseName) &&
  left.connectionId === right.connectionId;

class DatabaseQueryReads {
  readonly states = new Map<string, ReadState>();
  constructor(readonly client: QueryClient) {
    client.getQueryCache().subscribe(event => {
      const hash = event.query.queryHash;
      if (event.type === "removed") this.states.delete(hash);
      if (event.type === "updated" && event.action.type === "success") {
        const state = this.states.get(hash);
        if (state?.dirty && state.running === undefined)
          queueMicrotask(() => {
            if (this.states.get(hash) !== state || !state.dirty || state.running !== undefined)
              return;
            state.dirty = false;
            void client.invalidateQueries({ predicate: query => query.queryHash === hash });
          });
      }
    });
  }
  state(hash: string, connection: DatabaseConnection): ReadState {
    let state = this.states.get(hash);
    if (!state || !sameConnection(state.connection, connection)) {
      state = { connection, tables: null, version: 0, attempt: 0, dirty: false };
      this.states.set(hash, state);
    }
    return state;
  }
  async changed(notice: DatabaseReplicaNotice): Promise<void> {
    const affected = new Set<string>();
    for (const [hash, state] of this.states) {
      if (!sameConnection(state.connection, notice)) continue;
      state.version++;
      if (state.running !== undefined) {
        state.dirty = true;
      } else if (
        state.tables === null ||
        notice.tables.some(table => state.tables?.has(`main.${table}`) || state.tables?.has(table))
      )
        affected.add(hash);
    }
    if (affected.size)
      await this.client.invalidateQueries({ predicate: query => affected.has(query.queryHash) });
  }
}

const trackers = new WeakMap<QueryClient, DatabaseQueryReads>();
function tracker(client: QueryClient): DatabaseQueryReads {
  let value = trackers.get(client);
  if (!value) {
    value = new DatabaseQueryReads(client);
    trackers.set(client, value);
  }
  return value;
}
export function refreshDatabaseQueries(
  client: QueryClient,
  notice: DatabaseReplicaNotice
): Promise<void> {
  return tracker(client).changed(notice);
}

export type DatabaseQueryOptions<C extends object, T> = Omit<UseQueryOptions<T>, "queryFn"> & {
  queryFn(commands: C, context: QueryFunctionContext): T | Promise<T>;
};

export function databaseQueryFunction<C extends object, T, Context extends QueryFunctionContext>(
  client: QueryClient,
  connection: DatabaseConnection,
  commands: C,
  options: Pick<UseQueryOptions<T>, "queryKey" | "queryKeyHashFn">,
  queryFn: (commands: C, context: Context) => T | Promise<T>
): (context: Context) => Promise<T> {
  const reads = tracker(client);
  const hash = client.defaultQueryOptions({ ...options, queryFn: undefined }).queryHash;
  reads.state(hash, connection);
  return async context => {
    const state = reads.state(hash, connection),
      attempt = ++state.attempt,
      version = state.version;
    state.running = attempt;
    state.dirty = false;
    const tables = new Set<string>();
    let complete = true;
    const capture = (receipt: DatabaseReadReceipt) => {
      if (!sameConnection(connection, receipt)) throw new Error("读取依赖不属于当前资料库连接");
      if (receipt.tables === null) complete = false;
      else for (const table of receipt.tables) tables.add(table);
    };
    const bound = bindDatabaseCommands(commands, {
      ...connection,
      signal: context.signal,
      onDatabaseRead: capture,
    });
    try {
      const value = await queryFn(bound, context);
      context.signal.throwIfAborted();
      if (reads.states.get(hash) === state && state.running === attempt) {
        state.tables = complete ? tables : null;
        state.running = undefined;
        state.dirty ||= state.version !== version;
      }
      return value;
    } catch (error) {
      if (reads.states.get(hash) === state && state.running === attempt) {
        state.running = undefined;
        state.tables = null;
      }
      throw error;
    }
  };
}

export function databaseQueryOptions<C extends object, T>(
  client: QueryClient,
  connection: DatabaseConnection,
  commands: C,
  options: DatabaseQueryOptions<C, T>
): UseQueryOptions<T> {
  return {
    ...options,
    queryFn: databaseQueryFunction(client, connection, commands, options, options.queryFn),
  };
}
