import type Database from "better-sqlite3";
import {
  isQuerySource,
  QUERY_LIMITS,
  querySerializedBytes,
  readQueryDefinition,
  legacyQueryDetail,
  type QueryColumnType,
  type QueryDefinition,
  type QueryReadPage,
  type QueryReadRequest,
  type QueryRecord,
  type QuerySource,
  type QueryValue,
} from "@tau/shared/query-database";
import {
  FORMULA_TYPE,
  LOOKUP_TYPE,
  RELATION_TYPE,
  createTableRowDeriver,
  createFormulaBudget,
  joinText,
  hasTimeDependentFormula,
  formatScalar,
  formulaConfigOf,
  isFormulaCell,
  isLookupCell,
  lookupConfigOf,
  relationTargetIds,
  relationIdsOf,
  relationTitlesOf,
  type ColumnDef,
  type RelatedTable,
  type RelatedTables,
  type RowData,
} from "@tau/database/model";
import { dataFieldModels } from "./field-models";
import EntitySearchTable from "./entity-search";
import {
  CONTENT_LINK_TYPE,
  collectContentLinkRefs,
  normalizeContentLinkItems,
} from "@/features/shared/database/plugins/ContentLinkPlugin/model";
import type { ResolvedContentLink } from "@/features/shared/database/plugins/ContentLinkPlugin/types";
import PluginDataTable from "./plugin-data";
import PluginReadonlyTable from "./plugin-data-readonly";
import type { PluginDataEntity, PluginReadonlyEntity } from "@/types/plugin-data";
import { basename } from "node:path";
import { readProjectDocuments, readQueryDiary } from "../query-database-sources";
import { readQueryDetail } from "../query-database-detail";
import { asynchronousDatabaseCommand } from "../database-command";
import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import Operation from "./operation";

const entities: Partial<Record<QuerySource, PluginDataEntity>> = {
  cards: "card",
  articles: "article",
  documents: "document",
  projects: "project",
  whiteboards: "whiteboard",
};
const readonlyEntities: Partial<Record<QuerySource, PluginReadonlyEntity>> = {
  notebooks: "notebook",
  materials: "material",
  chats: "chat-session",
};
const numeric = (value: unknown, name: string) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`${name} 无效`);
  return number;
};

const RELATED_SQL_BATCH = 500;
const MAX_QUERY_TABLES = 1000;
const MAX_QUERY_EVALUATIONS = 500_000;

interface StoredTable {
  id: number;
  columns: string;
  rows: string;
}

function parseStoredArray<T>(raw: string, tableId: number, field: string): T[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as T[];
  } catch {
    throw new Error(`数据库 ${tableId} 的${field}数据损坏`);
  }
  throw new Error(`数据库 ${tableId} 的${field}数据不是数组`);
}

/** 单次读取独占快照和预算；只在求值实际访问另一张表时扩展。 */
function createTableSnapshot(db: Database.Database, source: StoredTable) {
  const tables = new Map<number, RelatedTable>();
  const missing = new Set<number>();
  const contentLinkCache = new Map<string, ResolvedContentLink>();
  let bytes = 0;
  let rowCount = 0;
  let usesCurrentTime = false;
  const add = (record: StoredTable): RelatedTable => {
    bytes += Buffer.byteLength(record.columns) + Buffer.byteLength(record.rows);
    if (bytes > QUERY_LIMITS.bytes) throw new Error("查询数据库依赖过多或体积过大，请缩小范围");
    const columns = parseStoredArray<ColumnDef>(record.columns, record.id, "列").filter(column => {
      if (
        !column ||
        typeof column.id !== "string" ||
        typeof column.type !== "string" ||
        typeof column.title !== "string"
      )
        throw new Error(`数据库 ${record.id} 的列定义损坏`);
      return record.id !== source.id || column.id !== "id";
    });
    const rows = parseStoredArray<RowData>(record.rows, record.id, "行");
    rowCount += rows.length;
    if (rowCount > QUERY_LIMITS.readRows) throw new Error("查询数据库及其依赖行数过多，请缩小范围");
    const ids = new Set<string>();
    for (const row of rows) {
      if (!row || typeof row.id !== "string" || !row.id || ids.has(row.id))
        throw new Error(`数据库 ${record.id} 的行身份无效或重复`);
      ids.add(row.id);
    }
    usesCurrentTime ||= hasTimeDependentFormula(columns);
    const refs = collectContentLinkRefs(columns, rows).filter(
      ref => !contentLinkCache.has(`${ref.kind}:${ref.id}`)
    );
    if (refs.length) {
      const fetched = EntitySearchTable.resolveBatch(db, { refs });
      for (const [key, entry] of Object.entries(fetched)) contentLinkCache.set(key, entry);
    }
    const table = { id: record.id, title: "", columns, rows };
    tables.set(record.id, table);
    return table;
  };
  const load = (ids: readonly number[]) => {
    const pending = [...new Set(ids)].filter(id => !tables.has(id) && !missing.has(id));
    if (tables.size + missing.size + pending.length > MAX_QUERY_TABLES)
      throw new Error("查询数据库依赖过多，请缩小范围");
    for (let start = 0; start < pending.length; start += RELATED_SQL_BATCH) {
      const batch = pending.slice(start, start + RELATED_SQL_BATCH);
      const marks = batch.map(() => "?").join(",");
      const sizes = db
        .prepare(
          `SELECT t.id, length(CAST(t.columns AS BLOB))+length(CAST(t.rows AS BLOB)) AS bytes
         FROM data_tables t LEFT JOIN data_table_queries q ON q.table_id=t.id
         WHERE t.ref_count>0 AND q.table_id IS NULL AND t.id IN (${marks})`
        )
        .all(...batch) as Array<{ id: number; bytes: number }>;
      if (bytes + sizes.reduce((sum, record) => sum + record.bytes, 0) > QUERY_LIMITS.bytes)
        throw new Error("查询数据库依赖体积过大，请缩小范围");
      const found = db
        .prepare(
          `SELECT t.id, t.columns, t.rows FROM data_tables t
         LEFT JOIN data_table_queries q ON q.table_id=t.id
         WHERE t.ref_count>0 AND q.table_id IS NULL AND t.id IN (${marks})`
        )
        .all(...batch) as StoredTable[];
      const foundIds = new Set(found.map(record => record.id));
      for (const record of found) add(record);
      for (const id of batch) if (!foundIds.has(id)) missing.add(id);
    }
  };
  const table = add(source);
  load(
    relationTargetIds(
      table.columns.filter(
        column =>
          column.type === RELATION_TYPE &&
          table.rows.some(row => relationIdsOf(row[column.id]).length > 0)
      )
    )
  );
  const related: RelatedTables = {
    selfId: source.id,
    budget: createFormulaBudget(MAX_QUERY_EVALUATIONS, QUERY_LIMITS.bytes),
    tables,
    missing,
    resolveTable: id => {
      load([id]);
      return tables.get(id);
    },
  };
  const models = dataFieldModels.map(model =>
    model.type === CONTENT_LINK_TYPE
      ? {
          ...model,
          toText: (value: RowData[string]) =>
            joinText(
              EntitySearchTable.resolveContentLinkTitles(
                db,
                normalizeContentLinkItems(value),
                contentLinkCache
              ),
              "、",
              related.budget
            ),
        }
      : model
  );
  return { table, related, models, contentLinkCache, usesCurrentTime: () => usesCurrentTime };
}

export default class DataTableQueryTable {
  static getListenEvents() {
    return {
      "data-table-query:read": asynchronousDatabaseCommand(
        async (db: Database.Database, request: QueryReadRequest) => this.read(db, request)
      ),
      "data-table-query:update": asynchronousDatabaseCommand(
        async (
          db: Database.Database,
          input: Parameters<typeof this.update>[1],
          ctx?: CommandContext
        ) => this.update(db, input, ctx)
      ),
      "data-table-query:detail": (
        db: Database.Database,
        target: Parameters<typeof readQueryDetail>[1]
      ) => readQueryDetail(db, target),
    };
  }
  static get(db: Database.Database, tableId: number) {
    const record = db
      .prepare("SELECT definition, revision FROM data_table_queries WHERE table_id=?")
      .get(tableId) as { definition: string; revision: number } | undefined;
    return record
      ? {
          definition: readQueryDefinition(JSON.parse(record.definition)),
          revision: record.revision,
        }
      : undefined;
  }
  static attach(db: Database.Database, tableId: number, input: QueryDefinition) {
    const definition = readQueryDefinition(input);
    db.prepare(
      "INSERT INTO data_table_queries(table_id,definition,revision,update_time) VALUES (?,?,1,?)"
    ).run(tableId, JSON.stringify(definition), Date.now());
  }
  static assertWritable(db: Database.Database, tableId: number) {
    if (this.get(db, tableId)) throw new Error("查询数据库只读，请修改查询定义");
  }
  static update(
    db: Database.Database,
    input: { tableId: number; definition: QueryDefinition; expectedRevision: number },
    ctx: CommandContext = fallbackCommandContext
  ) {
    const definition = readQueryDefinition(input.definition);
    const saved = db.transaction(() => {
      const now = Date.now();
      const change = db
        .prepare(
          "UPDATE data_table_queries SET definition=?,revision=revision+1,update_time=? WHERE table_id=? AND revision=? AND EXISTS(SELECT 1 FROM data_tables WHERE id=table_id AND ref_count>0)"
        )
        .run(JSON.stringify(definition), now, input.tableId, input.expectedRevision);
      if (!change.changes) throw new Error("查询定义已被修改或删除，请重新读取后重试");
      db.prepare("UPDATE data_tables SET update_time=? WHERE id=?").run(now, input.tableId);
      Operation.insertOperation(db, "data-table", "update", input.tableId, now);
      return this.get(db, input.tableId);
    })();
    ctx.broadcastAll("query-database:changed", {
      databaseName: basename(db.name),
      tableId: input.tableId,
    });
    return saved;
  }
  static read(
    db: Database.Database,
    request: QueryReadRequest
  ): QueryReadPage | Promise<QueryReadPage> {
    const attachDetails = (page: QueryReadPage): QueryReadPage => {
      if (page.details) return page;
      return {
        ...page,
        details: Object.fromEntries(
          page.items.map(item => [
            item.id,
            legacyQueryDetail([{ key: "source", title: "来源", type: "entity" }], item),
          ])
        ),
      };
    };
    const page = this.readPage(db, request);
    return page instanceof Promise ? page.then(attachDetails) : attachDetails(page);
  }
  private static readPage(
    db: Database.Database,
    request: QueryReadRequest
  ): QueryReadPage | Promise<QueryReadPage> {
    if (!isQuerySource(request?.source)) throw new Error("未知的数据来源");
    if (
      request.cursor !== undefined &&
      (typeof request.cursor !== "string" || request.cursor.length > 8192)
    )
      throw new Error("分页游标无效");
    const options = request.options ?? {};
    if (!options || typeof options !== "object" || Array.isArray(options))
      throw new Error("查询参数无效");
    const entity = entities[request.source];
    const readonlyEntity = readonlyEntities[request.source];
    const scope = { databaseName: basename(db.name) };
    if (request.source === "contents") {
      if (request.cursor) throw new Error("正文读取不使用游标");
      return PluginDataTable.content(db, {
        ...scope,
        contentId: numeric(options.contentId, "contentId"),
        createdAt: numeric(options.createdAt, "createdAt"),
        format: options.format === "nodes" ? "nodes" : "markdown",
      }).then(record => {
        if (!record || (!record.owners.length && !record.pluginOwners.length))
          throw new Error("正文不存在或没有可读取的所属对象");
        return {
          items: [
            {
              id: `${record.contentId}:${record.createdAt}`,
              markdown: record.markdown ?? null,
              nodes: record.nodes ? JSON.parse(JSON.stringify(record.nodes)) : null,
              wordCount: record.wordCount,
            },
          ],
          details: {
            [`${record.contentId}:${record.createdAt}`]: {
              kind: "content",
              ref: { contentId: record.contentId, createdAt: record.createdAt },
            },
          },
        };
      });
    }
    if (entity || readonlyEntity) {
      const query = {
        limit: 200,
        cursor: request.cursor,
        ...(typeof options.tag === "string" ? { tag: options.tag } : {}),
        ...(typeof options.updatedAfter === "number" ? { updatedAfter: options.updatedAfter } : {}),
        ...(typeof options.createdAfter === "number" ? { createdAfter: options.createdAfter } : {}),
      };
      if (readonlyEntity) {
        const page = PluginReadonlyTable.query(db, { ...scope, entity: readonlyEntity, query });
        return {
          items: page.items.map(item => JSON.parse(JSON.stringify(item)) as QueryRecord),
          cursor: page.cursor,
        };
      }
      if (!entity) throw new Error("数据来源无效");
      const page =
        entity === "document" && options.projectId !== undefined
          ? readProjectDocuments(
              db,
              scope,
              numeric(options.projectId, "项目"),
              options.deep !== false,
              request.cursor ? numeric(request.cursor, "游标") : 0,
              query
            )
          : PluginDataTable.query(db, { ...scope, entity, query });
      return {
        items: page.items.map(
          record =>
            ({
              ...record,
              ...(entity === "article"
                ? {
                    author:
                      (
                        db.prepare("SELECT author FROM articles WHERE id=?").get(record.id) as
                          | { author: string | null }
                          | undefined
                      )?.author ?? "",
                  }
                : {}),
              ...(entity === "document"
                ? {
                    parent:
                      "parent" in record
                        ? String(record.parent)
                        : ((
                            db
                              .prepare(
                                "SELECT group_concat(p.title,' / ') AS title FROM project_item d,json_each(d.parents) j JOIN project_item p ON p.id=j.value WHERE d.id=?"
                              )
                              .get(record.id) as { title: string | null } | undefined
                          )?.title ?? ""),
                  }
                : {}),
              id: `${entity}:${record.id}`,
              contentRef:
                record.contentId && record.contentCreatedAt
                  ? { contentId: record.contentId, createdAt: record.contentCreatedAt }
                  : null,
              source: {
                kind: entity,
                id: String(record.id),
                createdAt: record.createdAt,
                title: record.title,
              },
            }) as QueryRecord
        ),
        cursor: page.cursor,
      };
    }
    if (request.source === "diary") {
      const all = readQueryDiary(db);
      const offset = request.cursor ? numeric(request.cursor, "游标") : 0;
      return {
        items: all.slice(offset, offset + 200),
        ...(offset + 200 < all.length ? { cursor: String(offset + 200) } : {}),
      };
    }
    if (request.source === "tables") {
      return db.transaction(() => {
        const tableId = numeric(options.tableId, "tableId");
        if (this.get(db, tableId)) throw new Error("当前仅支持读取普通数据库");
        const size = db
          .prepare(
            "SELECT length(CAST(columns AS BLOB))+length(CAST(rows AS BLOB)) AS bytes FROM data_tables WHERE id=? AND ref_count>0"
          )
          .get(tableId) as { bytes: number } | undefined;
        if (size && size.bytes > QUERY_LIMITS.bytes) throw new Error("读取的数据过大，请缩小范围");
        const record = db
          .prepare("SELECT columns,rows,create_time FROM data_tables WHERE id=? AND ref_count>0")
          .get(tableId) as { columns: string; rows: string; create_time: number } | undefined;
        if (!record) throw new Error("数据库不存在");
        if (request.cursor) throw new Error("普通数据库按完整快照读取，不支持分页游标");
        const snapshot = createTableSnapshot(db, { id: tableId, ...record });
        const { columns, rows } = snapshot.table;
        if (rows.length * columns.length > MAX_QUERY_EVALUATIONS)
          throw new Error("查询数据库计算量过大，请缩小来源数据库规模");
        const typeMap: Record<string, QueryColumnType> = {
          text: "text",
          number: "number",
          checkbox: "boolean",
          date: "date",
          select: "select",
          multiSelect: "multiSelect",
          // 关联与关联内容按标题列出，查询里可按名字筛选
          relation: "multiSelect",
          [CONTENT_LINK_TYPE]: "multiSelect",
        };
        const queryColumnTypeOf = (column: ColumnDef): QueryColumnType => {
          if (column.type === FORMULA_TYPE) {
            const output = formulaConfigOf(column).output;
            return output === "number" ||
              output === "boolean" ||
              output === "date" ||
              output === "text"
              ? output
              : "text";
          }
          if (column.type === LOOKUP_TYPE) {
            return (lookupConfigOf(column).op ?? "show") === "show" ? "multiSelect" : "number";
          }
          return typeMap[column.type] ?? "json";
        };
        const deriveRow = createTableRowDeriver(columns, snapshot.related, snapshot.models, rows);
        const readCell = (column: ColumnDef, row: RowData): QueryValue => {
          if (column.type === RELATION_TYPE) {
            return relationTitlesOf(row, column.id).filter(Boolean);
          }
          if (column.type === LOOKUP_TYPE) {
            const raw = row[column.id];
            if ((lookupConfigOf(column).op ?? "show") === "show") {
              return isLookupCell(raw) && !raw.error ? (raw.displayValues ?? []) : [];
            }
            return isLookupCell(raw) &&
              !raw.error &&
              typeof raw.value === "number" &&
              Number.isFinite(raw.value)
              ? raw.value
              : null;
          }
          if (column.type === FORMULA_TYPE) {
            const raw = row[column.id];
            if (!isFormulaCell(raw) || raw.error || raw.value === null || raw.value === undefined) {
              return null;
            }
            const colType = queryColumnTypeOf(column);
            if (colType === "number") {
              return typeof raw.value === "number" && Number.isFinite(raw.value) ? raw.value : null;
            }
            if (colType === "boolean") {
              return typeof raw.value === "boolean" ? raw.value : null;
            }
            if (colType === "date") {
              return typeof raw.value === "number" &&
                Number.isFinite(raw.value) &&
                !Number.isNaN(new Date(raw.value).getTime())
                ? raw.value
                : null;
            }
            return formatScalar(raw.value, formulaConfigOf(column).output);
          }
          const model = snapshot.models.find(model => model.type === column.type);
          const stored = row[column.id];
          const value = ((model?.afterLoad
            ? model.afterLoad(stored, column.config, snapshot.related.budget)
            : stored) ?? null) as QueryValue;
          if (column.type === CONTENT_LINK_TYPE) {
            return EntitySearchTable.resolveContentLinkTitles(
              db,
              normalizeContentLinkItems(value),
              snapshot.contentLinkCache
            );
          }
          if (column.type === "number")
            return typeof value === "number" && Number.isFinite(value) ? value : null;
          if (column.type === "date") {
            const start =
              value && typeof value === "object" && !Array.isArray(value) ? value.start : value;
            return typeof start === "number" &&
              Number.isFinite(start) &&
              !Number.isNaN(new Date(start).getTime())
              ? start
              : null;
          }
          if (column.type === "select" || column.type === "multiSelect") {
            const config = column.config as
              | { options?: { id: string; name: string }[] }
              | undefined;
            const name = (id: QueryValue) =>
              config?.options?.find(option => option.id === id)?.name ?? String(id);
            return Array.isArray(value) ? value.map(name) : value === null ? null : name(value);
          }
          return value;
        };
        const page: QueryReadPage = {
          usesCurrentTime: snapshot.usesCurrentTime(),
          details: {},
          items: [],
          fields: [
            { key: "id", title: "编号", type: "text" },
            ...columns.map(column => ({
              key: column.id,
              title: column.title,
              type: queryColumnTypeOf(column),
            })),
          ],
        };
        let remainingBytes = QUERY_LIMITS.bytes - querySerializedBytes(page, QUERY_LIMITS.bytes);
        for (const source of rows) {
          const row = deriveRow(source);
          const item = {
            ...Object.fromEntries(columns.map(column => [column.id, readCell(column, row)])),
            id: source.id,
          };
          const detail = {
            kind: "entity" as const,
            ref: {
              kind: "table-row" as const,
              tableId,
              rowId: source.id,
              createdAt: record.create_time,
            },
          };
          remainingBytes -= querySerializedBytes(item, remainingBytes);
          // 条目与详情各自的分隔符、详情键和冒号也计入同一预算。
          remainingBytes -=
            querySerializedBytes(source.id, remainingBytes) + 1 + (page.items.length ? 2 : 0);
          remainingBytes -= querySerializedBytes(detail, remainingBytes);
          page.items.push(item);
          if (!page.details) throw new Error("查询详情容器缺失");
          Object.defineProperty(page.details, source.id, { value: detail, enumerable: true });
        }
        page.usesCurrentTime = snapshot.usesCurrentTime();
        querySerializedBytes(page, QUERY_LIMITS.bytes);
        return page;
      })();
    }
    throw new Error("待办和日程须通过对应业务查询读取");
  }
}
