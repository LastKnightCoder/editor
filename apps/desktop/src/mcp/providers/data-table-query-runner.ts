/**
 * 查询数据库沙箱试跑器：与界面 QueryDatabasePanel 复用同一套隔离 Worker 执行器与数据源读取器，
 * 保证 AI 试跑结果与真实运行 100% 一致，且严格只读、无网络、有超时与内存预算。
 */
import {
  readQueryDefinition,
  type QueryColumn,
  type QueryDefinition,
  type QueryResult,
  type QuerySource,
  type QueryValue,
} from "@tau/shared/query-database";
import { retainQueryRuntime, startQuery } from "@tau/shared/query-database/client";
import { createQueryReader } from "@/features/shared/query-database/read";
import { getDatabaseConnection } from "@/services/command-context";
import type { ToolExecutionContext } from "@/types/tool";

export const DEFAULT_QUERY_PREVIEW_ROWS = 50;
export const MAX_QUERY_PREVIEW_ROWS = 200;
const CARD_PREVIEW_ROWS = 4;

export interface QuerySandboxRunSuccess {
  ok: true;
  columns: Array<{ key: string; title: string; type: string }>;
  totalRows: number;
  truncated: boolean;
  dependencies: QuerySource[];
  usesClock: boolean;
  /** 供聊天渲染器展示的前几行纯文本预览 */
  previewRows: Array<Record<string, string>>;
  /** 供模型阅读的完整 Markdown 表格（受 maxRows 限制） */
  previewMarkdown: string;
}

export interface QuerySandboxRunFailure {
  ok: false;
  error: string;
}

export type QuerySandboxRunResult = QuerySandboxRunSuccess | QuerySandboxRunFailure;

export function normalizeQueryDefinitionInput(raw: unknown): QueryDefinition {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("definition 必须是包含 language 与 code 的对象");
  }
  const obj = raw as Record<string, unknown>;
  const language = obj.language;
  if (language !== "dsl" && language !== "javascript") {
    throw new Error('definition.language 必须是 "dsl" 或 "javascript"');
  }
  const code = typeof obj.code === "string" ? obj.code.trim() : "";
  if (!code) {
    throw new Error("definition.code 不能为空");
  }
  const params =
    obj.params !== undefined
      ? obj.params && typeof obj.params === "object" && !Array.isArray(obj.params)
        ? (obj.params as Record<string, QueryValue>)
        : (() => {
            throw new Error("definition.params 必须是对象");
          })()
      : undefined;

  return readQueryDefinition({
    version: 1,
    language,
    code,
    ...(params ? { params } : {}),
  });
}

function formatQueryCellValue(value: unknown, column: QueryColumn): string {
  if (value === null || value === undefined) return "";
  if (column.type === "entity" && typeof value === "object") {
    const entity = value as { title?: unknown; id?: unknown; kind?: unknown };
    if (typeof entity.title === "string" && entity.title.trim()) return entity.title.trim();
    if (entity.id != null) return String(entity.id);
    return "";
  }
  if (column.type === "date") {
    if (typeof value === "number" && Number.isFinite(value)) {
      const d = new Date(value);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
    return String(value);
  }
  if (column.type === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map(item => (item == null ? "" : String(item)))
      .filter(Boolean)
      .join(", ");
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function escapeMd(text: string): string {
  const clean = text.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
  return clean.length > 160 ? `${clean.slice(0, 159)}…` : clean;
}

function formatQueryResultPreview(
  result: QueryResult,
  maxRows: number
): { previewRows: Array<Record<string, string>>; previewMarkdown: string; truncated: boolean } {
  const columns = result.columns;
  const shown = result.rows.slice(0, maxRows);
  const truncated = result.rows.length > maxRows;

  const previewRows = shown.slice(0, CARD_PREVIEW_ROWS).map(row => {
    const record: Record<string, string> = {};
    for (const col of columns) {
      record[col.key] = formatQueryCellValue(row.values[col.key], col);
    }
    return record;
  });

  if (columns.length === 0) {
    return { previewRows, previewMarkdown: "", truncated };
  }
  const header = `| ${columns.map(col => escapeMd(col.title || col.key)).join(" | ")} |`;
  const sep = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = shown.map(
    row =>
      `| ${columns.map(col => escapeMd(formatQueryCellValue(row.values[col.key], col))).join(" | ")} |`
  );
  return {
    previewRows,
    previewMarkdown: [header, sep, ...body].join("\n"),
    truncated,
  };
}

/** 在桌面端隔离 Worker 沙箱里执行一次查询定义并返回预览或精确错误 */
export async function runQueryInSandbox(
  definition: QueryDefinition,
  context: ToolExecutionContext | undefined,
  maxRowsRaw?: unknown
): Promise<QuerySandboxRunResult> {
  if (!context?.databaseName) {
    return { ok: false, error: "缺少数据库上下文，无法执行查询试跑" };
  }
  const maxRowsNum = Number(maxRowsRaw);
  const maxRows =
    Number.isFinite(maxRowsNum) && maxRowsNum > 0
      ? Math.min(Math.floor(maxRowsNum), MAX_QUERY_PREVIEW_ROWS)
      : DEFAULT_QUERY_PREVIEW_ROWS;

  context.signal?.throwIfAborted();
  const release = retainQueryRuntime();
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(context.signal?.reason);

  const dependencies = new Set<QuerySource>();
  let usesClock = false;

  try {
    context.signal?.addEventListener("abort", onParentAbort, { once: true });
    if (context.signal?.aborted) onParentAbort();
    controller.signal.throwIfAborted();
    const connectionId =
      (context as { connectionId?: string }).connectionId ??
      getDatabaseConnection(context.databaseName)?.connectionId;
    const read = createQueryReader(context.databaseName, connectionId, controller.signal);
    const now = new Date();
    const running = startQuery({
      definition,
      context: {
        now: now.getTime(),
        today: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        params: definition.params ?? {},
      },
      read,
      onDependency: source => dependencies.add(source),
      onClock: () => {
        usesClock = true;
      },
    });

    const onAbort = () => running.cancel();
    controller.signal.addEventListener("abort", onAbort, { once: true });
    if (controller.signal.aborted) onAbort();
    let result: QueryResult;
    try {
      result = await running.result;
      controller.signal.throwIfAborted();
    } finally {
      controller.signal.removeEventListener("abort", onAbort);
    }

    const { previewRows, previewMarkdown, truncated } = formatQueryResultPreview(result, maxRows);
    return {
      ok: true,
      columns: result.columns.map(col => ({ key: col.key, title: col.title, type: col.type })),
      totalRows: result.rows.length,
      truncated,
      dependencies: [...dependencies],
      usesClock,
      previewRows,
      previewMarkdown,
    };
  } catch (error) {
    controller.signal.throwIfAborted();
    return {
      ok: false,
      error: error instanceof Error && error.message ? error.message : String(error),
    };
  } finally {
    context.signal?.removeEventListener("abort", onParentAbort);
    controller.abort();
    release();
  }
}
