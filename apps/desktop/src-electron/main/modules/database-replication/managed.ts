import type Database from "better-sqlite3";
import type { ReplicaStore } from "@tau/database-replication/store";
import type { ReplicationProfile } from "@tau/db-schema/replication";

const profileKey = Symbol("replica-profile");
const profiles = new WeakMap<Database.Database, ReplicationProfile>();

export function replicaDatabaseProfile(
  database: Database.Database
): ReplicationProfile | undefined {
  return profiles.get(database) ?? Reflect.get(database, profileKey);
}

/** 宿主只替换连接工厂的返回值，普通业务沿用原有 SQL／事务接口。 */
export function managedReplicaDatabase(store: ReplicaStore): Database.Database {
  const database = store.driver.db;
  profiles.set(database, store.profile);
  let depth = 0;
  let safeIntegers = false;
  const publicValue = (value: unknown): unknown => {
    if (typeof value === "bigint") return Number(value);
    if (Array.isArray(value)) return value.map(publicValue);
    if (value && typeof value === "object" && !ArrayBuffer.isView(value))
      return Object.fromEntries(
        Object.entries(value).map(([key, value]) => [key, publicValue(value)])
      );
    return value;
  };
  const write = <T>(body: () => T): T => {
    if (depth) return body();
    depth++;
    try {
      return store.write(() => body());
    } finally {
      depth--;
    }
  };
  const statements = new WeakMap<Database.Statement, Database.Statement>();
  const wrapStatement = (statement: Database.Statement): Database.Statement => {
    const cached = statements.get(statement);
    if (cached) return cached;
    const proxy = new Proxy(statement, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (["run", "get", "all", "iterate"].includes(String(key)) && !target.readonly) {
            if (key === "iterate")
              return write(() =>
                Array.from(Reflect.apply(value, target, args) as Iterable<unknown>)
              ).values();
            return write(() => Reflect.apply(value, target, args));
          }
          const result: unknown = Reflect.apply(value, target, args);
          return result === target ? proxy : result;
        };
      },
    });
    statements.set(statement, proxy);
    return proxy;
  };
  const proxy = new Proxy(database, {
    get(target, key) {
      if (key === profileKey) return store.profile;
      if (key === "prepare")
        return (sql: string) => wrapStatement(target.prepare(sql).safeIntegers(safeIntegers));
      if (key === "defaultSafeIntegers")
        return (value = true) => {
          if (typeof value !== "boolean") throw new TypeError("safeIntegers 必须是布尔值");
          safeIntegers = value;
          return proxy;
        };
      if (key === "pragma")
        return (...args: Parameters<Database.Database["pragma"]>) => {
          const result: unknown = target.pragma(...args);
          return safeIntegers ? result : publicValue(result);
        };
      if (key === "exec")
        return (sql: string) => {
          write(() => target.exec(sql));
          return proxy;
        };
      if (key === "transaction")
        return (body: (...args: unknown[]) => unknown) => {
          const execute = (
            mode: "default" | "deferred" | "immediate" | "exclusive",
            args: unknown[]
          ) =>
            write(() => {
              const transaction = target.transaction(() => body(...args));
              return mode === "default" ? transaction() : transaction[mode]();
            });
          const transaction = Object.assign((...args: unknown[]) => execute("default", args), {
            deferred: (...args: unknown[]) => execute("deferred", args),
            immediate: (...args: unknown[]) => execute("immediate", args),
            exclusive: (...args: unknown[]) => execute("exclusive", args),
          });
          return transaction;
        };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return proxy;
}
