import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Database, {
  type DatabaseDataTransferHost,
  type DatabaseProps,
  type DatabaseRef,
} from "@tau/database";
import { pickTableFile, readDroppedTableFile, saveTableExport } from "@/commands/data-table-io";
import { toast } from "@tau/ui";
import { patchDataTableRow } from "@/commands/data-table";
import { getDatabaseConnection } from "@/services/command-context";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { toDatabaseView } from "./viewAdapter";
import { desktopDatabaseExtension } from "./desktopExtension";
import { useDesktopRelations } from "./useDesktopRelations";
import { subscribeRowOpenIntent, takeRowOpenIntent } from "./rowOpenIntent";
import { sharedDatabaseTranslator } from "./i18n";

const desktopOnlyExtensions: NonNullable<DatabaseProps["extensions"]> = [desktopDatabaseExtension];
const rowCommands = { patchDataTableRow };

export interface DesktopDatabaseProps extends DatabaseProps {
  tableId?: number;
  /** 导出文件名与导入对话框里用的数据库名 */
  exportTitle?: string;
  /** 调用方传入的 extensions 必须引用稳定（模块级常量或 useMemo）：Database 实例生命周期内变更会抛错 */
  extensions?: DatabaseProps["extensions"];
}

export const DesktopDatabase = forwardRef<DatabaseRef, DesktopDatabaseProps>(
  (
    {
      tableId,
      exportTitle,
      extensions,
      onRowCleanup,
      onDataChange,
      onViewConfigChange,
      onDetachedRowPatch,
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
    useEffect(() => {
      if (!tableId) return;
      const scope = `${databaseName}:${connectionId ?? ""}`;
      const open = (rowId: string) => {
        if (isCurrent()) instance.current?.openRowDetail(rowId);
      };
      const pending = takeRowOpenIntent(scope, tableId);
      // 视图在首帧之后才订阅详情请求
      if (pending) queueMicrotask(() => open(pending));
      return subscribeRowOpenIntent(scope, tableId, open);
    }, [tableId, databaseName, connectionId, isCurrent]);
    const saveData = useCallback<NonNullable<DatabaseProps["onDataChange"]>>(
      (data, change) => {
        if (!isCurrent()) return;
        const database = instance.current;
        writes.current.pending++;
        writes.current.epoch++;
        const saved = saveQueue.current.then(async () => {
          if (!isCurrent()) return;
          const confirmed = await onDataChange?.(data, change);
          if (confirmed && isCurrent() && database === instance.current)
            database?.dispatch(
              { type: "dataset.reconcile", ...confirmed, submitted: data },
              "external"
            );
          return confirmed;
        });
        const complete = saved
          .catch(error => {
            console.error("保存数据库失败:", error);
            if (!isCurrent()) return;
            const message = error instanceof Error ? error.message : "";
            toast.error(
              message.startsWith("DATA_TABLE_CONFLICT:")
                ? sharedDatabaseTranslator.t("editor.saveConflict")
                : message.startsWith("RELATION_LIMIT:")
                  ? sharedDatabaseTranslator.t("editor.relationLimit")
                  : message || sharedDatabaseTranslator.t("editor.saveFailed")
            );
          })
          .finally(() => {
            writes.current.pending--;
            if (isCurrent()) setSettled(value => value + 1);
          });
        saveQueue.current = complete.then(() => undefined);
        return complete;
      },
      [isCurrent, onDataChange, writes, saveQueue]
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
    return (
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
            expected: Object.fromEntries(fields.map(field => [field, previousRow[field] ?? null])),
          });
        }}
        onRowCleanup={async row => {
          if (isCurrent()) await onRowCleanup?.(row);
        }}
      />
    );
  }
);

DesktopDatabase.displayName = "DesktopDatabase";
