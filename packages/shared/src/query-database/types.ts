import { queryJsonBytes } from "./json-bytes";

export type QueryValue =
  | null
  | string
  | number
  | boolean
  | QueryValue[]
  | { [key: string]: QueryValue };
export type QueryRecord = { id: string; [key: string]: QueryValue };
export type QueryColumnType =
  | "text"
  | "number"
  | "boolean"
  | "date"
  | "select"
  | "multiSelect"
  | "entity"
  | "json";
export type QuerySource =
  | "cards"
  | "articles"
  | "projects"
  | "documents"
  | "todos"
  | "calendar"
  | "diary"
  | "tables"
  | "whiteboards"
  | "notebooks"
  | "materials"
  | "chats"
  | "contents";

export interface QueryDefinition {
  version: 1;
  language: "dsl" | "javascript";
  code: string;
  params?: Record<string, QueryValue>;
}

export interface QueryColumn {
  key: string;
  title: string;
  type: QueryColumnType;
  options?: string[];
}

export interface QueryResult {
  columns: QueryColumn[];
  rows: QueryRow[];
}

export type QueryEntityRef =
  | {
      kind: "card" | "article" | "document" | "diary" | "diary-moment";
      id: string;
      createdAt?: number;
    }
  | { kind: "table-row"; tableId: number; rowId: string; createdAt?: number };

export type QueryDetailTarget =
  | { kind: "entity"; ref: QueryEntityRef }
  | { kind: "content"; ref: { contentId: number; createdAt: number } }
  /** 任务：key 为任务身份（独立待办或正文勾选项），周期任务带 `@YYYY-MM-DD` 发生日期 */
  | { kind: "task"; ref: { key: string } };

export interface QueryRow {
  id: string;
  values: Record<string, QueryValue>;
  detail?: QueryDetailTarget | null;
}

export interface QueryReadRequest {
  source: QuerySource;
  options?: Record<string, QueryValue>;
  cursor?: string;
}
export interface QueryReadPage {
  items: QueryRecord[];
  /** 数据源派生值依赖当前时间，宿主须登记时钟刷新。 */
  usesCurrentTime?: boolean;
  cursor?: string;
  fields?: QueryColumn[];
  /** 来源身份独立于业务字段，普通表中名为 detail 的列仍是用户数据。 */
  details?: Record<string, QueryDetailTarget | null>;
}
export interface QueryContext {
  now: number;
  today: string;
  timeZone: string;
  params: Record<string, QueryValue>;
  documentId?: string;
  projectId?: string;
}
export type QueryReader = (request: QueryReadRequest) => Promise<QueryReadPage>;

export const QUERY_LIMITS = {
  concurrency: 4,
  backlog: 64,
  resultRows: 20_000,
  readRows: 50_000,
  bytes: 16_000_000,
  timeoutMs: 15_000,
  codeLength: 100_000,
} as const;
export const DEFAULT_QUERY_CODE =
  'TABLE title AS "内容", tags AS "标签", updatedAt AS "更新时间"\nFROM cards\nWHERE hasTag("读书")\nSORT updatedAt DESC';

export function querySerializedBytes(value: unknown, limit = Infinity): number {
  return queryJsonBytes(value, limit);
}

export function readQueryDefinition(value: unknown): QueryDefinition {
  if (!value || typeof value !== "object") throw new Error("查询定义无效");
  const input = value as Record<string, unknown>;
  if (input.version !== 1 || !["dsl", "javascript"].includes(String(input.language)))
    throw new Error("不支持的查询语言或版本");
  if (typeof input.code !== "string" || input.code.length > QUERY_LIMITS.codeLength)
    throw new Error("查询代码必须是文本且不超过 100000 字符");
  if (
    input.params !== undefined &&
    (!input.params || typeof input.params !== "object" || Array.isArray(input.params))
  )
    throw new Error("查询参数必须是对象");
  return {
    version: 1,
    language: input.language as QueryDefinition["language"],
    code: input.code,
    ...(input.params ? { params: JSON.parse(JSON.stringify(input.params)) } : {}),
  };
}
