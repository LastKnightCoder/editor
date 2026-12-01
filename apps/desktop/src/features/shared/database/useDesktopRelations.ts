import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useMemoizedFn } from "ahooks";
import type { ColumnDef, DatabaseRef, DatabaseRelationHost } from "@tau/database";
import {
  emptyRelated,
  primaryColumnOf,
  relationTargetIds,
  type RelatedTable,
  type RelatedTables,
} from "@tau/database/model";
import { getDataTableById, patchDataTableRow, updateDataTableChanges } from "@/commands/data-table";
import { listDatabaseItems } from "@/commands/database-item";
import { off, on } from "@/electron";
import { queryClient } from "@/queryClient";
import { usePageOptional } from "@/page/PageProvider";
import type { DatabaseItemSummary } from "@/types";
import { queueRowOpenIntent } from "./rowOpenIntent";

const sameDatabase = (a: string | undefined, b: string) =>
  a?.replace(/\.db$/, "") === b.replace(/\.db$/, "");

const listItems = () =>
  queryClient.fetchQuery({
    queryKey: ["databases", "list"],
    queryFn: listDatabaseItems,
    staleTime: 10_000,
  });

/**
 * 桌面端的关联宿主：按本表关联列读取目标表快照，目标表或本表被其他写入改动时刷新，
 * 提供目标列表、新建目标行、改写目标行与跳转。只用于有 tableId 的普通数据表。
 */
export function useDesktopRelations(
  tableId: number | undefined,
  columns: readonly ColumnDef[],
  databaseName: string,
  instance: RefObject<DatabaseRef | null>,
  isCurrent: () => boolean
): DatabaseRelationHost | undefined {
  const page = usePageOptional();
  const targetKey = useMemo(
    () =>
      relationTargetIds(columns)
        .filter(id => id !== tableId)
        .sort((a, b) => a - b)
        .join(","),
    [columns, tableId]
  );
  const [snapshot, setSnapshot] = useState<{
    tables: Map<number, RelatedTable>;
    missing: Set<number>;
  }>({ tables: new Map(), missing: new Set() });
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    []
  );

  const loadTargets = useMemoizedFn(async (ids: number[]) => {
    if (!ids.length) return;
    const items = await listItems().catch(() => [] as DatabaseItemSummary[]);
    const titles = new Map(items.map(item => [item.dataTableId, item.title]));
    const loaded = await Promise.all(
      ids.map(async id => {
        const table = await getDataTableById(id).catch(() => null);
        return { id, table };
      })
    );
    if (!live.current || !isCurrent()) return;
    setSnapshot(previous => {
      const tables = new Map(previous.tables);
      const missing = new Set(previous.missing);
      for (const { id, table } of loaded) {
        if (!table || (table.refCount ?? 0) <= 0 || table.query) {
          tables.delete(id);
          missing.add(id);
          continue;
        }
        missing.delete(id);
        tables.set(id, {
          id,
          title: titles.get(id) ?? "",
          columns: table.columns,
          rows: table.rows,
        });
      }
      return { tables, missing };
    });
  });

  useEffect(() => {
    void loadTargets(targetKey ? targetKey.split(",").map(Number) : []);
  }, [targetKey, loadTargets]);

  // 本表被别的写入连带改动（反向列同步、目标行删除清理）时，以已确认数据刷新实例
  const refreshSelf = useMemoizedFn(async () => {
    if (!tableId) return;
    const table = await getDataTableById(tableId).catch(() => null);
    const database = instance.current;
    if (!table || !database || !live.current || !isCurrent()) return;
    if (JSON.stringify(table.columns) !== JSON.stringify(database.getColumns()))
      database.dispatch(
        { type: "dataset.receive", columns: table.columns, rows: table.rows },
        "external"
      );
    else database.dispatch({ type: "rows.receive", rows: table.rows }, "external");
  });

  useEffect(() => {
    if (!tableId) return;
    const targets = new Set(targetKey ? targetKey.split(",").map(Number) : []);
    const changed = (_: unknown, message: { databaseName?: string; tableId?: number }) => {
      if (!sameDatabase(message.databaseName, databaseName) || message.tableId === undefined)
        return;
      if (message.tableId === tableId) void refreshSelf();
      else if (targets.has(message.tableId)) void loadTargets([message.tableId]);
    };
    on("query-database:changed", changed);
    return () => off("query-database:changed", changed);
  }, [tableId, targetKey, databaseName, loadTargets, refreshSelf]);

  const related = useMemo<RelatedTables>(
    () =>
      tableId ? { selfId: tableId, tables: snapshot.tables, missing: snapshot.missing } : emptyRelated,
    [tableId, snapshot]
  );

  const openDatabase = useMemoizedFn(async (targetId: number, rowId?: string) => {
    const item = (await listItems()).find(entry => entry.dataTableId === targetId);
    if (!item || !page) return;
    if (rowId) queueRowOpenIntent(targetId, rowId);
    page.navigator.push("database-detail", { id: item.id });
  });

  return useMemo<DatabaseRelationHost | undefined>(() => {
    if (!tableId) return undefined;
    return {
      related,
      listTargets: async () =>
        (await listItems())
          .filter(item => item.dataTableId > 0 && item.rowCount !== null)
          .map(item => ({ id: item.dataTableId, title: item.title, rowCount: item.rowCount ?? 0 })),
      openTable: targetId => void openDatabase(targetId),
      openRow: (targetId, rowId) => {
        if (targetId === tableId) instance.current?.openRowDetail(rowId);
        else void openDatabase(targetId, rowId);
      },
      createRow: async (targetId, title) => {
        if (!isCurrent()) return null;
        const target = targetId === tableId ? null : snapshot.tables.get(targetId);
        const targetColumns = target?.columns ?? instance.current?.getColumns() ?? [];
        const primary = primaryColumnOf(targetColumns);
        const row = { id: crypto.randomUUID(), ...(primary ? { [primary.id]: title } : {}) };
        if (targetId === tableId) {
          instance.current?.addRow(row);
          return row.id;
        }
        const result = await updateDataTableChanges({
          id: targetId,
          rows: { upsert: [row], remove: [], inserted: [row.id] },
        });
        if (!result) return null;
        await loadTargets([targetId]);
        return row.id;
      },
      patchRow: async (targetId, rowId, patch, expected) => {
        if (!isCurrent()) return false;
        const applied = await patchDataTableRow({ tableId: targetId, rowId, patch, expected });
        if (applied) await loadTargets([targetId]);
        return applied;
      },
    };
  }, [tableId, related, snapshot, instance, isCurrent, openDatabase, loadTargets]);
}
