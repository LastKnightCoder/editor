import {
  createDatabaseItem,
  deleteDatabaseItem,
  listDatabaseItems,
} from "@/commands/database-item";
import { getDataTableDetail, updateDataTableChanges } from "@/commands/data-table";
import { updateQueryDefinition } from "@/commands/query-database";
import { getAllProjectItems } from "@/commands/project";
import { queryClient } from "@/queryClient";
import { bindDatabaseCommands } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import {
  builtInFieldModels,
  tableToMarkdown,
  tableRowTitles,
  type SelectOption,
} from "@tau/database/model";
import { desktopFieldModels } from "@/features/shared/database/desktopFieldModels";
import type { DataTable, DatabaseItemSummary, ProjectItem } from "@/types";
import type { ToolExecutionContext, ToolExecutionResult, ToolParameterSchema } from "@/types";
import type { MCPProviderDefinition } from "./types";
import {
  buildAddedColumns,
  buildCreateTableData,
  buildRowUpserts,
  MAX_WRITE_ROWS,
  type ColumnSpecInput,
  type RowUpsertInput,
} from "./data-table-write-normalize";
import { normalizeQueryDefinitionInput, runQueryInSandbox } from "./data-table-query-runner";

/** 消费的字段 model 登记：内置 + 桌面私有字段 */
const dataFieldModels = [...builtInFieldModels, ...desktopFieldModels];

const DEFAULT_MAX_ROWS = 100;
const MAX_ROWS_LIMIT = 500;

const tableCommands = {
  listDatabaseItems,
  createDatabaseItem,
  deleteDatabaseItem,
  getAllProjectItems,
  getDataTableDetail,
  updateDataTableChanges,
  updateQueryDefinition,
};

const clampMaxRows = (raw: unknown): number => {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_MAX_ROWS;
  return Math.min(Math.floor(value), MAX_ROWS_LIMIT);
};

function isActiveDatabase(databaseName?: string): boolean {
  if (!databaseName) return false;
  const active = useSettingStore.getState().setting.database.active;
  return active.replace(/\.db$/, "") === databaseName.replace(/\.db$/, "");
}

function invalidateDatabaseList(databaseName?: string) {
  if (isActiveDatabase(databaseName)) {
    void queryClient.invalidateQueries({ queryKey: ["databases", "list"] });
  }
}

function dataTableResult(
  context: ToolExecutionContext | undefined,
  payload: Record<string, unknown>
): ToolExecutionResult {
  return {
    content: JSON.stringify({ ...payload, databaseName: context?.databaseName }, null, 2),
    ...(payload.ok === false ? { metadata: { isError: true } } : {}),
  };
}

async function applyTableChanges(
  scoped: Pick<typeof tableCommands, "updateDataTableChanges">,
  input: Parameters<typeof updateDataTableChanges>[0]
): Promise<DataTable> {
  const saved = await scoped.updateDataTableChanges(input);
  if (!saved) throw new Error("数据表已被删除或不可写，当前修改尚未保存，请重新读取后重试");
  return saved;
}

function requirePositiveInt(raw: unknown, name: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} 必须是正整数`);
  }
  return value;
}

/** 逐表取列数、行数与查询元信息；单表读取失败不阻塞列表，返回 null */
async function loadTableSummaries(
  scoped: { getDataTableDetail: typeof getDataTableDetail },
  tableIds: number[]
): Promise<Map<number, Pick<DataTable, "columns" | "rows" | "query"> | null>> {
  const entries = await Promise.all(
    [...tableIds].map(async id => {
      try {
        const detail = await scoped.getDataTableDetail(id);
        return [
          id,
          detail.table
            ? {
                columns: detail.table.columns,
                rows: detail.table.rows,
                query: detail.table.query,
              }
            : null,
        ] as const;
      } catch {
        return [id, null] as const;
      }
    })
  );
  return new Map(entries);
}

/**
 * 关联格子只存目标行 id：导出前按目标表把 id 换成行标题，列按文本导出。
 * 目标表读不到时保留原值（model 会输出 id）。
 */
async function resolveRelationCells(
  scoped: { getDataTableDetail: typeof getDataTableDetail },
  table: Pick<DataTable, "columns" | "rows">
): Promise<Pick<DataTable, "columns" | "rows">> {
  const relations = table.columns.filter(column => column.type === "relation");
  if (!relations.length) return table;
  const targets = await loadTableSummaries(
    scoped,
    [
      ...new Set(
        relations.map(column => (column.config as { targetTableId?: number })?.targetTableId)
      ),
    ].filter((id): id is number => typeof id === "number")
  );
  const titleMaps = new Map(
    relations.map(column => {
      const target = targets.get((column.config as { targetTableId?: number })?.targetTableId ?? 0);
      const titles = target ? tableRowTitles(target, dataFieldModels) : new Map<string, string>();
      return [column.id, target ? titles : null] as const;
    })
  );
  return {
    columns: table.columns.map(column =>
      titleMaps.get(column.id) ? { ...column, type: "text", config: undefined } : column
    ),
    rows: table.rows.map(row => {
      const next = { ...row };
      for (const [columnId, titles] of titleMaps) {
        if (!titles) continue;
        const ids = Array.isArray(row[columnId]) ? (row[columnId] as unknown[]) : [];
        next[columnId] = ids
          .map(id => (typeof id === "string" ? titles.get(id) : undefined))
          .filter(Boolean)
          .join("、");
      }
      return next;
    }),
  };
}

/** 加载关联列的目标表标题映射，供写入行按标题匹配目标行 ID */
async function loadRelationTitleMaps(
  scoped: { getDataTableDetail: typeof getDataTableDetail },
  table: DataTable,
  inputs: RowUpsertInput[]
): Promise<Map<string, Map<string, string>>> {
  const writtenKeys = new Set(
    Array.isArray(inputs)
      ? inputs.flatMap(input =>
          input?.cells && typeof input.cells === "object"
            ? Object.entries(input.cells)
                .filter(
                  ([, value]) =>
                    value != null && value !== "" && (!Array.isArray(value) || value.length > 0)
                )
                .map(([key]) => key)
            : []
        )
      : []
  );
  const relations = table.columns.filter(
    column =>
      column.type === "relation" && (writtenKeys.has(column.id) || writtenKeys.has(column.title))
  );
  const result = new Map<string, Map<string, string>>();
  if (!relations.length) return result;
  const targetIds = [
    ...new Set(
      relations
        .map(column => (column.config as { targetTableId?: number } | undefined)?.targetTableId)
        .filter((id): id is number => typeof id === "number" && id > 0)
    ),
  ];
  const targets = new Map(
    await Promise.all(
      targetIds.map(async id => {
        const target = id === table.id ? table : (await scoped.getDataTableDetail(id)).table;
        if (!target || (target.refCount ?? 0) <= 0 || target.query) {
          throw new Error(`关联的目标数据表 tableId=${id} 不存在或不可写`);
        }
        return [id, target] as const;
      })
    )
  );
  for (const column of relations) {
    const targetId = (column.config as { targetTableId?: number } | undefined)?.targetTableId ?? 0;
    const target = targets.get(targetId);
    if (target) {
      result.set(column.id, tableRowTitles(target, dataFieldModels));
    }
  }
  return result;
}

function findDatabaseItemByTableId(
  databaseItems: DatabaseItemSummary[],
  tableId: number
): DatabaseItemSummary | null {
  return databaseItems.find(item => item.dataTableId === tableId) ?? null;
}

/** 数据表的可读标题：先匹配数据库页面条目，再匹配 refType=data-table 的项目条目 */
function titleOfTable(
  databaseItems: { title: string; dataTableId: number }[],
  projectItems: ProjectItem[],
  tableId: number
): string | null {
  const databaseItem = databaseItems.find(item => item.dataTableId === tableId);
  if (databaseItem) return databaseItem.title;
  return (
    projectItems.find(item => item.refType === "data-table" && item.refId === tableId)?.title ??
    null
  );
}

async function resolveTableMeta(
  scoped: {
    listDatabaseItems: typeof listDatabaseItems;
    getAllProjectItems: typeof getAllProjectItems;
  },
  tableId: number
): Promise<{ itemId: number | null; title: string | null }> {
  const [databaseItems, projectItems] = await Promise.all([
    scoped.listDatabaseItems().catch(() => [] as DatabaseItemSummary[]),
    scoped.getAllProjectItems().catch(() => [] as ProjectItem[]),
  ]);
  const dbItem = findDatabaseItemByTableId(databaseItems, tableId);
  return {
    itemId: dbItem?.id ?? null,
    title: titleOfTable(databaseItems, projectItems, tableId),
  };
}

function requireContextDatabase(context?: ToolExecutionContext): string {
  if (!context?.databaseName) {
    throw new Error("工具缺少数据库身份，请重新发起操作");
  }
  return context.databaseName;
}

const columnSpecItemSchema: ToolParameterSchema = {
  type: "object",
  properties: {
    title: { type: "string", description: "列标题。" },
    type: {
      type: "string",
      description:
        "列类型：text / number / select / multiSelect / date / checkbox / link / star（新增列还支持 progress / formula）。",
    },
    options: {
      type: "array",
      items: { type: "string" },
      description: "select 或 multiSelect 列的初始选项名称列表。",
    },
    isRange: { type: "boolean", description: "date 列是否开启结束日期区间。" },
    showTime: { type: "boolean", description: "date 列是否包含具体时间。" },
    formula: {
      type: "string",
      description:
        '仅 type="formula" 时必填：公式表达式源码，如 dateDiff(today(), [截止日期], "day")。',
    },
  },
  required: ["title", "type"],
};

const queryDefinitionSchema: ToolParameterSchema = {
  type: "object",
  properties: {
    language: {
      type: "string",
      enum: ["dsl", "javascript"],
      description: '查询语言："dsl" 或 "javascript"。',
    },
    code: { type: "string", description: "查询源码。" },
    params: { type: "object", description: "可选参数对象。" },
  },
  required: ["language", "code"],
};

export const dataTableToolsProvider: MCPProviderDefinition = {
  id: "data-table-tools",
  name: "数据表与实时查询工具",
  description:
    "列出、读取、创建、编辑和删除当前库的数据表与实时查询数据库，并提供沙箱试跑验证查询定义的能力。读取与操作数据表内容优先使用这里的工具，而不是直接读写 data_tables 的 JSON 列。",
  defaultEnabled: true,
  tools: () => [
    // ==================== 1. 只读工具（3 个） ====================
    {
      name: "list_data_tables",
      risk: "read",
      description:
        "列出当前库可访问的数据表与实时查询数据库：数据库页面条目与项目中 refType=data-table 的嵌入条目，返回条目标题、类型（table / query）、表 id、列数、行数与查询 revision。",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      executor: async (_args, context) => {
        const scoped = bindDatabaseCommands(
          { listDatabaseItems, getAllProjectItems, getDataTableDetail },
          context
        );
        const [databaseItems, projectItems] = await Promise.all([
          scoped.listDatabaseItems(),
          scoped.getAllProjectItems().catch(() => [] as ProjectItem[]),
        ]);
        const embeddedItems = projectItems.filter(item => item.refType === "data-table");
        const tableIds = [
          ...new Set([
            ...databaseItems.map(item => item.dataTableId),
            ...embeddedItems.map(item => item.refId),
          ]),
        ];
        const summaries = await loadTableSummaries(scoped, tableIds);

        const toEntry = (
          source: "database-item" | "project-item",
          itemId: number,
          title: string,
          dataTableId: number,
          rowCountFallback: number | null
        ) => {
          const info = summaries.get(dataTableId);
          const isQuery = Boolean(info?.query);
          return {
            source,
            kind: isQuery ? "query" : "table",
            itemId,
            title,
            dataTableId,
            columnCount: isQuery ? null : info ? info.columns.length : null,
            rowCount: isQuery ? null : info ? info.rows.length : rowCountFallback,
            ...(info?.query
              ? {
                  queryLanguage: info.query.definition.language,
                  queryRevision: info.query.revision,
                }
              : {}),
          };
        };

        return dataTableResult(context, {
          databaseItems: databaseItems.map(item =>
            toEntry("database-item", item.id, item.title, item.dataTableId, item.rowCount)
          ),
          projectItems: embeddedItems.map(item =>
            toEntry("project-item", item.id, item.title, item.refId, null)
          ),
        });
      },
    },
    {
      name: "read_data_table",
      risk: "read",
      description:
        "读取一张数据表或实时查询定义：普通表转成 Markdown 表格（含列 id/options，includeRowIds=true 时附带每行 rowId 供后续更新或删除）；实时查询表返回完整源码定义与 revision（试跑结果请调用 run_query_database）。",
      parameters: {
        type: "object",
        properties: {
          tableId: {
            type: "number",
            description: "数据表 id（list_data_tables 返回的 dataTableId）。",
          },
          viewId: {
            type: "number",
            description: "可选视图 id：只用该视图的列与行顺序，不应用筛选。",
          },
          maxRows: {
            type: "number",
            description: "可选返回行数上限，默认 100，最大 500。",
          },
          includeRowIds: {
            type: "boolean",
            description:
              "可选：普通表是否附带 rowIds 映射列表（更新或删除指定行前建议设为 true）。",
          },
        } as Record<string, ToolParameterSchema>,
        required: ["tableId"],
        additionalProperties: false,
      },
      executor: async (args, context) => {
        const tableId = Number(args.tableId);
        if (!Number.isInteger(tableId) || tableId <= 0) {
          return { content: "tableId 必须是正整数数据表 id。", isParameterError: true };
        }
        const scoped = bindDatabaseCommands(
          { getDataTableDetail, listDatabaseItems, getAllProjectItems },
          context
        );
        const detail = await scoped.getDataTableDetail(tableId);
        if (!detail.table) {
          return { content: `未找到数据表 tableId=${tableId}，请先用 list_data_tables 核对。` };
        }

        const table = detail.table;
        const orEmpty = <T>(source: string, read: Promise<T[]>) =>
          read.catch((error: unknown): T[] => {
            console.warn("[tool] 数据表关联项读取失败，按空结果返回", { tableId, source }, error);
            return [];
          });
        const [databaseItems, projectItems] = await Promise.all([
          orEmpty("databaseItems", scoped.listDatabaseItems()),
          orEmpty("projectItems", scoped.getAllProjectItems()),
        ]);
        const dbItem = findDatabaseItemByTableId(databaseItems, tableId);
        const title = titleOfTable(databaseItems, projectItems, tableId);

        // 实时查询表：返回源码定义与 revision，不把空的 data_tables.rows 误导为无数据
        if (table.query) {
          return dataTableResult(context, {
            kind: "query",
            tableId,
            itemId: dbItem?.id ?? null,
            title,
            query: {
              language: table.query.definition.language,
              code: table.query.definition.code,
              params: table.query.definition.params ?? {},
              revision: table.query.revision,
            },
            note: "这是实时查询数据库，结果仅在运行期计算；如需查看查询结果或验证修改，请调用 run_query_database。",
          });
        }

        let view = null;
        if (args.viewId !== undefined && args.viewId !== null) {
          const viewId = Number(args.viewId);
          if (!Number.isInteger(viewId) || viewId <= 0) {
            return { content: "viewId 若提供必须是正整数。", isParameterError: true };
          }
          view = detail.views.find(item => item.id === viewId) ?? null;
          if (!view) {
            return {
              content: `数据表 tableId=${tableId} 下不存在视图 viewId=${viewId}。`,
              isParameterError: true,
            };
          }
        }

        const maxRows = clampMaxRows(args.maxRows);
        const columns = table.columns.filter(column => column.type !== "lookup");
        const readable = await resolveRelationCells(scoped, { columns, rows: table.rows });
        const result = tableToMarkdown({
          columns: readable.columns,
          rows: readable.rows,
          columnOrder: view?.config?.columnOrder,
          rowOrder: view?.config?.rowOrder,
          models: dataFieldModels,
          maxRows,
        });

        const includeRowIds = Boolean(args.includeRowIds);
        const rowTitleMap = includeRowIds ? tableRowTitles(table, dataFieldModels) : null;

        return dataTableResult(context, {
          kind: "table",
          tableId,
          itemId: dbItem?.id ?? null,
          title,
          view: view ? { id: view.id, name: view.name, type: view.type } : null,
          columns: columns.map(column => {
            const opts = (column.config as { options?: SelectOption[] } | undefined)?.options;
            return {
              id: column.id,
              title: column.title,
              type: column.type,
              ...(column.isPrimary ? { isPrimary: true } : {}),
              ...(Array.isArray(opts) ? { options: opts.map(opt => opt.name) } : {}),
            };
          }),
          totalRows: result.totalRows,
          truncated: result.truncated,
          note: result.truncated
            ? `行数超过上限，仅返回前 ${Math.min(result.totalRows, maxRows)} 行。`
            : null,
          markdown: result.markdown,
          ...(includeRowIds && rowTitleMap
            ? {
                rows: table.rows.slice(0, maxRows).map(row => ({
                  rowId: row.id,
                  title: rowTitleMap.get(row.id) ?? row.id,
                })),
              }
            : {}),
        });
      },
    },
    {
      name: "run_query_database",
      risk: "read",
      description:
        "在隔离沙箱中只读试跑一条查询数据库（DSL 或 JavaScript），返回真实列结构、命中行数、前几行预览或精确解析/运行错误。可传 tableId 试跑已有查询表，或传 definition 试跑草稿（适用于独立查询表与正文 tau-query 块验证）。",
      parameters: {
        type: "object",
        properties: {
          tableId: {
            type: "number",
            description: "可选：已有实时查询表 id（与 definition 二选一）。",
          },
          definition: queryDefinitionSchema,
          maxRows: { type: "number", description: "可选返回预览行数上限，默认 50，最大 200。" },
        } as Record<string, ToolParameterSchema>,
        additionalProperties: false,
      },
      executor: async (args, context) => {
        requireContextDatabase(context);
        const scoped = bindDatabaseCommands(tableCommands, context);
        let definition;
        let tableId: number | null = null;
        let itemId: number | null = null;
        let title: string | null = null;

        if (args.definition !== undefined) {
          definition = normalizeQueryDefinitionInput(args.definition);
        } else if (args.tableId !== undefined) {
          tableId = requirePositiveInt(args.tableId, "tableId");
          const detail = await scoped.getDataTableDetail(tableId);
          if (!detail.table?.query) {
            return dataTableResult(context, {
              ok: false,
              kind: "query-run",
              tableId,
              error: `未找到实时查询表 tableId=${tableId}，请先用 list_data_tables 确认。`,
            });
          }
          definition = detail.table.query.definition;
          const meta = await resolveTableMeta(scoped, tableId);
          itemId = meta.itemId;
          title = meta.title;
        } else {
          return {
            content: "请提供 tableId 或 definition（二选一）。",
            isParameterError: true,
          };
        }

        const run = await runQueryInSandbox(definition, context, args.maxRows);
        if (!run.ok) {
          return dataTableResult(context, {
            ok: false,
            kind: "query-run",
            tableId,
            itemId,
            title,
            language: definition.language,
            code: definition.code,
            error: run.error,
          });
        }

        return dataTableResult(context, {
          ok: true,
          kind: "query-run",
          tableId,
          itemId,
          title,
          language: definition.language,
          code: definition.code,
          columns: run.columns,
          totalRows: run.totalRows,
          truncated: run.truncated,
          dependencies: run.dependencies,
          usesClock: run.usesClock,
          previewRows: run.previewRows,
          previewMarkdown: run.previewMarkdown,
        });
      },
    },

    // ==================== 2. 查询数据库写工具（2 个） ====================
    {
      name: "create_query_database",
      risk: "write",
      description:
        "新建一个独立的实时查询数据库。默认在落库前自动沙箱试跑验证（verify=true），验证失败时不落库并返回具体错误；验证通过后创建并立即可在数据库列表打开。",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "数据库名称。" },
          definition: queryDefinitionSchema,
          verify: {
            type: "boolean",
            description: "是否在保存前自动沙箱试跑校验，默认 true。",
          },
        } as Record<string, ToolParameterSchema>,
        required: ["title", "definition"],
        additionalProperties: false,
      },
      executor: async (args, context) => {
        const databaseName = requireContextDatabase(context);
        const title = typeof args.title === "string" ? args.title.trim() : "";
        if (!title) return { content: "title 不能为空。", isParameterError: true };
        const scoped = bindDatabaseCommands(tableCommands, context);
        const definition = normalizeQueryDefinitionInput(args.definition);
        const verify = args.verify !== false;

        let verifiedRun = null;
        if (verify) {
          const run = await runQueryInSandbox(definition, context, 20);
          if (!run.ok) {
            return dataTableResult(context, {
              ok: false,
              kind: "query-create",
              title,
              language: definition.language,
              code: definition.code,
              error: `保存前试跑未通过：${run.error}`,
            });
          }
          verifiedRun = run;
        }

        const created = await scoped.createDatabaseItem({ title, query: definition });
        invalidateDatabaseList(databaseName);

        return dataTableResult(context, {
          ok: true,
          kind: "query-create",
          itemId: created.id,
          tableId: created.dataTableId,
          title: created.title,
          language: definition.language,
          code: definition.code,
          revision: 1,
          verified: verify,
          ...(verifiedRun
            ? {
                totalRows: verifiedRun.totalRows,
                columns: verifiedRun.columns,
                dependencies: verifiedRun.dependencies,
                previewRows: verifiedRun.previewRows,
              }
            : {}),
        });
      },
    },
    {
      name: "update_query_database",
      risk: "write",
      description:
        "更新已有独立实时查询数据库的定义（源码 / 语言 / 参数）。默认先沙箱试跑校验（verify=true），并使用 expectedRevision 做乐观并发保护；保存后打开中的查询页面会自动刷新。",
      parameters: {
        type: "object",
        properties: {
          tableId: { type: "number", description: "实时查询表 id（dataTableId）。" },
          definition: queryDefinitionSchema,
          expectedRevision: {
            type: "number",
            description:
              "可选：期望的当前版本号（从 read_data_table 取得），缺省则读取最新 revision。",
          },
          verify: {
            type: "boolean",
            description: "是否在保存前自动沙箱试跑校验，默认 true。",
          },
        } as Record<string, ToolParameterSchema>,
        required: ["tableId", "definition"],
        additionalProperties: false,
      },
      executor: async (args, context) => {
        const databaseName = requireContextDatabase(context);
        const tableId = requirePositiveInt(args.tableId, "tableId");
        const definition = normalizeQueryDefinitionInput(args.definition);
        const verify = args.verify !== false;

        const scoped = bindDatabaseCommands(tableCommands, context);
        const detail = await scoped.getDataTableDetail(tableId);
        if (!detail.table?.query) {
          return dataTableResult(context, {
            ok: false,
            kind: "query-update",
            tableId,
            error: `未找到实时查询表 tableId=${tableId}（普通表不支持更新查询定义）。`,
          });
        }
        const meta = await resolveTableMeta(scoped, tableId);
        const expectedRevision =
          args.expectedRevision !== undefined
            ? requirePositiveInt(args.expectedRevision, "expectedRevision")
            : detail.table.query.revision;

        let verifiedRun = null;
        if (verify) {
          const run = await runQueryInSandbox(definition, context, 20);
          if (!run.ok) {
            return dataTableResult(context, {
              ok: false,
              kind: "query-update",
              tableId,
              itemId: meta.itemId,
              title: meta.title,
              language: definition.language,
              code: definition.code,
              error: `保存前试跑未通过：${run.error}`,
            });
          }
          verifiedRun = run;
        }

        const saved = await scoped.updateQueryDefinition({
          tableId,
          definition,
          expectedRevision,
        });
        invalidateDatabaseList(databaseName);

        return dataTableResult(context, {
          ok: true,
          kind: "query-update",
          tableId,
          itemId: meta.itemId,
          title: meta.title,
          language: saved.definition.language,
          code: saved.definition.code,
          revision: saved.revision,
          verified: verify,
          ...(verifiedRun
            ? {
                totalRows: verifiedRun.totalRows,
                columns: verifiedRun.columns,
                dependencies: verifiedRun.dependencies,
                previewRows: verifiedRun.previewRows,
              }
            : {}),
        });
      },
    },

    // ==================== 3. 普通数据表写与删除工具（6 个） ====================
    {
      name: "create_data_table",
      risk: "write",
      description:
        "新建一个独立普通数据表（首列自动作为主列），支持同时写入初始行。日期请传 YYYY-MM-DD，单选/多选传选项名（不存在的选项会自动创建）。如需公式列请在建表后调用 add_data_table_columns。",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "数据表名称。" },
          columns: {
            type: "array",
            items: columnSpecItemSchema,
            description: "列定义数组（第 1 列自动设为主列）。",
          },
          rows: {
            type: "array",
            items: { type: "object" },
            description: `可选初始行数组（每项是以列标题为键的可读值对象，单次最多 ${MAX_WRITE_ROWS} 行）。`,
          },
        } as Record<string, ToolParameterSchema>,
        required: ["title", "columns"],
        additionalProperties: false,
      },
      executor: async (args, context) => {
        const databaseName = requireContextDatabase(context);
        const title = typeof args.title === "string" ? args.title.trim() : "";
        if (!title) return { content: "title 不能为空。", isParameterError: true };

        const { columns, rows, createdOptions } = buildCreateTableData(
          (args.columns as ColumnSpecInput[]) ?? [],
          (args.rows as Record<string, unknown>[]) ?? []
        );

        const scoped = bindDatabaseCommands(tableCommands, context);
        const created = await scoped.createDatabaseItem({
          title,
          initialData: { columns, rows },
        });
        invalidateDatabaseList(databaseName);

        return dataTableResult(context, {
          ok: true,
          kind: "table-create",
          itemId: created.id,
          tableId: created.dataTableId,
          title: created.title,
          columnCount: columns.length,
          rowCount: rows.length,
          columns: columns.map(col => ({ id: col.id, title: col.title, type: col.type })),
          createdOptions,
        });
      },
    },
    {
      name: "upsert_data_table_rows",
      risk: "write",
      description:
        "向普通数据表新增行或按 rowId 局部更新行（单次最多 200 行）。cells 的键可写列标题或列 ID；单选/多选按选项名匹配且缺失时自动创建；日期写 YYYY-MM-DD；关联列可写目标行标题或 ID；不可直接写入公式列或引用列。",
      parameters: {
        type: "object",
        properties: {
          tableId: { type: "number", description: "目标普通数据表 id。" },
          rows: {
            type: "array",
            items: {
              type: "object",
              properties: {
                rowId: {
                  type: "string",
                  description: "可选：提供则更新该行，省略则新增一行。",
                },
                cells: {
                  type: "object",
                  description: "列标题（或列 ID）到可读值的映射。",
                },
              },
              required: ["cells"],
            },
            description: `要新增或更新的行列表（最多 ${MAX_WRITE_ROWS} 行）。`,
          },
        } as Record<string, ToolParameterSchema>,
        required: ["tableId", "rows"],
        additionalProperties: false,
      },
      executor: async (args, context) => {
        const databaseName = requireContextDatabase(context);
        const tableId = requirePositiveInt(args.tableId, "tableId");
        const scoped = bindDatabaseCommands(tableCommands, context);
        const detail = await scoped.getDataTableDetail(tableId);
        if (!detail.table) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-upsert-rows",
            tableId,
            error: `未找到数据表 tableId=${tableId}`,
          });
        }
        if (detail.table.query) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-upsert-rows",
            tableId,
            error:
              "实时查询表的行数据为只读，不能写入行；修改查询逻辑请调用 update_query_database。",
          });
        }

        const inputs = (args.rows as RowUpsertInput[]) ?? [];
        const relationTargets = await loadRelationTitleMaps(scoped, detail.table, inputs);
        const built = buildRowUpserts(detail.table, inputs, relationTargets);

        await applyTableChanges(scoped, {
          id: tableId,
          expectedColumns: detail.table.columns,
          requiredRelationTargets: built.requiredRelationTargets,
          ...(built.nextColumns ? { columns: built.nextColumns } : {}),
          rows: {
            upsert: built.upsert,
            remove: [],
            inserted: built.inserted,
            expected: built.expected,
          },
        });
        invalidateDatabaseList(databaseName);
        const meta = await resolveTableMeta(scoped, tableId);

        return dataTableResult(context, {
          ok: true,
          kind: "table-upsert-rows",
          tableId,
          itemId: meta.itemId,
          title: meta.title,
          addedCount: built.addedCount,
          updatedCount: built.updatedCount,
          createdOptions: built.createdOptions,
          items: built.summaries.slice(0, 8),
          totalAffected: built.summaries.length,
        });
      },
    },
    {
      name: "add_data_table_columns",
      risk: "write",
      description:
        "向普通数据表增量新增列（支持普通列与 formula 公式列；公式列会经统一公式解析与类型检查后写入）。",
      parameters: {
        type: "object",
        properties: {
          tableId: { type: "number", description: "目标普通数据表 id。" },
          columns: {
            type: "array",
            items: columnSpecItemSchema,
            description: "要新增的列定义数组。",
          },
        } as Record<string, ToolParameterSchema>,
        required: ["tableId", "columns"],
        additionalProperties: false,
      },
      executor: async (args, context) => {
        const databaseName = requireContextDatabase(context);
        const tableId = requirePositiveInt(args.tableId, "tableId");
        const scoped = bindDatabaseCommands(tableCommands, context);
        const detail = await scoped.getDataTableDetail(tableId);
        if (!detail.table) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-add-columns",
            tableId,
            error: `未找到数据表 tableId=${tableId}`,
          });
        }
        if (detail.table.query) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-add-columns",
            tableId,
            error: "实时查询表不支持直接新增列；请使用 update_query_database 修改查询投影列。",
          });
        }

        const specs = (args.columns as ColumnSpecInput[]) ?? [];
        const { added, nextColumns } = buildAddedColumns(
          detail.table.columns,
          specs,
          dataFieldModels
        );
        await applyTableChanges(scoped, {
          id: tableId,
          columns: nextColumns,
          expectedColumns: detail.table.columns,
          rows: { upsert: [], remove: [] },
        });
        invalidateDatabaseList(databaseName);
        const meta = await resolveTableMeta(scoped, tableId);

        return dataTableResult(context, {
          ok: true,
          kind: "table-add-columns",
          tableId,
          itemId: meta.itemId,
          title: meta.title,
          added: added.map((col, idx) => ({
            id: col.id,
            title: col.title,
            type: col.type,
            ...(col.type === "formula"
              ? {
                  formula: specs[idx]?.formula,
                  output: (col.config as { output?: string } | undefined)?.output,
                }
              : {}),
          })),
        });
      },
    },
    {
      name: "delete_data_table_rows",
      risk: "write",
      description:
        "按 rowId 列表从普通数据表删除指定行（单次最多 200 行，自动同步清理双向关联并走正文延迟回收）。请先用 read_data_table(includeRowIds=true) 核对 rowId。",
      parameters: {
        type: "object",
        properties: {
          tableId: { type: "number", description: "目标普通数据表 id。" },
          rowIds: {
            type: "array",
            items: { type: "string" },
            description: "要删除的行 ID 列表。",
          },
        } as Record<string, ToolParameterSchema>,
        required: ["tableId", "rowIds"],
        additionalProperties: false,
      },
      executor: async (args, context) => {
        const databaseName = requireContextDatabase(context);
        const tableId = requirePositiveInt(args.tableId, "tableId");
        const rawIds = Array.isArray(args.rowIds)
          ? [...new Set(args.rowIds.map(v => String(v ?? "").trim()).filter(Boolean))]
          : [];
        if (rawIds.length === 0) return { content: "rowIds 不能为空。", isParameterError: true };
        if (rawIds.length > MAX_WRITE_ROWS) {
          return { content: `单次最多删除 ${MAX_WRITE_ROWS} 行。`, isParameterError: true };
        }

        const scoped = bindDatabaseCommands(tableCommands, context);
        const detail = await scoped.getDataTableDetail(tableId);
        if (!detail.table) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-delete-rows",
            tableId,
            error: `未找到数据表 tableId=${tableId}`,
          });
        }
        if (detail.table.query) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-delete-rows",
            tableId,
            error: "实时查询表不支持删除行。",
          });
        }

        const existingMap = new Map(detail.table.rows.map(row => [row.id, row]));
        const titleMap = tableRowTitles(detail.table, dataFieldModels);
        const matchedRows = [];
        const missingIds: string[] = [];
        for (const id of rawIds) {
          const row = existingMap.get(id);
          if (row) matchedRows.push(row);
          else missingIds.push(id);
        }
        if (matchedRows.length === 0) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-delete-rows",
            tableId,
            error: `未找到任何待删除的行（rowIds=${rawIds.join(", ")}）。`,
          });
        }

        await applyTableChanges(scoped, {
          id: tableId,
          rows: {
            upsert: [],
            remove: matchedRows.map(row => row.id),
            expected: matchedRows,
          },
        });
        invalidateDatabaseList(databaseName);
        const meta = await resolveTableMeta(scoped, tableId);

        return dataTableResult(context, {
          ok: true,
          kind: "table-delete-rows",
          tableId,
          itemId: meta.itemId,
          title: meta.title,
          deletedCount: matchedRows.length,
          missingIds,
          items: matchedRows.slice(0, 8).map(row => ({
            rowId: row.id,
            title: titleMap.get(row.id) ?? row.id,
          })),
        });
      },
    },
    {
      name: "delete_data_table_columns",
      risk: "write",
      description: "从普通数据表删除指定的非主列（支持传列 ID 或唯一列标题，主列受保护不可删除）。",
      parameters: {
        type: "object",
        properties: {
          tableId: { type: "number", description: "目标普通数据表 id。" },
          columnIds: {
            type: "array",
            items: { type: "string" },
            description: "要删除的列 ID 或唯一列标题列表。",
          },
        } as Record<string, ToolParameterSchema>,
        required: ["tableId", "columnIds"],
        additionalProperties: false,
      },
      executor: async (args, context) => {
        const databaseName = requireContextDatabase(context);
        const tableId = requirePositiveInt(args.tableId, "tableId");
        const rawKeys = Array.isArray(args.columnIds)
          ? [...new Set(args.columnIds.map(v => String(v ?? "").trim()).filter(Boolean))]
          : [];
        if (rawKeys.length === 0)
          return { content: "columnIds 不能为空。", isParameterError: true };

        const scoped = bindDatabaseCommands(tableCommands, context);
        const detail = await scoped.getDataTableDetail(tableId);
        if (!detail.table) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-delete-columns",
            tableId,
            error: `未找到数据表 tableId=${tableId}`,
          });
        }
        if (detail.table.query) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-delete-columns",
            tableId,
            error: "实时查询表不支持删除列，请用 update_query_database 修改查询投影。",
          });
        }

        const toRemoveIds = new Set<string>();
        const removedCols = [];
        for (const key of rawKeys) {
          const byId = detail.table.columns.find(col => col.id === key);
          const byTitle = byId ? [] : detail.table.columns.filter(col => col.title === key);
          const target = byId ?? (byTitle.length === 1 ? byTitle[0] : null);
          if (!target) {
            throw new Error(
              byTitle.length > 1 ? `存在多个同名列「${key}」，请改传列 ID` : `未找到列「${key}」`
            );
          }
          if (target.isPrimary) {
            throw new Error(`主列「${target.title}」不可删除`);
          }
          if (!toRemoveIds.has(target.id)) {
            toRemoveIds.add(target.id);
            removedCols.push({ id: target.id, title: target.title, type: target.type });
          }
        }

        const nextColumns = detail.table.columns.filter(col => !toRemoveIds.has(col.id));
        await applyTableChanges(scoped, {
          id: tableId,
          columns: nextColumns,
          expectedColumns: detail.table.columns,
          rows: { upsert: [], remove: [] },
        });
        invalidateDatabaseList(databaseName);
        const meta = await resolveTableMeta(scoped, tableId);

        return dataTableResult(context, {
          ok: true,
          kind: "table-delete-columns",
          tableId,
          itemId: meta.itemId,
          title: meta.title,
          deletedColumns: removedCols,
        });
      },
    },
    {
      name: "delete_data_table",
      risk: "write",
      description:
        "删除一个独立数据库条目（普通表或实时查询表；仅允许删除数据库列表中的独立条目，不删除项目或正文内嵌入的数据表）。",
      parameters: {
        type: "object",
        properties: {
          itemId: {
            type: "number",
            description: "独立数据库条目 id（list_data_tables 返回的 itemId，与 tableId 二选一）。",
          },
          tableId: { type: "number", description: "数据表 id（dataTableId，与 itemId 二选一）。" },
        } as Record<string, ToolParameterSchema>,
        additionalProperties: false,
      },
      executor: async (args, context) => {
        const databaseName = requireContextDatabase(context);
        const scoped = bindDatabaseCommands(tableCommands, context);
        const items = await scoped.listDatabaseItems();

        let target: DatabaseItemSummary | undefined;
        if (args.itemId !== undefined) {
          const itemId = requirePositiveInt(args.itemId, "itemId");
          target = items.find(item => item.id === itemId);
        } else if (args.tableId !== undefined) {
          const tableId = requirePositiveInt(args.tableId, "tableId");
          target = items.find(item => item.dataTableId === tableId);
        } else {
          return { content: "请提供 itemId 或 tableId（二选一）。", isParameterError: true };
        }

        if (!target) {
          return dataTableResult(context, {
            ok: false,
            kind: "table-delete",
            error: "未找到对应的独立数据库条目（嵌入在项目或正文中的数据表不能用此工具删除）。",
          });
        }

        const deleted = await scoped.deleteDatabaseItem(target.id);
        if (!deleted) throw new Error("数据库条目已被删除，请重新读取后重试");
        invalidateDatabaseList(databaseName);

        return dataTableResult(context, {
          ok: true,
          kind: "table-delete",
          itemId: target.id,
          tableId: target.dataTableId,
          title: target.title,
          previousRowCount: target.rowCount,
        });
      },
    },
  ],
};
