import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ColumnDef, DatabaseData, DatabaseRef, DatabaseRelationHost } from "@tau/database";
import {
  emptyRelated,
  primaryColumnOf,
  relationTargetIds,
  type RelatedTable,
  type RelatedTables,
} from "@tau/database/model";
import { getDataTableById, patchDataTableRow, updateDataTableChanges } from "@/commands/data-table";
import { listDatabaseItems } from "@/commands/database-item";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { databaseQueryKey } from "@/services/command-context";
import { off, on } from "@/electron";
import { queryClient } from "@/queryClient";
import { usePageOptional } from "@/page/PageProvider";
import { queueRowOpenIntent } from "./rowOpenIntent";

const relationCommands = {
  getDataTableById,
  patchDataTableRow,
  updateDataTableChanges,
  listDatabaseItems,
};
const sameDatabase = (a: string | undefined, b: string) =>
  a?.replace(/\.db$/, "") === b.replace(/\.db$/, "");
export interface RelationWrites {
  pending: number;
  epoch: number;
}

export function useDesktopRelations(
  tableId: number | undefined,
  columns: readonly ColumnDef[],
  databaseName: string,
  instance: RefObject<DatabaseRef | null>,
  isCurrent: () => boolean,
  writes: RefObject<RelationWrites>,
  settled: number
): DatabaseRelationHost | undefined {
  const page = usePageOptional();
  const { commands, connectionId } = useDatabaseCommands(relationCommands, databaseName);
  const scope = `${databaseName}:${connectionId ?? ""}`;
  const lifetime = useRef({ active: false });
  const reads = useRef(new Map<number, number>());
  const [currentColumns, setCurrentColumns] = useState<{
    binding: object;
    columns: readonly ColumnDef[];
  }>();
  const [snapshot, setSnapshot] = useState<{
    binding: object;
    tables: Map<number, RelatedTable>;
    missing: Set<number>;
  }>({ binding: commands, tables: new Map(), missing: new Set() });
  const targetKey = relationTargetIds(
    currentColumns?.binding === commands ? currentColumns.columns : columns
  )
    .filter(id => id !== tableId)
    .sort((a, b) => a - b)
    .join(",");

  useEffect(() => {
    const token = { active: true };
    lifetime.current = token;
    setSnapshot({ binding: commands, tables: new Map(), missing: new Set() });
    const database = instance.current;
    if (database) setCurrentColumns({ binding: commands, columns: database.getColumns() });
    const unsubscribe = database?.subscribeData?.((data: DatabaseData) =>
      setCurrentColumns(previous =>
        previous?.binding === commands && previous.columns === data.columns
          ? previous
          : { binding: commands, columns: data.columns }
      )
    );
    return () => {
      token.active = false;
      unsubscribe?.();
    };
  }, [commands, tableId, instance]);

  const listItems = useCallback(
    () =>
      queryClient.fetchQuery({
        queryKey: databaseQueryKey(["databases", "list", databaseName], connectionId),
        queryFn: commands.listDatabaseItems,
        staleTime: 10_000,
      }),
    [commands, databaseName, connectionId]
  );

  // 同时读取目标表的关联依赖，详情可以继续叠开，公式也能读取完整依赖。
  const loadTargets = useCallback(
    async (ids: number[]) => {
      if (!tableId || !ids.length || !isCurrent()) return;
      const epoch = lifetime.current;
      const items = await listItems();
      const titles = new Map(items.map(item => [item.dataTableId, item.title]));
      const visited = new Set([tableId]);
      const loaded: Array<{ id: number; sequence: number; table: RelatedTable | null }> = [];
      let pending = ids;
      while (pending.length && isCurrent() && epoch.active && epoch === lifetime.current) {
        const batch = [...new Set(pending)].filter(id => !visited.has(id));
        batch.forEach(id => visited.add(id));
        const results = await Promise.all(
          batch.map(async id => {
            const sequence = (reads.current.get(id) ?? 0) + 1;
            reads.current.set(id, sequence);
            const table = await commands.getDataTableById(id);
            return {
              id,
              sequence,
              table:
                table && (table.refCount ?? 0) > 0 && !table.query
                  ? { id, title: titles.get(id) ?? "", columns: table.columns, rows: table.rows }
                  : null,
            };
          })
        );
        loaded.push(...results);
        pending = results.flatMap(result =>
          result.table ? relationTargetIds(result.table.columns) : []
        );
      }
      if (!isCurrent() || !epoch.active || epoch !== lifetime.current) return;
      setSnapshot(previous => {
        const tables = new Map(previous.binding === commands ? previous.tables : []);
        const missing = new Set(previous.binding === commands ? previous.missing : []);
        for (const { id, sequence, table } of loaded) {
          if (reads.current.get(id) !== sequence) continue;
          if (table) {
            tables.set(id, table);
            missing.delete(id);
          } else {
            tables.delete(id);
            missing.add(id);
          }
        }
        return { binding: commands, tables, missing };
      });
    },
    [commands, tableId, listItems, isCurrent]
  );

  const reportReadFailure = useCallback(
    (error: unknown) => {
      if (isCurrent()) console.error("读取关联数据失败:", error);
    },
    [isCurrent]
  );
  useEffect(() => {
    void loadTargets(targetKey ? targetKey.split(",").map(Number) : []).catch(reportReadFailure);
  }, [targetKey, loadTargets, reportReadFailure]);

  const selfRead = useRef(0);
  const refreshSelf = useCallback(async () => {
    const database = instance.current;
    if (!tableId || !database || !isCurrent() || writes.current.pending) return;
    const epoch = lifetime.current;
    const writeEpoch = writes.current.epoch;
    const sequence = ++selfRead.current;
    const table = await commands.getDataTableById(tableId);
    if (
      !table ||
      !isCurrent() ||
      !epoch.active ||
      epoch !== lifetime.current ||
      sequence !== selfRead.current ||
      writes.current.pending ||
      writeEpoch !== writes.current.epoch ||
      database !== instance.current
    )
      return;
    database.dispatch(
      { type: "dataset.reconcile", columns: table.columns, rows: table.rows },
      "external"
    );
  }, [tableId, commands, instance, writes, isCurrent]);
  useEffect(() => {
    void refreshSelf().catch(reportReadFailure);
  }, [settled, refreshSelf, reportReadFailure]);
  useEffect(() => {
    if (!tableId) return;
    const targets = new Set(targetKey ? targetKey.split(",").map(Number) : []);
    if (snapshot.binding === commands) for (const id of snapshot.tables.keys()) targets.add(id);
    const changed = (_: unknown, message: { databaseName?: string; tableId?: number }) => {
      if (
        !isCurrent() ||
        !sameDatabase(message.databaseName, databaseName) ||
        message.tableId === undefined
      )
        return;
      if (message.tableId === tableId) void refreshSelf().catch(reportReadFailure);
      else if (targets.has(message.tableId))
        void loadTargets([message.tableId]).catch(reportReadFailure);
    };
    on("query-database:changed", changed);
    return () => off("query-database:changed", changed);
  }, [
    tableId,
    targetKey,
    databaseName,
    snapshot,
    commands,
    refreshSelf,
    loadTargets,
    isCurrent,
    reportReadFailure,
  ]);

  const related = useMemo<RelatedTables>(
    () =>
      tableId
        ? {
            selfId: tableId,
            tables: snapshot.binding === commands ? snapshot.tables : emptyRelated.tables,
            missing: snapshot.binding === commands ? snapshot.missing : emptyRelated.missing,
          }
        : emptyRelated,
    [tableId, commands, snapshot]
  );
  const openDatabase = useCallback(
    async (targetId: number, rowId?: string) => {
      if (!isCurrent()) return;
      const epoch = lifetime.current;
      const item = (await listItems()).find(entry => entry.dataTableId === targetId);
      if (!item || !page || !isCurrent() || !epoch.active || epoch !== lifetime.current) return;
      if (rowId) queueRowOpenIntent(scope, targetId, rowId, `database:${item.id}`);
      page.navigator.push("database-detail", { id: item.id });
    },
    [listItems, page, scope, isCurrent]
  );

  return useMemo<DatabaseRelationHost | undefined>(() => {
    if (!tableId) return undefined;
    return {
      related,
      listTargets: async () =>
        isCurrent()
          ? (await listItems())
              .filter(item => item.dataTableId > 0 && item.rowCount !== null)
              .map(item => ({
                id: item.dataTableId,
                title: item.title,
                rowCount: item.rowCount ?? 0,
              }))
          : [],
      openTable: targetId => {
        void openDatabase(targetId).catch(reportReadFailure);
      },
      openRow: (targetId, rowId) => {
        if (!isCurrent()) return;
        if (targetId === tableId) instance.current?.openRowDetail(rowId);
        else void openDatabase(targetId, rowId).catch(reportReadFailure);
      },
      createRow: async (targetId, title) => {
        if (!isCurrent()) return null;
        const epoch = lifetime.current;
        const target = targetId === tableId ? null : await commands.getDataTableById(targetId);
        if (
          !isCurrent() ||
          !epoch.active ||
          epoch !== lifetime.current ||
          (targetId !== tableId && (!target || target.query || (target.refCount ?? 0) <= 0))
        )
          return null;
        const primary = primaryColumnOf(target?.columns ?? instance.current?.getColumns() ?? []);
        const row = { id: crypto.randomUUID(), ...(primary ? { [primary.id]: title } : {}) };
        if (targetId === tableId) {
          instance.current?.addRow(row);
          return row.id;
        }
        const result = await commands.updateDataTableChanges({
          id: targetId,
          rows: { upsert: [row], remove: [], inserted: [row.id] },
        });
        if (!result || !isCurrent() || !epoch.active || epoch !== lifetime.current) return null;
        reads.current.set(targetId, (reads.current.get(targetId) ?? 0) + 1);
        setSnapshot(previous => {
          const tables = new Map(previous.binding === commands ? previous.tables : []);
          const missing = new Set(previous.binding === commands ? previous.missing : []);
          tables.set(targetId, {
            id: targetId,
            title: tables.get(targetId)?.title ?? "",
            columns: result.columns,
            rows: result.rows,
          });
          missing.delete(targetId);
          return { binding: commands, tables, missing };
        });
        await loadTargets([targetId]).catch(reportReadFailure);
        return isCurrent() && epoch.active && epoch === lifetime.current ? row.id : null;
      },
      patchRow: async (targetId, rowId, patch, expected) => {
        if (!isCurrent()) return false;
        const epoch = lifetime.current;
        const applied = await commands.patchDataTableRow({
          tableId: targetId,
          rowId,
          patch,
          expected,
        });
        if (!isCurrent() || !epoch.active || epoch !== lifetime.current) return false;
        await loadTargets([targetId]);
        return applied;
      },
    };
  }, [
    tableId,
    commands,
    related,
    instance,
    isCurrent,
    openDatabase,
    listItems,
    loadTargets,
    reportReadFailure,
  ]);
}
