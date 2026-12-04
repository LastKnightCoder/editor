import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { v4 as uuid } from "uuid";
import Database, {
  type ColumnDef,
  type DatabaseData,
  type DatabaseDataTransferHost,
  type DatabaseProps,
  type DatabaseRef,
  type RowData,
} from "@tau/database";
import { pickTableFile, readDroppedTableFile, saveTableExport } from "@/commands/data-table-io";
import { toast } from "@tau/ui";
import {
  DatabaseSaveError,
  diffRows,
  revertRejectedData,
  syncSelfRelationRows,
} from "@tau/database/model";
import { patchDataTableRow, getDataTableDetail } from "@/commands/data-table";
import { createPendingContent, getContentById } from "@/commands/content";
import { getDatabaseConnection } from "@/services/command-context";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { toDatabaseView } from "./viewAdapter";
import { desktopDatabaseExtension } from "./desktopExtension";
import { ContentLinkHostContext } from "./ContentLinkHostContext";
import { useDesktopContentLinks } from "./useDesktopContentLinks";
import { useDesktopRelations } from "./useDesktopRelations";
import { subscribeRowOpenIntent, takeRowOpenIntent } from "./rowOpenIntent";
import { sharedDatabaseTranslator } from "./i18n";

const desktopOnlyExtensions: NonNullable<DatabaseProps["extensions"]> = [desktopDatabaseExtension];
const rowCommands = { patchDataTableRow, getDataTableDetail, getContentById, createPendingContent };

export interface DesktopDatabaseProps extends DatabaseProps {
  tableId?: number;
  /** 行打开意图的目标归属键（如 database:<id> / project-table:<itemId>），与内嵌表实例隔离 */
  rowOpenTarget?: string;
  /** 导出文件名与导入对话框里用的数据库名 */
  exportTitle?: string;
  /** 调用方传入的 extensions 必须引用稳定（模块级常量或 useMemo）：Database 实例生命周期内变更会抛错 */
  extensions?: DatabaseProps["extensions"];
}

export const DesktopDatabase = forwardRef<DatabaseRef, DesktopDatabaseProps>(
  (
    {
      tableId,
      rowOpenTarget,
      exportTitle,
      extensions,
      onRowCleanup,
      onDataChange,
      onViewConfigChange,
      onDetachedRowPatch,
      getRowDeleteImpact: readRowDeleteImpact,
      hasRowBody: rowHasBody,
      views,
      onCreateView,
      onRenameView,
      onUpdateView,
      ...props
    },
    ref
  ) => {
    const [databaseName] = useState(() => useSettingStore.getState().setting.database.active);
    const { commands, connectionId } = useDatabaseCommands(rowCommands, databaseName);
    const instance = useRef<DatabaseRef>(null);
    const writes = useMemo(() => ({ current: { pending: 0, epoch: 0 } }), [connectionId]);
    const saveQueue = useMemo(() => ({ current: Promise.resolve() }), [connectionId]);
    const persistence = useMemo(
      () => ({
        failures: [] as Array<{ submitted: DatabaseData; before: DatabaseData }>,
        receipts: new WeakMap<object, { forward?: string; backward?: string }>(),
      }),
      [connectionId]
    );
    const [settled, setSettled] = useState(0);
    const attachRef = useCallback(
      (value: DatabaseRef | null) => {
        instance.current = value;
        if (typeof ref === "function") return ref(value);
        if (ref) ref.current = value;
      },
      [ref]
    );
    const combinedExtensions = useMemo(
      () => (extensions ? [desktopDatabaseExtension, ...extensions] : desktopOnlyExtensions),
      [extensions]
    );
    const isCurrent = useCallback(
      () =>
        useSettingStore.getState().setting.database.active === databaseName &&
        getDatabaseConnection(databaseName)?.connectionId === connectionId,
      [databaseName, connectionId]
    );
    const relations = useDesktopRelations(
      tableId,
      props.columns,
      databaseName,
      instance,
      isCurrent,
      writes,
      settled
    );
    const contentLinks = useDesktopContentLinks(
      props.columns,
      props.data,
      databaseName,
      instance,
      isCurrent
    );
    useEffect(() => {
      if (!tableId) return;
      const scope = `${databaseName}:${connectionId ?? ""}`;
      const open = (rowId: string) => {
        if (isCurrent()) instance.current?.openRowDetail(rowId);
      };
      const pending = takeRowOpenIntent(scope, tableId, rowOpenTarget);
      // 视图在首帧之后才订阅详情请求
      if (pending) queueMicrotask(() => open(pending));
      return subscribeRowOpenIntent(scope, tableId, open, rowOpenTarget);
    }, [tableId, rowOpenTarget, databaseName, connectionId, isCurrent]);
    const saveData = useCallback<NonNullable<DatabaseProps["onDataChange"]>>(
      (data, change) => {
        if (!isCurrent()) return;
        const database = instance.current;
        const failureIndex = persistence.failures.length;
        let submitted = data;
        let before = change.before;
        writes.current.pending++;
        writes.current.epoch++;
        const saved = saveQueue.current.then(async () => {
          if (!isCurrent()) return;
          for (const rejected of persistence.failures.slice(failureIndex)) {
            submitted = revertRejectedData(rejected.submitted, submitted, rejected.before);
            if (before) before = revertRejectedData(rejected.submitted, before, rejected.before);
          }
          if (tableId !== undefined) {
            submitted = {
              ...submitted,
              rows: syncSelfRelationRows(
                submitted.rows,
                submitted.rows,
                submitted.columns,
                tableId
              ),
            };
            if (before)
              before = {
                ...before,
                rows: syncSelfRelationRows(before.rows, before.rows, before.columns, tableId),
              };
          }
          const history = change.history;
          const receipt = history ? persistence.receipts.get(history.entry) : undefined;
          const restore = history?.direction === "backward" ? receipt?.forward : receipt?.backward;
          const effective = before
            ? {
                ...change,
                before,
                rows: diffRows(before.rows, submitted.rows),
                columnsChanged:
                  JSON.stringify(before.columns) !== JSON.stringify(submitted.columns),
                expectedColumns: before.columns,
              }
            : change;
          if (
            before &&
            !effective.rows.upsert.length &&
            !effective.rows.remove.length &&
            !effective.columnsChanged
          )
            return;
          const confirmed = await onDataChange?.(submitted, {
            ...effective,
            ...(restore ? { restore } : {}),
          });
          if (confirmed && isCurrent() && database === instance.current) {
            if (history && confirmed.undoReceipt)
              persistence.receipts.set(history.entry, {
                ...receipt,
                [history.direction]: confirmed.undoReceipt,
              });
            database?.dispatch({ type: "dataset.reconcile", ...confirmed, submitted }, "external");
          }
          return confirmed;
        });
        const complete = saved
          .catch(error => {
            console.error("保存数据库失败:", error);
            if (before) persistence.failures.push({ submitted, before });
            if (isCurrent()) {
              const message = error instanceof Error ? error.message : "";
              toast.error(
                message.startsWith("DATA_TABLE_CONFLICT:")
                  ? sharedDatabaseTranslator.t("editor.saveConflict")
                  : message.startsWith("RELATION_LIMIT:")
                    ? sharedDatabaseTranslator.t("editor.relationLimit")
                    : message || sharedDatabaseTranslator.t("editor.saveFailed")
              );
            }
            throw before ? new DatabaseSaveError(error, before, submitted) : error;
          })
          .finally(() => {
            writes.current.pending--;
            if (!writes.current.pending) persistence.failures.length = 0;
            if (isCurrent()) setSettled(value => value + 1);
          });
        saveQueue.current = complete.then(
          () => undefined,
          () => undefined
        );
        return complete;
      },
      [isCurrent, onDataChange, writes, saveQueue, persistence, tableId]
    );
    const saveView = useCallback<NonNullable<DatabaseProps["onViewConfigChange"]>>(
      config => {
        if (isCurrent()) return onViewConfigChange?.(config);
      },
      [isCurrent, onViewConfigChange]
    );
    const createView = useCallback<NonNullable<DatabaseProps["onCreateView"]>>(
      async input => {
        if (!isCurrent()) return null;
        const view = await onCreateView?.(input);
        return view ? toDatabaseView(view) : null;
      },
      [isCurrent, onCreateView]
    );
    const renameView = useCallback<NonNullable<DatabaseProps["onRenameView"]>>(
      async (id, name) => {
        if (!isCurrent()) return null;
        const view = await onRenameView?.(id, name);
        return view ? toDatabaseView(view) : null;
      },
      [isCurrent, onRenameView]
    );
    const updateView = useCallback<NonNullable<DatabaseProps["onUpdateView"]>>(
      async (id, input) => {
        if (!isCurrent()) return null;
        const view = await onUpdateView?.(id, input);
        return view ? toDatabaseView(view) : null;
      },
      [isCurrent, onUpdateView]
    );
    const dataTransfer = useMemo<DatabaseDataTransferHost>(
      () => ({
        title: exportTitle,
        pickFile: pickTableFile,
        readDroppedFile: readDroppedTableFile,
        saveExport: async request => {
          await saveTableExport(request);
        },
      }),
      [exportTitle]
    );
    const cloneContent = useCallback(
      async (contentId: number): Promise<number | null> => {
        if (!isCurrent()) return null;
        const doc = await commands.getContentById(contentId);
        if (!doc || !isCurrent()) return null;
        const cloned = await commands.createPendingContent(doc.content, doc.count, doc.contracts);
        return isCurrent() ? cloned : null;
      },
      [commands, isCurrent]
    );
    const prepareDuplicateRow = useCallback(
      async (
        sourceRow: RowData,
        columns: readonly ColumnDef[]
      ): Promise<Partial<RowData> | null> => {
        if (!isCurrent()) return null;
        const patch: Partial<RowData> = {};
        const detailId = sourceRow.detailContentId;
        if (typeof detailId === "number" && Number.isInteger(detailId) && detailId > 0) {
          const cloned = await cloneContent(detailId);
          if (!cloned) return null;
          patch.detailContentId = cloned;
        }
        for (const column of columns) {
          if (column.type !== "rich-text") continue;
          const items = sourceRow[column.id];
          if (!Array.isArray(items) || !items.length) continue;
          const clonedItems = [];
          for (const item of items) {
            if (
              item &&
              typeof item === "object" &&
              typeof (item as { contentId?: unknown }).contentId === "number" &&
              (item as { contentId: number }).contentId > 0
            ) {
              const cloned = await cloneContent((item as { contentId: number }).contentId);
              if (!cloned) return null;
              clonedItems.push({
                ...(item as Record<string, unknown>),
                id: uuid(),
                contentId: cloned,
              });
            } else {
              clonedItems.push(item);
            }
          }
          patch[column.id] = clonedItems;
        }
        return isCurrent() ? patch : null;
      },
      [cloneContent, isCurrent]
    );
    const getRowDeleteImpact = useCallback<NonNullable<DatabaseProps["getRowDeleteImpact"]>>(
      async ids => {
        if (!isCurrent()) throw new Error("DATABASE_CONNECTION_CHANGED");
        const impact = readRowDeleteImpact
          ? await readRowDeleteImpact(ids)
          : tableId
            ? (await commands.getDataTableDetail(tableId, [...ids])).deleteImpact
            : undefined;
        if (!impact || !isCurrent()) throw new Error("DATABASE_CONNECTION_CHANGED");
        return impact;
      },
      [isCurrent, readRowDeleteImpact, tableId, commands]
    );
    const hasRowBody = useCallback(
      (row: RowData) =>
        rowHasBody
          ? rowHasBody(row)
          : typeof row.detailContentId === "number" && row.detailContentId > 0,
      [rowHasBody]
    );
    return (
      <ContentLinkHostContext.Provider value={contentLinks}>
        <Database
          key={connectionId}
          {...props}
          views={views.map(toDatabaseView)}
          onCreateView={onCreateView ? createView : undefined}
          onRenameView={onRenameView ? renameView : undefined}
          onUpdateView={onUpdateView ? updateView : undefined}
          ref={attachRef}
          extensions={combinedExtensions}
          dataTransfer={dataTransfer}
          prepareDuplicateRow={prepareDuplicateRow}
          hasRowBody={hasRowBody}
          getRowDeleteImpact={readRowDeleteImpact || tableId ? getRowDeleteImpact : undefined}
          relations={relations}
          onDataChange={saveData}
          onViewConfigChange={saveView}
          onDetachedRowPatch={async (rowId, patch, previousRow) => {
            if (!isCurrent()) return false;
            if (!tableId) return onDetachedRowPatch?.(rowId, patch, previousRow) ?? false;
            const fields = Object.keys(patch).filter(field => field !== "id");
            return commands.patchDataTableRow({
              tableId,
              rowId,
              patch: Object.fromEntries(fields.map(field => [field, patch[field]])),
              expected: Object.fromEntries(
                fields.map(field => [field, previousRow[field] ?? null])
              ),
            });
          }}
          onRowCleanup={async row => {
            if (isCurrent()) await onRowCleanup?.(row);
          }}
        />
      </ContentLinkHostContext.Provider>
    );
  }
);

DesktopDatabase.displayName = "DesktopDatabase";
