import { hasDurableEntityHold } from "../durable-entity-holds";
import Database from "better-sqlite3";
import {
  DataTable,
  CreateDataTable,
  UpdateDataTable,
  PatchDataTableRow,
  ApplyDataTableChanges,
} from "@/types";
import { collectContentRefs, diffContentRefs } from "@tau/database/model";
import { dfs } from "@/utils/helper.ts";
import type { Descendant } from "slate";
import Operation from "./operation";
import DataTableViewTable from "./data-table-view";
import ContentTable from "./content";
import { ContentIdentityTable } from "./content-identity";
import type { DataTableTarget } from "@tau/shared/database-types";
import { dataFieldModels } from "./field-models";
import DataTableQueryTable from "./data-table-query";
import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import { basename } from "node:path";
import { asynchronousDatabaseCommand } from "../database-command";
import {
  collectRowReferenceChanges,
  assertRelationTargets,
  serializeRowReferenceUndo,
  restoreRowReferences,
  removeRowReferences,
  syncRelationWrite,
  type TableData,
} from "./data-table-relations";
import {
  assertTableChanges,
  assertTableReplacement,
  retainReverseColumns,
} from "./data-table-conflicts";

export default class DataTableTable {
  static getListenEvents() {
    return {
      "data-table:create": this.create.bind(this),
      "data-table:create-pending": this.createPending.bind(this),
      "data-table:update": this.update.bind(this),
      "data-table:patch-row": this.patchRow.bind(this),
      "data-table:apply-changes": asynchronousDatabaseCommand(
        async (db: Database.Database, input: ApplyDataTableChanges, ctx?: CommandContext) =>
          this.applyChanges(db, input, ctx)
      ),
      "data-table:get-by-id": this.getById.bind(this),
      "data-table:get-detail": this.getDetail.bind(this),
      "data-table:set-active-view": this.setActiveView.bind(this),
      "data-table:delete": this.remove.bind(this),
      "data-table:increment-ref-count": this.incrementRefCount.bind(this),
    } as const;
  }

  /**
   * 数据表当前引用的正文（多重集合）：单元格按字段 model 的 contentRefs 声明收集
   * （D-137），行 detailContentId 各计一次（D-136，持久化语义留在主进程侧）。
   */
  private static collectTableRefs(table: Pick<DataTable, "columns" | "rows">): Map<number, number> {
    const refs = collectContentRefs(table.columns, table.rows, dataFieldModels);
    for (const row of table.rows) {
      const contentId = row?.detailContentId;
      if (typeof contentId === "number" && Number.isInteger(contentId) && contentId > 0) {
        refs.set(contentId, (refs.get(contentId) ?? 0) + 1);
      }
    }
    return refs;
  }

  /** Release/restore ownership without materializing a large imported table in JavaScript. */
  private static storedContentRefs(db: Database.Database, id: number): Map<number, number> {
    const stored = db.prepare("SELECT columns FROM data_tables WHERE id=?").get(id) as
      | { columns: string }
      | undefined;
    const columns = JSON.parse(stored?.columns || "[]") as DataTable["columns"];
    const counted = columns.filter(column =>
      dataFieldModels.some(model => model.type === column.type && model.contentRefs)
    );
    const refs = new Map<number, number>();
    if (!counted.length) {
      const rows = db
        .prepare(`SELECT json_extract(j.value,'$.detailContentId')*1.0 AS id,count(*) AS n
        FROM data_tables t,json_each(t.rows) j WHERE t.id=? AND json_type(j.value,'$.detailContentId') IN ('integer','real')
        AND json_extract(j.value,'$.detailContentId')>0 AND round(json_extract(j.value,'$.detailContentId'))=json_extract(j.value,'$.detailContentId')
        GROUP BY json_extract(j.value,'$.detailContentId')`)
        .iterate(id) as Iterable<{ id: number; n: number }>;
      for (const row of rows) refs.set(row.id, row.n);
      return refs;
    }
    const rows = db
      .prepare("SELECT j.value FROM data_tables t,json_each(t.rows) j WHERE t.id=?")
      .iterate(id) as Iterable<{ value: string }>;
    for (const row of rows) {
      const current = this.collectTableRefs({ columns: counted, rows: [JSON.parse(row.value)] });
      for (const [contentId, count] of current)
        refs.set(contentId, (refs.get(contentId) ?? 0) + count);
    }
    return refs;
  }

  private static changeStoredContentRefs(db: Database.Database, id: number, retain: boolean) {
    const refs = this.storedContentRefs(db, id);
    for (const [contentId, count] of refs)
      for (let index = 0; index < count; index++)
        if (retain) ContentTable.retain(db, contentId);
        else ContentTable.releaseDeferred(db, contentId);
  }

  /**
   * 同一事务内按「写入前 vs 写入后」的正文引用差集同步：新增 retain（撤销待回收），
   * 减少 releaseDeferred（归零只登记不硬删）。调用方须保证表存活（ref_count > 0），
   * 已删除的表不持有任何引用（D-136）。
   */
  private static syncContentRefs(
    db: Database.Database,
    before: Pick<DataTable, "columns" | "rows"> | null,
    after: Pick<DataTable, "columns" | "rows"> | null
  ) {
    const beforeRefs = before ? this.collectTableRefs(before) : null;
    const afterRefs = after ? this.collectTableRefs(after) : null;
    const { retain, release } = diffContentRefs(beforeRefs ?? new Map(), afterRefs ?? new Map());
    retain.forEach(contentId => ContentTable.retain(db, contentId));
    release.forEach(contentId => ContentTable.releaseDeferred(db, contentId));
  }

  /**
   * 关联维护：同一事务内同步双向关联、建反向列，并清除指向已删行的引用。
   * 直接改写 after；返回被连带改写的其他表，写入提交后逐一广播。
   */
  private static applyRelations(
    db: Database.Database,
    id: number,
    before: TableData | null,
    after: TableData
  ): Set<number> {
    const touched = syncRelationWrite(db, id, before, after);
    const kept = new Set(after.rows.map(row => row.id));
    const removed = (before?.rows ?? []).map(row => row.id).filter(rowId => !kept.has(rowId));
    for (const other of removeRowReferences(db, id, removed, after)) touched.add(other);
    return touched;
  }

  private static broadcastChanged(
    db: Database.Database,
    ctx: CommandContext,
    ids: Iterable<number>
  ) {
    for (const tableId of ids)
      ctx.broadcastAll("query-database:changed", { databaseName: basename(db.name), tableId });
  }

  static parse(row: Record<string, unknown>): DataTable {
    return {
      id: row.id as number,
      createTime: row.create_time as number,
      updateTime: row.update_time as number,
      columns: JSON.parse((row.columns as string) || "[]"),
      rows: JSON.parse((row.rows as string) || "[]"),
      activeViewId: (row.active_view_id as number | null) ?? null,
      refCount: (row.ref_count as number | undefined) ?? 0,
    };
  }

  static getById(db: Database.Database, target: DataTableTarget): DataTable | null {
    const id = ContentIdentityTable.requireTarget(db, "data-table", target);
    const stmt = db.prepare(`SELECT * FROM data_tables WHERE id = ?`);
    const row = stmt.get(id);
    if (!row) return null;
    const table = this.parse(row as Record<string, unknown>);
    const query = DataTableQueryTable.get(db, id);
    return query ? { ...table, query } : table;
  }

  static getDetail(
    db: Database.Database,
    target: DataTableTarget,
    requestedRemovedIds?: string[] | CommandContext
  ): {
    table: DataTable | null;
    deleteImpact?: import("@/types/data-table-commands").DataTableDeleteImpact;
    views: ReturnType<typeof DataTableViewTable.listByTableId>;
  } {
    const id = ContentIdentityTable.requireTarget(db, "data-table", target);
    const table = this.getById(db, id);
    if (!table) {
      return { table: null, views: [] };
    }
    const views = DataTableViewTable.listByTableId(db, id);
    const removedIds = Array.isArray(requestedRemovedIds) ? requestedRemovedIds : undefined;
    const removed = new Set(removedIds);
    const references = removedIds ? collectRowReferenceChanges(db, id, removedIds, true) : [];
    const relationIds = new Set(
      references.flatMap(change => change.before.filter(rowId => removed.has(rowId)))
    );
    const titles = [...new Set(references.map(change => change.sourceId))].map(sourceId => {
      const item = db
        .prepare("SELECT title FROM database_item WHERE data_table_id = ? LIMIT 1")
        .get(sourceId) as { title: string } | undefined;
      return item?.title ?? "";
    });
    return {
      table,
      views,
      ...(removedIds
        ? {
            deleteImpact: {
              bodyCount: table.rows.filter(
                row =>
                  removed.has(row.id) &&
                  typeof row.detailContentId === "number" &&
                  row.detailContentId > 0
              ).length,
              relationRowCount: relationIds.size,
              relationTables: titles,
            },
          }
        : {}),
    };
  }

  static create(db: Database.Database, table: CreateDataTable): DataTable {
    return this.insert(db, table, 1);
  }

  private static insert(
    db: Database.Database,
    table: CreateDataTable,
    initialRefCount: number
  ): DataTable {
    if (initialRefCount !== 0 && initialRefCount !== 1) throw new Error("初始引用数无效");
    const stmt = db.prepare(`
      INSERT INTO data_tables (create_time, update_time, columns, rows, active_view_id, ref_count)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const now = Date.now();
    const res = stmt.run(
      now,
      now,
      JSON.stringify(table.columns || []),
      JSON.stringify(table.rows || []),
      table.activeViewId ?? null,
      initialRefCount
    );
    const id = Number(res.lastInsertRowid);
    Operation.insertOperation(db, "data-table", "insert", id, now);

    // 尚未挂接的表由正文关系首次提交时取得子正文持有。
    if (!initialRefCount)
      db.prepare("INSERT INTO data_table_pending_releases(table_id,released_at) VALUES (?,?)").run(
        id,
        now
      );
    if (initialRefCount)
      this.syncContentRefs(db, null, {
        columns: table.columns || [],
        rows: table.rows || [],
      });

    const view = DataTableViewTable.createDefaultView(
      db,
      id,
      table.columns || [],
      table.rows || []
    );

    const updateActiveViewStmt = db.prepare(
      `UPDATE data_tables SET active_view_id = ? WHERE id = ?`
    );
    updateActiveViewStmt.run(view.id, id);

    const result = this.getById(db, id);
    if (!result) {
      throw new Error(`Failed to create data table with id ${id}`);
    }
    return result;
  }

  static createPending(db: Database.Database) {
    if (!ContentIdentityTable.library(db)) throw new Error("资料库尚未完成身份基线升级");
    return db.transaction(() => {
      const table = this.insert(db, { columns: [], rows: [] }, 0);
      return { table, reference: ContentIdentityTable.reference(db, "data-table", table.id) };
    })();
  }

  static update(
    db: Database.Database,
    request: UpdateDataTable,
    ctx: CommandContext = fallbackCommandContext
  ): DataTable | null {
    let related = new Set<number>();
    const updated = db.transaction(() => {
      const table = {
        ...request,
        id: ContentIdentityTable.requireTarget(db, "data-table", request.id),
      };
      DataTableQueryTable.assertWritable(db, table.id);
      if (table.activeViewId != null)
        DataTableViewTable.assertBelongsTo(db, table.activeViewId, table.id);
      const stmt = db.prepare(`
      UPDATE data_tables SET
        update_time = ?,
        columns = ?,
        rows = ?,
        active_view_id = ?
      WHERE id = ?
    `);
      const now = Date.now();
      const before = this.getById(db, table.id);
      if (before) assertTableReplacement(before, request);
      const next = { columns: table.columns || [], rows: table.rows || [] };
      if (before) next.columns = retainReverseColumns(before.columns, next.columns);
      if (before && (before.refCount ?? 0) > 0)
        related = this.applyRelations(db, table.id, before, next);
      table.columns = next.columns;
      table.rows = next.rows;
      stmt.run(
        now,
        JSON.stringify(table.columns),
        JSON.stringify(table.rows),
        table.activeViewId ?? null,
        table.id
      );
      Operation.insertOperation(db, "data-table", "update", table.id, now);

      // 全量替换的引用差集：表存活才持有引用，已删除的表不同步（D-136）
      if (before && (before.refCount ?? 0) > 0) {
        this.syncContentRefs(db, before, {
          columns: table.columns || [],
          rows: table.rows || [],
        });
      }

      DataTableViewTable.syncViewsWithTable(db, table.id, table.columns || [], table.rows || []);

      return this.getById(db, table.id);
    })();
    if (updated) this.broadcastChanged(db, ctx, [updated.id, ...related]);
    return updated;
  }

  static patchRow(
    db: Database.Database,
    request: PatchDataTableRow,
    ctx: CommandContext = fallbackCommandContext
  ): boolean {
    let related = new Set<number>();
    const patched = db.transaction(() => {
      const input = {
        ...request,
        tableId: ContentIdentityTable.requireTarget(db, "data-table", request.tableId),
      };
      const stored = this.getById(db, input.tableId);
      if (!stored || (stored.refCount ?? 0) <= 0) return false;
      DataTableQueryTable.assertWritable(db, stored.id);
      const table = stored;
      const row = table.rows.find(item => item.id === input.rowId);
      if (!row) return false;
      const fields = Object.keys(input.patch).filter(field => field !== "id");
      if (!fields.length) return false;
      for (const field of fields) {
        if (field !== "detailContentId" && !table.columns.some(column => column.id === field))
          return false;
        if (!Object.hasOwn(input.expected, field)) return false;
        const actual = field === "detailContentId" ? row[field] || 0 : (row[field] ?? null);
        const expected =
          field === "detailContentId"
            ? input.expected[field] || 0
            : (input.expected[field] ?? null);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) return false;
      }
      const patch = Object.fromEntries(fields.map(field => [field, input.patch[field]]));
      const next = {
        columns: table.columns,
        rows: table.rows.map(item => (item.id === input.rowId ? { ...item, ...patch } : item)),
      };
      related = this.applyRelations(db, table.id, table, next);
      const { columns, rows } = next;
      const now = Date.now();
      db.prepare("UPDATE data_tables SET columns = ?, rows = ?, update_time = ? WHERE id = ?").run(
        JSON.stringify(columns),
        JSON.stringify(rows),
        now,
        table.id
      );
      Operation.insertOperation(db, "data-table", "update", table.id, now);
      // 补丁可能改 detailContentId 或 rich-text 单元格：同一事务内按差集同步引用（D-136）
      this.syncContentRefs(db, table, { columns, rows });
      return true;
    })();
    if (patched) {
      const tableId = ContentIdentityTable.requireTarget(db, "data-table", request.tableId);
      this.broadcastChanged(db, ctx, [tableId, ...related]);
    }
    return patched;
  }

  static applyChanges(
    db: Database.Database,
    request: ApplyDataTableChanges,
    ctx: CommandContext = fallbackCommandContext
  ): (DataTable & { undoReceipt?: string }) | null {
    let related = new Set<number>();
    const result = db.transaction(() => {
      const input = {
        ...request,
        id: ContentIdentityTable.requireTarget(db, "data-table", request.id),
      };
      const table = this.getById(db, input.id);
      if (!table || (table.refCount ?? 0) <= 0) return null;
      DataTableQueryTable.assertWritable(db, table.id);
      assertTableChanges(table, input);
      const removed = new Set(input.rows.remove);
      const inserted = new Set(input.rows.inserted ?? []);
      const patches = new Map(input.rows.upsert.map(row => [row.id, row]));
      const columns = input.columns
        ? retainReverseColumns(table.columns, input.columns)
        : table.columns;
      const removedColumns = table.columns.filter(
        column => !columns.some(next => next.id === column.id)
      );
      const rows = table.rows
        .filter(row => !removed.has(row.id))
        .map(row => {
          const patch = patches.get(row.id);
          patches.delete(row.id);
          const allowed = Object.fromEntries(
            Object.entries(patch ?? {}).filter(
              ([field]) =>
                field !== "id" &&
                (field === "detailContentId" || columns.some(column => column.id === field))
            )
          );
          const next = inserted.has(row.id) ? { ...row } : { ...row, ...allowed };
          for (const column of removedColumns) delete next[column.id];
          return next;
        });
      for (const [id, row] of patches) {
        if (inserted.has(id) && !removed.has(id)) rows.push(row);
      }
      const next = { columns, rows };
      assertRelationTargets(db, table.id, next, input.requiredRelationTargets);
      const referenceChanges = collectRowReferenceChanges(db, table.id, [...removed]);
      const restored = input.restore
        ? restoreRowReferences(
            db,
            table.id,
            rows.filter(row => !table.rows.some(old => old.id === row.id)).map(row => row.id),
            input.restore
          )
        : new Set<number>();
      related = this.applyRelations(db, table.id, table, next);
      for (const id of restored) related.add(id);
      const undo = serializeRowReferenceUndo(db, table.id, referenceChanges);
      const now = Date.now();
      db.prepare("UPDATE data_tables SET columns = ?, rows = ?, update_time = ? WHERE id = ?").run(
        JSON.stringify(next.columns),
        JSON.stringify(next.rows),
        now,
        table.id
      );
      // 删除行 / 删除列的正文引用随差集进入延迟回收，撤销重加即恢复（D-136）
      this.syncContentRefs(db, table, next);
      DataTableViewTable.syncViewsWithTable(db, table.id, next.columns, next.rows);
      Operation.insertOperation(db, "data-table", "update", table.id, now);
      const saved = this.getById(db, table.id);
      return saved ? { ...saved, ...(undo ? { undoReceipt: undo } : {}) } : null;
    })();
    // 协作正文的标题须在本地事务提交后再发布
    if (result) this.broadcastChanged(db, ctx, [result.id, ...related]);
    return result;
  }

  static remove(db: Database.Database, id: number): number {
    // 读-改-写同事务：剪切/删除数据库块只减引用（下限 0），撤销/粘贴经
    // incrementRefCount 复活，因此不硬删任何正文；引用由 >0 变 0 时才把当前
    // 全部引用交给延迟回收并登记表待回收（D-136）
    return db.transaction(() => {
      const table = db.prepare("SELECT ref_count FROM data_tables WHERE id=?").get(id) as
        | { ref_count: number }
        | undefined;
      const stmt = db.prepare(`
        UPDATE data_tables SET ref_count = MAX(ref_count - 1, 0) WHERE id = ?
      `);
      const changes = stmt.run(id).changes;

      Operation.insertOperation(db, "data-table", "delete", id, Date.now());

      if (table && table.ref_count === 1) {
        this.changeStoredContentRefs(db, id, false);
        db.prepare(
          "INSERT OR IGNORE INTO data_table_pending_releases (table_id, released_at) VALUES (?, ?)"
        ).run(id, Date.now());
      }

      return changes;
    })();
  }

  static incrementRefCount(db: Database.Database, id: number): number {
    // 读-改-写同事务：撤销/粘贴让已删除的表复活（0 变 1）时重新持有全部引用（D-136）
    return db.transaction(() => {
      const table = db.prepare("SELECT ref_count FROM data_tables WHERE id=?").get(id) as
        | { ref_count: number }
        | undefined;
      const stmt = db.prepare(`
        UPDATE data_tables SET ref_count = ref_count + 1 WHERE id = ?
      `);
      const changes = stmt.run(id).changes;

      if (changes > 0) {
        const updateTimeStmt = db.prepare(`UPDATE data_tables SET update_time = ? WHERE id = ?`);
        updateTimeStmt.run(Date.now(), id);
        // 只在恰好由 0 变 1 时复活：负计数（存量数据）加一后仍是已删除表，由回收对账归正
        if (table?.ref_count === 0) {
          this.changeStoredContentRefs(db, id, true);
          db.prepare("DELETE FROM data_table_pending_releases WHERE table_id = ?").run(id);
        }
      }

      return changes;
    })();
  }

  /**
   * 扫描全部正文中 database 节点按 tableId 的出现次数（一次调用只扫一遍，供
   * collectPendingTables 复用）。SQL 先按 LIKE 预筛可能含 database 块的正文，
   * 再 JSON 解析深度遍历；解析失败的正文跳过并告警（正文本身已不可读，不应
   * 因此永久阻塞表回收，详见 D-136）。
   */
  private static collectContentDatabaseNodeRefs(db: Database.Database): Map<number, number> {
    const counts = new Map<number, number>();
    let parseFailures = 0;
    const rows = db
      .prepare(`SELECT id, content FROM content_snapshots WHERE content LIKE '%"database"%'`)
      .all() as Array<{ id: number; content: string }>;
    for (const row of rows) {
      let nodes: Descendant[];
      try {
        nodes = JSON.parse(row.content) as Descendant[];
      } catch {
        parseFailures++;
        continue;
      }
      dfs(nodes, node => {
        const typed = node as { type?: unknown; tableId?: unknown };
        if (typed.type === "database" && typeof typed.tableId === "number") {
          counts.set(typed.tableId, (counts.get(typed.tableId) ?? 0) + 1);
        }
      });
    }
    if (parseFailures > 0)
      console.warn(`[data-table] ${parseFailures} 篇正文 JSON 解析失败，其数据库块引用未计入对账`);
    return counts;
  }

  /**
   * 回收引用归零且超过宽限期的数据表（D-136 追记）：
   * 1) 存量补登记：ref_count <= 0 且未登记的表从当下起算宽限期，负计数归 0（不释放
   *    正文——存量表不做对账，宁可泄漏）；
   * 2) 到期登记先按实际引用对账（database_item、project_item、正文 database 节点、
   *    extraTableRefs 协作私有块），仍被引用的按引用数复活并重新持有正文引用（计数
   *    漂移信号记日志），无引用才删除表与视图（正文引用在 1→0 时已释放，不重复处理）。
   * extraTableRefs 抛错说明协作引用无法确认，本次不删任何表。返回删除的表数。
   */
  static collectPendingTables(
    db: Database.Database,
    options: { now: number; graceMs: number; extraTableRefs?: () => Map<number, number> }
  ): number {
    const stockRows = db
      .prepare(
        `SELECT id, ref_count FROM data_tables
         WHERE ref_count <= 0
           AND NOT EXISTS (SELECT 1 FROM data_table_pending_releases WHERE table_id = data_tables.id)`
      )
      .all() as Array<{ id: number; ref_count: number }>;
    for (const row of stockRows) {
      db.transaction(() => {
        db.prepare(
          "INSERT OR IGNORE INTO data_table_pending_releases (table_id, released_at) VALUES (?, ?)"
        ).run(row.id, options.now);
        if (row.ref_count < 0)
          db.prepare("UPDATE data_tables SET ref_count = 0 WHERE id = ?").run(row.id);
      })();
    }

    const dueRows = db
      .prepare("SELECT table_id FROM data_table_pending_releases WHERE released_at <= ?")
      .all(options.now - options.graceMs) as Array<{ table_id: number }>;
    if (!dueRows.length) return 0;

    let extraRefs: Map<number, number>;
    try {
      extraRefs = options.extraTableRefs?.() ?? new Map();
    } catch (error) {
      console.warn("[data-table] 协作私有块不可用，本次跳过数据表回收", error);
      return 0;
    }
    const contentRefs = this.collectContentDatabaseNodeRefs(db);

    let collected = 0;
    for (const { table_id: id } of dueRows) {
      if (hasDurableEntityHold(db, "data-table", id)) continue;
      try {
        // better-sqlite3 事务可嵌套（自动降级为 savepoint），外层已有事务时也能安全调用
        collected += db.transaction(() => {
          const table = db.prepare("SELECT ref_count FROM data_tables WHERE id=?").get(id) as
            | { ref_count: number }
            | undefined;
          if (!table) {
            db.prepare("DELETE FROM data_table_pending_releases WHERE table_id = ?").run(id);
            return 0;
          }
          const databaseItemCount = (
            db
              .prepare("SELECT COUNT(*) AS count FROM database_item WHERE data_table_id = ?")
              .get(id) as { count: number }
          ).count;
          const projectItemCount = (
            db
              .prepare(
                "SELECT COUNT(*) AS count FROM project_item WHERE ref_type = 'data-table' AND ref_id = ?"
              )
              .get(id) as { count: number }
          ).count;
          const refs =
            databaseItemCount +
            projectItemCount +
            (contentRefs.get(id) ?? 0) +
            (extraRefs.get(id) ?? 0);

          if (refs > 0) {
            db.prepare("UPDATE data_tables SET ref_count = ? WHERE id = ?").run(refs, id);
            if (table.ref_count === 0) this.changeStoredContentRefs(db, id, true);
            db.prepare("DELETE FROM data_table_pending_releases WHERE table_id = ?").run(id);
            console.warn(`[data-table] 表计数漂移，按实际引用复活: tableId=${id}, refs=${refs}`);
            return 0;
          }
          db.prepare("DELETE FROM data_table_views WHERE table_id = ?").run(id);
          db.prepare("DELETE FROM data_tables WHERE id = ?").run(id);
          ContentIdentityTable.retire(db, "data-table", id);
          db.prepare("DELETE FROM data_table_pending_releases WHERE table_id = ?").run(id);
          return 1;
        })();
      } catch (error) {
        console.error(`[data-table] 回收待释放数据表失败: tableId=${id}`, error);
      }
    }
    return collected;
  }

  static setActiveView(
    db: Database.Database,
    request: { tableId: DataTableTarget; viewId: number | null }
  ): DataTable | null {
    return db.transaction(() => {
      const payload = {
        ...request,
        tableId: ContentIdentityTable.requireTarget(db, "data-table", request.tableId),
      };
      if (payload.viewId !== null)
        DataTableViewTable.assertBelongsTo(db, payload.viewId, payload.tableId);
      const stmt = db.prepare(
        `UPDATE data_tables SET active_view_id = ?, update_time = ? WHERE id = ?`
      );
      const now = Date.now();
      stmt.run(payload.viewId ?? null, now, payload.tableId);
      Operation.insertOperation(db, "data-table", "update", payload.tableId, now);
      return this.getById(db, payload.tableId);
    })();
  }
}
