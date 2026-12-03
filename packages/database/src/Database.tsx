import {
  useEffect,
  ReactNode,
  useMemo,
  useState,
  useRef,
  forwardRef,
  useImperativeHandle,
} from "react";
import { useCreation, useMemoizedFn } from "ahooks";
import { ConfirmDialog, cn, isEditableTarget, toast } from "@tau/ui";
import { useThemeStore } from "@tau/themes/react";
import { DatabaseHostContext } from "./DatabaseHostContext";
import { RelationContext } from "./RelationHostContext";
import { emptyRelated } from "./core/relations";
import { hasRelativeDateFilter } from "./core/dateFilter";
import { hasTimeDependentFormula } from "./core/formula";
import { hasRelativeDateHighlight, readTableViewOptions } from "./core/tableHighlight";
import { getViewOptions } from "./core/viewOptions";
import { useLocalDay } from "./hooks/useLocalDay";
import { DatabaseSaveError } from "./core/reconcile";
import { DatabaseWriteContext } from "./DatabaseWriteContext";
import { DatabaseFocusContext } from "./DatabaseFocusContext";

import {
  CellPlugin,
  ColumnDef,
  DatabaseProps,
  RowData,
  DatabaseViewType,
  DatabaseQuery,
  DatabaseCommand,
  DatabaseChange,
  DatabaseData,
} from "./types";
import { createDatabaseStore } from "./DatabaseStore";
import { builtInPlugins } from "./plugins";
import { installDatabaseExtensions, type DatabaseExtension } from "./extensions";
import { createCommandApi } from "./commands";
import { useColumnResize, useKeyboardNavigation, useUndoRedoShortcut } from "./hooks";
import { DatabaseContext } from "./DatabaseContext";
import { ViewRegistryContext } from "./views/ViewRegistryContext";
import MissingView from "./components/MissingView";
import RelationIssueBanner from "./components/RelationIssueBanner";
import ImportResultBanner from "./components/ImportResultBanner";
import { PasteOverflowPrompt, PasteResultBar } from "./components/PasteFeedback";
import { useCellClipboard } from "./hooks/useCellClipboard";
import DataMenu from "./components/DataTransfer/DataMenu";
import ImportDialog from "./components/DataTransfer/ImportDialog";
import { DataTransferHostContext, type ImportFile } from "./DataTransferHostContext";
import ViewTabs from "./ViewTabs";
import { useDatabaseI18n } from "./i18n";

const emptyExtensions: readonly DatabaseExtension[] = [];

export interface DatabaseRef {
  deleteRow: (rowId: string) => void;
  addRow: (rowData?: Partial<RowData>) => void;
  updateRow: (rowId: string, data: Partial<RowData>) => void;
  getRows: () => RowData[];
  getColumns: () => ColumnDef[];
  subscribeData: (listener: (data: DatabaseData) => void) => () => void;
  /** 打开某行的详情（当前视图的详情形态）；行不存在时忽略 */
  openRowDetail: (rowId: string) => void;
  dispatch: (command: DatabaseCommand, source?: DatabaseChange["source"]) => void;
  setQuery: (query: Partial<DatabaseQuery>) => void;
}

const Database = forwardRef<DatabaseRef, DatabaseProps>(
  (
    {
      columns,
      data,
      activeViewId,
      onActiveViewIdChange,
      viewConfig,
      onViewConfigChange,
      onCreateView,
      onDeleteView,
      onRenameView,
      onUpdateView,
      onReorderViews,
      views,
      config,
      extensions = emptyExtensions,
      relations,
      dataTransfer,
      prepareDuplicateRow,
      hasRowBody,
      getRowDeleteImpact,
      onRowCleanup,
      onDetachedRowPatch,
      onDataChange,
      onRowDetailOpen,
      onRowAdd,
      onRowDelete,
      theme,
      readonly,
      bare = false,
      toolbar,
      className,
    },
    ref
  ): ReactNode => {
    const rootRef = useRef<HTMLDivElement>(null);
    const restoreFocus = useMemoizedFn(() => {
      const active = document.activeElement;
      if (active === document.body || !active?.isConnected || active.closest("[inert]")) {
        rootRef.current?.focus({ preventScroll: true });
      }
    });
    const {
      pluginManager: pluginMgr,
      viewRegistry,
      aggregateRegistry,
      commands: commandDefinitions,
      slots,
      activators,
    } = useCreation(
      () => installDatabaseExtensions(builtInPlugins as CellPlugin<unknown>[], extensions),
      []
    );
    const initialExtensions = useRef(extensions);
    if (extensions !== initialExtensions.current) throw new Error("Database 扩展集合必须稳定");
    useEffect(() => {
      const cleanups = activators
        .map(activate => activate())
        .filter((cleanup): cleanup is () => void => cleanup !== undefined);
      return () => {
        for (const cleanup of cleanups.reverse()) cleanup();
      };
    }, [activators]);
    const store = useCreation(
      () =>
        createDatabaseStore(
          columns,
          data,
          viewConfig,
          views,
          activeViewId,
          pluginMgr,
          viewRegistry,
          onRowCleanup
        ),
      []
    );

    const usesLocalDay = store(state => {
      if (
        hasRelativeDateFilter(state.viewConfig.filters) ||
        hasRelativeDateFilter(state.query.filters) ||
        hasTimeDependentFormula(state.columns, state.viewConfig.footer)
      ) {
        return true;
      }
      const activeView = state.views.find(view => view.id === state.activeViewId);
      if (activeView?.type === "table") {
        return hasRelativeDateHighlight(readTableViewOptions(state.viewConfig).highlightRules);
      }
      if (activeView?.type !== "kanban") return false;
      const kanbanOpts = getViewOptions<{
        groupColumnId?: string;
        swimlaneColumnId?: string;
        dateBucketMode?: string;
      }>(state.viewConfig, "kanban");
      return state.columns.some(
        col =>
          pluginMgr.hasCapability(col.type, "date") &&
          ((col.id === kanbanOpts?.groupColumnId &&
            (kanbanOpts.dateBucketMode ?? "smart") === "smart") ||
            (col.id === kanbanOpts?.swimlaneColumnId && col.id !== kanbanOpts.groupColumnId))
      );
    });
    const localDay = useLocalDay(usesLocalDay);
    const projectionDay = useRef(localDay);
    useEffect(() => {
      if (!usesLocalDay || projectionDay.current === localDay) return;
      projectionDay.current = localDay;
      store.getState().refreshProjection();
    }, [usesLocalDay, localDay, store]);

    // 扩展命令的受控 API：readonly 跟随 prop，写方法在只读实例直接返回
    const readonlyRef = useRef(!!readonly);
    readonlyRef.current = !!readonly;
    const commands = useCreation(
      () => ({
        api: createCommandApi(store, pluginMgr, () => readonlyRef.current),
        definitions: commandDefinitions,
      }),
      [store, pluginMgr, commandDefinitions]
    );

    const relatedSnapshot = relations?.related ?? emptyRelated;
    useEffect(() => {
      store.getState().dispatch({ type: "related.receive", related: relatedSnapshot }, "external");
    }, [store, relatedSnapshot]);
    const relationContext = useMemo(
      () => ({ host: relations ?? null, pluginManager: pluginMgr }),
      [relations, pluginMgr]
    );

    const systemTheme = useThemeStore(state => state.mode);
    const { t } = useDatabaseI18n();
    const subscriptionActive = useRef(false);
    const commitRowPatch = useMemoizedFn((rowId: string, patch: Partial<RowData>) => {
      const state = store.getState();
      const previousRow = state.rows.find(row => row.id === rowId);
      if (!previousRow) return false;
      const values: RowData = Object.assign(Object.create(null), { id: rowId });
      for (const [field, value] of Object.entries(patch)) {
        if (field === "id") continue;
        const column = state.columns.find(item => item.id === field);
        values[field] = column
          ? pluginMgr.transformBeforeSave(column.type, value, column.config)
          : value;
      }
      if (Object.keys(values).length === 1) return;
      if (!subscriptionActive.current) {
        if (!onDetachedRowPatch) return false;
        return onDetachedRowPatch(rowId, values, previousRow).then(applied => {
          const current = store.getState().rows.find(row => row.id === rowId);
          if (applied && current) {
            const upsert: RowData = { id: rowId };
            for (const field of Object.keys(values)) {
              if (
                field !== "id" &&
                JSON.stringify(current[field]) === JSON.stringify(previousRow[field])
              ) {
                upsert[field] = values[field];
              }
            }
            if (Object.keys(upsert).length > 1) {
              store
                .getState()
                .dispatch(
                  { type: "rows.apply", changes: { upsert: [upsert], remove: [] } },
                  "external"
                );
            }
          }
          return applied;
        });
      }
      state.dispatch({ type: "rows.apply", changes: { upsert: [values], remove: [] } }, "user");
      state.commitHistory();
      return true;
    });
    const finalTheme = theme || systemTheme;

    const [confirmDeleteViewId, setConfirmDeleteViewId] = useState<number | null>(null);

    // 暴露 ref 方法
    useImperativeHandle(
      ref,
      () => ({
        dispatch: (command, source) => store.getState().dispatch(command, source),
        setQuery: query => store.getState().setQuery(query),
        deleteRow: (rowId: string) => {
          store.getState().deleteRow(rowId);
        },
        addRow: (rowData?: Partial<RowData>) => {
          store.getState().addRow(rowData);
        },
        updateRow: (rowId: string, data: Partial<RowData>) => {
          if (!store.getState().rows.some(row => row.id === rowId)) return;
          store.getState().dispatch({
            type: "rows.apply",
            changes: { upsert: [{ ...data, id: rowId }], remove: [] },
          });
          store.getState().commitHistory();
        },
        getRows: () => {
          return store.getState().rows;
        },
        getColumns: () => store.getState().columns,
        subscribeData: listener =>
          store.subscribe((state, previous) => {
            if (state.columns !== previous.columns || state.rows !== previous.rows)
              listener({ columns: state.columns, rows: state.rows });
          }),
        openRowDetail: rowId => store.getState().requestRowDetail(rowId),
      }),
      [store]
    );

    useEffect(() => {
      subscriptionActive.current = true;
      const unsubscribe = store.subscribe((state, prevState) => {
        const change = state.lastChange;
        if (!change || change === prevState.lastChange || change.source !== "user") return;
        if (change.dataChanged) {
          const submitted = { columns: state.columns, rows: state.rows };
          const reject = (error: unknown) => {
            if (error instanceof DatabaseSaveError)
              store.getState().rejectChange({ ...change, before: error.before }, error.submitted);
            else store.getState().rejectChange(change, submitted);
            console.error(
              "保存数据库变更失败:",
              error instanceof DatabaseSaveError ? error.cause : error
            );
          };
          try {
            const result = onDataChange?.(submitted, change);
            if (result) void Promise.resolve(result).catch(reject);
          } catch (error) {
            queueMicrotask(() => reject(error));
          }
        }
        if (change.viewChanged) onViewConfigChange?.(state.viewConfig);
      });

      return () => {
        subscriptionActive.current = false;
        unsubscribe();
      };
    }, [store, onDataChange, onViewConfigChange]);

    const { isResizing, startResize } = useColumnResize((columnId, width) => {
      store.getState().resizeColumn(columnId, width);
    });

    useKeyboardNavigation(
      (direction, extend) => {
        store.getState().moveCellSelection(direction, extend);
      },
      e => {
        const { selectedCell, selectionAnchor, editingCell, columns } = store.getState();
        // 多格选区不进入单格编辑（单列多格的 Enter 交给 TableView 打开快捷改值）
        const isMultiRange =
          selectionAnchor &&
          selectedCell &&
          (selectionAnchor.rowId !== selectedCell.rowId ||
            selectionAnchor.columnId !== selectedCell.columnId);
        if (selectedCell && !isMultiRange && !editingCell && !readonly) {
          const column = columns.find(col => col.id === selectedCell.columnId);
          if (!column) return;
          const plugin = pluginMgr.getPlugin(column.type);
          if (!plugin) return;
          if (plugin.editable) {
            e.preventDefault();
            e.stopPropagation();
            store.getState().startEditing(selectedCell.rowId, selectedCell.columnId);
          }
        }
      },
      rootRef,
      e => {
        const { selectedCell, editingCell } = store.getState();
        if (!selectedCell || editingCell || readonly) return;
        e.preventDefault();
        clipboard.clearSelection();
      }
    );

    const clipboard = useCellClipboard({
      store,
      plugins: pluginMgr,
      rootRef,
      readonly: !!readonly,
      config,
    });
    // ⌘A：焦点在表格上（不在输入框里）时选中当前视图的全部格子
    useEffect(() => {
      const handle = (event: KeyboardEvent) => {
        if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "a") return;
        const active = document.activeElement;
        if (!rootRef.current || !active || !rootRef.current.contains(active)) return;
        if (isEditableTarget(event.target) || isEditableTarget(active)) return;
        if (!store.getState().selectedCell) return;
        event.preventDefault();
        clipboard.selectAll();
      };
      document.addEventListener("keydown", handle);
      return () => document.removeEventListener("keydown", handle);
    }, [store, clipboard]);
    const [importFile, setImportFile] = useState<ImportFile | null>(null);
    const [dragging, setDragging] = useState(false);
    const canDropFile =
      Boolean(dataTransfer?.readDroppedFile) && !readonly && config?.allowAddRow !== false;
    const showFirstMark = useMemoizedFn(() => {
      const [first] = store.getState().cellMarks;
      if (!first) return;
      store.getState().requestCellReveal(first);
    });

    useUndoRedoShortcut(
      () => store.getState().undo(),
      () => store.getState().redo(),
      {
        enabled: () => !readonly && !store.getState().editingCell,
        scope: rootRef,
      }
    );

    const handleCreateView = useMemoizedFn(
      async (type: DatabaseViewType, name: string, columnId?: string) => {
        const { views, viewConfig } = store.getState();
        const nextOrder = Math.max(0, ...views.map(view => view.order ?? 0)) + 1;

        // 视图定义声明 createOptions 时写入 viewOptions[type]，
        // 其余子键保持不动，避免整体覆盖当前视图已有的其它类型配置
        const createdOptions = viewRegistry.get(type)?.createOptions?.(columnId);
        const config =
          createdOptions === undefined
            ? { ...viewConfig }
            : {
                ...viewConfig,
                viewOptions: { ...viewConfig.viewOptions, [type]: createdOptions },
              };

        const result = await onCreateView?.({
          type,
          config,
          name,
          order: nextOrder,
        });

        if (result) {
          store
            .getState()
            .dispatch({ type: "view.receive", view: result, activate: true }, "external");

          onActiveViewIdChange?.(result.id);
        }
      }
    );

    const handleDeleteView = useMemoizedFn(async (viewId: number) => {
      setConfirmDeleteViewId(viewId);
    });

    const handleConfirmDeleteView = useMemoizedFn(async () => {
      const viewId = confirmDeleteViewId;
      if (viewId === null) return;
      const result = await onDeleteView?.(viewId);
      if (result !== null && result !== undefined) {
        store.getState().dispatch({ type: "view.remove", id: viewId }, "external");
        onActiveViewIdChange?.(store.getState().activeViewId);
      }
    });

    const handleRenameView = useMemoizedFn(async (viewId: number, name: string) => {
      if (!onRenameView) return;
      const result = await onRenameView(viewId, name);
      if (result) {
        const current = store.getState().views.find(view => view.id === viewId);
        if (current)
          store
            .getState()
            .dispatch(
              { type: "view.receive", view: { ...current, name: result.name } },
              "external"
            );
      }
    });

    const handleUpdateView = useMemoizedFn(
      async (
        viewId: number,
        updates: Parameters<NonNullable<DatabaseProps["onUpdateView"]>>[1]
      ) => {
        if (!onUpdateView) return;

        const updated = await onUpdateView(viewId, updates);
        if (!updated) return;

        store.getState().dispatch({ type: "view.receive", view: updated }, "external");
      }
    );

    const handleReorderViews = useMemoizedFn((orderedIds: number[]) => {
      store.getState().dispatch({ type: "views.reorder", ids: orderedIds });
      onReorderViews?.(orderedIds);
    });

    const storeActiveViewId = store(state => state.activeViewId);
    const storeViews = store(state => state.views);

    const View = useMemo(() => {
      const activeView = storeViews.find(view => view.id === storeActiveViewId);
      if (!activeView) return null;

      // 视图类型未注册（如扩展被移除）：渲染通用占位，数据与 viewOptions 原样保留
      const definition = viewRegistry.get(activeView.type);
      if (!definition) return <MissingView key={activeView.id} type={activeView.type} />;

      const viewProps = {
        pluginManager: pluginMgr,
        aggregateRegistry,
        // readonly 实例不显示任何扩展命令
        commands: readonly ? undefined : commands,
        theme: finalTheme,
        readonly: !!readonly,
        onRowDetailOpen,
        onRowAdd,
        onRowDelete,
        config,
        startResize,
        bare,
      };

      return <definition.Component key={activeView.id} {...viewProps} />;
    }, [
      storeActiveViewId,
      storeViews,
      viewRegistry,
      pluginMgr,
      aggregateRegistry,
      commands,
      startResize,
      finalTheme,
      readonly,
      onRowDetailOpen,
      onRowAdd,
      onRowDelete,
      config,
      store,
      bare,
    ]);

    const hostSlots = useMemo(
      () =>
        prepareDuplicateRow || hasRowBody || getRowDeleteImpact
          ? {
              ...slots,
              ...(prepareDuplicateRow ? { prepareDuplicateRow } : {}),
              ...(hasRowBody ? { hasRowBody } : {}),
              ...(getRowDeleteImpact ? { getRowDeleteImpact } : {}),
            }
          : slots,
      [slots, prepareDuplicateRow, hasRowBody, getRowDeleteImpact]
    );

    return (
      <DataTransferHostContext.Provider value={dataTransfer ?? null}>
        <RelationContext.Provider value={relationContext}>
          <DatabaseHostContext.Provider value={hostSlots}>
            <DatabaseFocusContext.Provider value={restoreFocus}>
              <DatabaseWriteContext.Provider value={commitRowPatch}>
                <DatabaseContext.Provider value={store}>
                  <ViewRegistryContext.Provider value={viewRegistry}>
                    <div
                      ref={rootRef}
                      tabIndex={-1}
                      onDragOver={event => {
                        if (!canDropFile || !event.dataTransfer.types.includes("Files")) return;
                        event.preventDefault();
                        setDragging(true);
                      }}
                      onDragLeave={event => {
                        if (!rootRef.current?.contains(event.relatedTarget as Node | null))
                          setDragging(false);
                      }}
                      onDrop={event => {
                        if (!canDropFile || !event.dataTransfer.files.length) return;
                        event.preventDefault();
                        setDragging(false);
                        const [dropped] = Array.from(event.dataTransfer.files);
                        void dataTransfer
                          ?.readDroppedFile?.(dropped)
                          .then(file => {
                            if (file) setImportFile(file);
                            else toast.error(t("import.unsupported"));
                          })
                          .catch(error => {
                            console.error("读取拖入的文件失败:", error);
                            toast.error(
                              error instanceof Error ? error.message : t("import.readFailed")
                            );
                          });
                      }}
                      onPointerDownCapture={event => {
                        if (
                          event.target instanceof Node &&
                          rootRef.current?.contains(event.target) &&
                          !isEditableTarget(event.target)
                        ) {
                          rootRef.current.focus({ preventScroll: true });
                        }
                      }}
                      className={cn(
                        "relative flex h-full w-full flex-col overflow-hidden",
                        !bare && "bg-surface border-line-1 shadow-card rounded-tau-md border",
                        className,
                        {
                          "cursor-col-resize select-none": isResizing,
                        }
                      )}
                    >
                      <div className="shrink-0">
                        <ViewTabs
                          pluginManager={pluginMgr}
                          viewRegistry={viewRegistry}
                          onCreateView={handleCreateView}
                          onDeleteView={handleDeleteView}
                          onActiveViewIdChange={onActiveViewIdChange}
                          onRenameView={handleRenameView}
                          onUpdateView={handleUpdateView}
                          onReorderViews={handleReorderViews}
                          theme={finalTheme}
                          bare={bare}
                          readonly={!!readonly}
                          allowViewEditing={Boolean(config?.allowViewEditing)}
                          allowAddColumn={config?.allowAddColumn !== false}
                          toolbar={toolbar}
                          dataMenu={
                            <DataMenu
                              pluginManager={pluginMgr}
                              readonly={!!readonly}
                              allowImport={config?.allowAddRow !== false}
                              onImport={setImportFile}
                            />
                          }
                        />
                      </div>
                      <RelationIssueBanner readonly={!!readonly} />
                      <ImportResultBanner readonly={!!readonly} />
                      <PasteOverflowPrompt
                        rootRef={rootRef}
                        onResolve={clipboard.resolvePendingPaste}
                      />
                      <PasteResultBar onShowMark={showFirstMark} />
                      {dragging && (
                        <div className="border-accent bg-surface/95 pointer-events-none absolute inset-3 z-40 grid place-items-center rounded-xl border-[1.5px] border-dashed">
                          <div className="text-center">
                            <div className="text-ink-1 font-medium">
                              {t("import.drop.title", {
                                table: dataTransfer?.title || t("export.defaultName"),
                              })}
                            </div>
                            <div className="text-ink-3 text-tau-meta mt-1">
                              {t("import.drop.hint")}
                            </div>
                          </div>
                        </div>
                      )}
                      {importFile && (
                        <ImportDialog
                          file={importFile}
                          tableTitle={dataTransfer?.title || t("export.defaultName")}
                          pluginManager={pluginMgr}
                          onClose={() => setImportFile(null)}
                        />
                      )}
                      <div className="flex min-h-0 w-full flex-1 flex-col">{View}</div>
                      <ConfirmDialog
                        open={confirmDeleteViewId !== null}
                        onOpenChange={open => {
                          if (!open) setConfirmDeleteViewId(null);
                        }}
                        title={t("view.deleteTitle")}
                        danger
                        confirmText={t("common.delete")}
                        onConfirm={() => handleConfirmDeleteView()}
                      />
                    </div>
                  </ViewRegistryContext.Provider>
                </DatabaseContext.Provider>
              </DatabaseWriteContext.Provider>
            </DatabaseFocusContext.Provider>
          </DatabaseHostContext.Provider>
        </RelationContext.Provider>
      </DataTransferHostContext.Provider>
    );
  }
);

Database.displayName = "Database";

export default Database;
