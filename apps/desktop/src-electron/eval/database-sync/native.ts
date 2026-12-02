import { createRequire } from "node:module";

export type Cell = string | number | bigint | Uint8Array | null;
export type Row = Record<string, unknown>;
interface Statement {
  run(...params: Cell[]): unknown;
  get(...params: Cell[]): Row | undefined;
  all(...params: Cell[]): Row[];
  setReadBigInts(enabled: boolean): void;
}
export interface Session {
  changeset(): Uint8Array;
  close(): void;
}
export interface DatabaseSync {
  prepare(sql: string): Statement;
  exec(sql: string): void;
  close(): void;
  createSession(options?: { table?: string }): Session;
  applyChangeset(
    bytes: Uint8Array,
    options?: { filter?(table: string): boolean; onConflict?(reason: number): number }
  ): boolean;
}

// 仓库仍用 Node 20 类型；此处仅为实验约束已实测的 Node 24 内置 API，不升级全仓类型。
const loaded: unknown = createRequire(import.meta.url)("node:sqlite");
if (
  !loaded ||
  typeof loaded !== "object" ||
  !("DatabaseSync" in loaded) ||
  typeof loaded.DatabaseSync !== "function" ||
  !("constants" in loaded) ||
  !loaded.constants ||
  typeof loaded.constants !== "object"
)
  throw new Error("NODE_SQLITE_SESSION_UNAVAILABLE");
const constructor = loaded.DatabaseSync;
if (
  !["createSession", "applyChangeset", "prepare", "exec", "close"].every(
    name => typeof Reflect.get(constructor.prototype, name) === "function"
  )
)
  throw new Error("NODE_SQLITE_SESSION_UNAVAILABLE");
const values = loaded.constants;
function constant(name: string): number {
  const value: unknown = Reflect.get(values, name);
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new Error(`NODE_SQLITE_CONSTANT_MISSING:${name}`);
  return value;
}
export const DatabaseSync = constructor as new (path: string) => DatabaseSync;
export const constants = {
  SQLITE_CHANGESET_ABORT: constant("SQLITE_CHANGESET_ABORT"),
  SQLITE_CHANGESET_DATA: constant("SQLITE_CHANGESET_DATA"),
  SQLITE_CHANGESET_CONFLICT: constant("SQLITE_CHANGESET_CONFLICT"),
  SQLITE_CHANGESET_CONSTRAINT: constant("SQLITE_CHANGESET_CONSTRAINT"),
};
