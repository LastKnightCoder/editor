import React, {
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Plus, ChevronDown, ChevronUp, Lock } from "lucide-react";
import { useMemoizedFn } from "ahooks";
import {
  cn,
  ConfirmDialog,
  Dialog,
  FADE_SCROLL_CLASS,
  ImagePreview,
  useEdgeFade,
  toast,
} from "@tau/ui";
import { isEditableTarget } from "@tau/ui";
import {
  BrowserImage,
  RowDetailCloseContext,
  useDatabaseSlots,
  type RowDetailBodyHandle,
} from "../../DatabaseHostContext";
import type { CellValue, ColumnCellValue, ColumnDef } from "../../types";
import type PluginManager from "../../PluginManager";
import ColumnEditModal from "../../views/TableView/components/ColumnEditModal";
import { useDatabaseStore } from "../../hooks";
import PropertyRow from "./PropertyRow";
import { getRowDeriver } from "../../core/formula";
import { deriveRelatedRows } from "../../core/relations";
import { useDatabaseI18n } from "../../i18n";
import RowCover from "./RowCover";
import { DatabaseWriteContext } from "../../DatabaseWriteContext";
import RowDetailHeader from "./RowDetailHeader";
import TitleField from "./TitleField";
import { RelationStackContext } from "./RelationStackContext";
import { useRelatedRowFrame, type RelatedFrame } from "./RelatedRowFrame";
import {
  collectFoldedColumnIds,
  coverImagesOf,
  isEmptyCellValue,
  neighborRowIds,
  orderVisibleColumns,
} from "./utils";

interface RowDetailModalProps {
  rowId: string;
  columns: ColumnDef[];
  pluginManager: PluginManager;
  theme: "light" | "dark";
  onClose: () => void;
  onAddColumn?: () => void;
  /** 删除行的入口，确认流程由视图负责。 */
  onDeleteRow?: (rowId: string) => void;
  readonly?: boolean;
  allowDeleteColumn?: boolean;
}

/**
 * 行详情：左正文、右属性栏；弹窗内容宽度不足 960 时退化为单栏（标题 → 属性 → 正文），
 * 两种形态是同一棵树，只靠容器查询与 order / display:contents 重排，编辑器不会重挂载。
 * 属性与标题实时写回 store；正文由宿主提供，离开时调用 flush，提交失败期间锁住关闭与切换。
 * 宿主可经 rowDetail 选项接管头部左侧、把窄窗口属性折成摘要，对无正文目标的行只展示字段，
 * 或按行改用宿主面板（不开弹窗）。
 * 上一条 / 下一条按当前视图投影后的行序。
 */
const RowDetailModal: React.FC<RowDetailModalProps> = memo(
  ({
    rowId,
    columns,
    pluginManager,
    theme,
    onClose,
    onAddColumn,
    onDeleteRow,
    readonly = false,
    allowDeleteColumn = true,
  }) => {
    const { t } = useDatabaseI18n();
    const [currentId, setCurrentId] = useState(rowId);
    const store = useDatabaseStore();
    const commitRowPatch = useContext(DatabaseWriteContext);
    const { RowDetailBody, retainRowDetail, rowDetail, Image = BrowserImage } = useDatabaseSlots();
    const form = rowDetail?.useForm?.(currentId) ?? "body";
    const Panel = form === "panel" ? rowDetail?.Panel : undefined;
    const fieldsOnly = form === "fields";
    const [leadSlot, setLeadSlot] = useState<HTMLElement | null>(null);
    const [saveFailed, setSaveFailed] = useState(false);
    const [summaryOpen, setSummaryOpen] = useState(false);
    const bodyRef = useRef<RowDetailBodyHandle>(null);
    // 叠开的关联行；每层记下进入时上一层的标题，作为返回胶囊的文字
    const [stack, setStack] = useState<(RelatedFrame & { backTitle: string })[]>([]);
    const [stackRowId, setStackRowId] = useState(currentId);
    if (stackRowId !== currentId) {
      setStackRowId(currentId);
      setStack([]);
    }
    const {
      row: storedRow,
      rowIds,
      columnOrder,
      moveColumn,
      editColumn,
      deleteColumn,
      columnWidths,
      updateCellValue,
      activeView,
    } = useDatabaseStore(state => ({
      row: state.rows.find(r => r.id === currentId),
      rowIds: state.projection.rowIds,
      columnOrder: state.viewConfig.columnOrder,
      moveColumn: state.moveColumn,
      editColumn: state.editColumn,
      deleteColumn: state.deleteColumn,
      columnWidths: state.columnWidths,
      updateCellValue: state.updateCellValue,
      activeView: state.views.find(view => view.id === state.activeViewId),
    }));
    const projectedRow = useDatabaseStore(state =>
      state.projection.rows.find(item => item.id === currentId)
    );
    const related = useDatabaseStore(state => state.related);
    const allRows = useDatabaseStore(state => state.rows);

    const [retainedRow, setRetainedRow] = useState(storedRow);
    if (storedRow && retainedRow !== storedRow) setRetainedRow(storedRow);
    const row =
      storedRow ?? (retainRowDetail && retainedRow?.id === currentId ? retainedRow : undefined);

    // 公式、引用与关联标题只在派生行里；宿主正文仍拿存储行，避免派生值被当作补丁写回。
    // 筛选之外打开的行也使用同一条关联与公式派生管线。
    const displayRow = useMemo(() => {
      if (!row) return undefined;
      if (projectedRow && projectedRow.id === row.id) return projectedRow;
      const rows = allRows.some(item => item.id === row.id) ? allRows : [...allRows, row];
      const derived =
        deriveRelatedRows(rows, columns, related, pluginManager).find(item => item.id === row.id) ??
        row;
      return getRowDeriver(columns, pluginManager)?.(derived) ?? derived;
    }, [row, projectedRow, columns, pluginManager, allRows, related]);

    const orderedColumns = useMemo(
      () => orderVisibleColumns(columns, columnOrder),
      [columns, columnOrder]
    );
    const primaryColumn = orderedColumns.find(col => col.isPrimary);
    const propertyColumns = orderedColumns.filter(col => !col.isPrimary);

    const [editingColumnId, setEditingColumnId] = useState<string | null>(null);
    const [confirmDeleteColumn, setConfirmDeleteColumn] = useState<ColumnDef | null>(null);
    const [previewIndex, setPreviewIndex] = useState<number | null>(null);
    const [showEmpty, setShowEmpty] = useState(false);
    // 折叠集合在进入某行时定格：填了又清空的字段留在原位，不会突然跳走
    const [fold, setFold] = useState<{ rowId: string; ids: Set<string> } | null>(null);
    if (row && fold?.rowId !== row.id) {
      setFold({ rowId: row.id, ids: collectFoldedColumnIds(row, propertyColumns, pluginManager) });
      setShowEmpty(false);
      setPreviewIndex(null);
      setSummaryOpen(false);
    }

    const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);
    const [mainEl, setMainEl] = useState<HTMLDivElement | null>(null);
    const [railEl, setRailEl] = useState<HTMLElement | null>(null);
    useEdgeFade(bodyEl);
    useEdgeFade(mainEl);
    useEdgeFade(railEl);

    useEffect(() => {
      if (!row) onClose();
    }, [row, onClose]);

    const commitCell = useMemoizedFn((targetRowId: string, columnId: string, value: CellValue) => {
      if (commitRowPatch) {
        Promise.resolve(commitRowPatch(targetRowId, { [columnId]: value })).catch(error => {
          console.error("保存行属性失败:", error);
        });
        return;
      }
      const column = columns.find(col => col.id === columnId);
      const next = column
        ? pluginManager.transformBeforeSave(column.type, value, column.config)
        : value;
      updateCellValue(targetRowId, columnId, next);
    });

    const saveFailedRef = useRef(false);
    const reportSaveFailure = useMemoizedFn((failed: boolean) => {
      saveFailedRef.current = failed;
      setSaveFailed(failed);
    });

    const flushDescription = useMemoizedFn(async () => {
      try {
        await bodyRef.current?.flush();
        return true;
      } catch (error) {
        console.warn("[database] 行详情正文尚未提交", { rowId: currentId }, error);
        // 正文插槽原位给出恢复入口时只说明为什么走不了
        toast.error(saveFailedRef.current ? t("row.saveLocked") : t("row.saveFailed"));
        return false;
      }
    });
    const requestedRow = useRef(rowId);
    useEffect(() => {
      if (requestedRow.current === rowId) return;
      requestedRow.current = rowId;
      void flushDescription().then(saved => {
        if (saved && requestedRow.current === rowId) setCurrentId(rowId);
      });
    }, [rowId, flushDescription]);

    const handleClose = useMemoizedFn(async () => {
      if (!(await flushDescription())) return false;
      onClose();
      return true;
    });

    // 当前行离开结果后，上一条 / 下一条从它最后所在的位置继续
    const lastIndex = useRef<{ rowId: string; index: number } | null>(null);
    const liveIndex = rowIds.indexOf(currentId);
    if (liveIndex >= 0) lastIndex.current = { rowId: currentId, index: liveIndex };
    const { index, prev, next } = neighborRowIds(
      rowIds,
      currentId,
      lastIndex.current?.rowId === currentId ? lastIndex.current.index : undefined
    );
    const goTo = useMemoizedFn(async (targetId: string | null) => {
      if (!targetId) return;
      if (await flushDescription()) setCurrentId(targetId);
    });

    const handleKeyDown = useMemoizedFn((e: KeyboardEvent<HTMLDivElement>) => {
      if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      // 叠开关联行时 K / J 不切换，避免分不清在切哪张表
      if (stack.length) return;
      if (isEditableTarget(e.target)) return;
      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        void goTo(e.key === "j" ? next : prev);
      }
    });

    const handleSaveColumnConfig = useMemoizedFn(
      (columnData: Partial<ColumnDef>, cellValues?: ColumnCellValue[]) => {
        if (!editingColumnId) return;
        editColumn(editingColumnId, columnData, cellValues);
        setEditingColumnId(null);
      }
    );

    const handleDeleteColumn = useMemoizedFn((column: ColumnDef) => {
      if (readonly || column.isPrimary || !allowDeleteColumn) return;
      setConfirmDeleteColumn(column);
    });

    const handleColumnConfigChange = useMemoizedFn((updated: ColumnDef) => {
      // 在选项编辑器里新建的选项要同步到列配置
      editColumn(updated.id, updated);
    });

    const editingColumnData = useMemo(() => {
      if (!editingColumnId) return null;
      const found = columns.find(col => col.id === editingColumnId);
      if (!found) return null;
      return { ...found, width: columnWidths[editingColumnId] || found.width || 200 } as ColumnDef;
    }, [editingColumnId, columns, columnWidths]);

    const top = stack[stack.length - 1] ?? null;
    const frame = useRelatedRowFrame({
      frame: top,
      backTitle: top?.backTitle ?? "",
      theme,
      readonly,
      pluginManager,
      onBack: () => setStack(items => items.slice(0, -1)),
      onClose: () => void handleClose(),
      commitSelf: commitCell,
    });

    if (!row) return null;

    const title = primaryColumn
      ? pluginManager.getCellText(displayRow?.[primaryColumn.id], primaryColumn)
      : "";
    const foldedIds = fold?.ids ?? new Set<string>();
    const isHidden = (column: ColumnDef) =>
      foldedIds.has(column.id) && isEmptyCellValue(row[column.id]);
    const hiddenCount = propertyColumns.filter(isHidden).length;
    const visibleColumns = showEmpty ? propertyColumns : propertyColumns.filter(c => !isHidden(c));
    const cover = coverImagesOf(row, propertyColumns, column =>
      pluginManager.hasCapability(column.type, "images")
    );
    const compact = Boolean(rowDetail?.compactProperties) && !fieldsOnly;
    const summary = compact
      ? propertyColumns
          .map(column => ({
            column,
            text: pluginManager.getCellText(displayRow?.[column.id], column),
          }))
          .filter(item => item.text)
          .slice(0, 3)
      : [];
    const lockedReason = saveFailed ? t("row.saveLocked") : undefined;
    // 宿主面板形态（如任务抽屉）：不开弹窗，导航与只读属性交给面板摆放
    if (Panel)
      return (
        <RowDetailCloseContext.Provider value={handleClose}>
          <Panel
            key={row.id}
            row={row}
            index={index}
            total={rowIds.length}
            onPrev={prev ? () => void goTo(prev) : undefined}
            onNext={next ? () => void goTo(next) : undefined}
            onClose={() => void handleClose()}
            propertyCount={propertyColumns.length}
            properties={
              <div className="flex flex-col gap-px">
                {propertyColumns.map(column => (
                  <PropertyRow
                    key={`${row.id}:${column.id}`}
                    rowId={row.id}
                    column={column}
                    value={displayRow?.[column.id]}
                    pluginManager={pluginManager}
                    theme={theme}
                    readonly
                    columnOrder={columnOrder}
                    moveColumn={moveColumn}
                    allowDelete={false}
                    onCommit={commitCell}
                    onEditColumn={setEditingColumnId}
                    onDeleteColumn={handleDeleteColumn}
                    onColumnChange={handleColumnConfigChange}
                  />
                ))}
              </div>
            }
          />
        </RowDetailCloseContext.Provider>
      );
    const relationStack = {
      push: (targetId: number, rowId: string) =>
        setStack(items => [...items, { targetId, rowId, backTitle: frame?.title ?? title }]),
    };
    if (frame)
      return (
        <RowDetailCloseContext.Provider value={handleClose}>
          <RelationStackContext.Provider value={relationStack}>
            <Dialog
              open
              // Esc 与点外部先退一层，退到底层后再关闭
              onOpenChange={open => !open && setStack(items => items.slice(0, -1))}
              title={frame.title || t("row.detailTitle")}
              width={640}
              height={720}
              className="overflow-hidden"
              header={frame.header}
            >
              {frame.body}
            </Dialog>
          </RelationStackContext.Provider>
        </RowDetailCloseContext.Provider>
      );
    const propertyList = (
      <>
        <div className="flex flex-col gap-px">
          {visibleColumns.map(column => (
            <PropertyRow
              key={`${row.id}:${column.id}`}
              rowId={row.id}
              column={column}
              value={displayRow?.[column.id]}
              pluginManager={pluginManager}
              theme={theme}
              readonly={readonly}
              columnOrder={columnOrder}
              moveColumn={moveColumn}
              allowDelete={allowDeleteColumn}
              onCommit={commitCell}
              onEditColumn={setEditingColumnId}
              onDeleteColumn={handleDeleteColumn}
              onColumnChange={handleColumnConfigChange}
            />
          ))}
        </div>
        {((!readonly && onAddColumn) || hiddenCount > 0) && (
          <div className="mt-0.5 flex flex-wrap gap-0.5">
            {!readonly && onAddColumn && (
              <button type="button" onClick={onAddColumn} className={GHOST_BUTTON_CLASS}>
                <Plus className="size-3.5" strokeWidth={1.75} />
                {t("row.addProperty")}
              </button>
            )}
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setShowEmpty(v => !v)}
                className={GHOST_BUTTON_CLASS}
              >
                {showEmpty ? (
                  <ChevronUp className="size-3.5" strokeWidth={1.75} />
                ) : (
                  <ChevronDown className="size-3.5" strokeWidth={1.75} />
                )}
                {showEmpty
                  ? t("row.hideEmptyProperties")
                  : t("row.emptyProperties", { count: hiddenCount })}
              </button>
            )}
          </div>
        )}
      </>
    );

    return (
      <RowDetailCloseContext.Provider value={handleClose}>
        <RelationStackContext.Provider value={relationStack}>
          <Dialog
            open
            onOpenChange={open => !open && void handleClose()}
            title={title || t("row.detailTitle")}
            width={fieldsOnly ? 640 : 1120}
            height={fieldsOnly ? undefined : 880}
            onKeyDown={handleKeyDown}
            className="overflow-hidden"
            header={
              <RowDetailHeader
                viewName={activeView?.name}
                viewType={activeView?.type}
                title={title}
                index={index}
                total={rowIds.length}
                lead={
                  rowDetail?.hostLead && !fieldsOnly ? (
                    <div ref={setLeadSlot} className="flex min-w-0 flex-1 items-center" />
                  ) : undefined
                }
                away={index < 0 && retainRowDetail}
                lockedReason={lockedReason}
                onPrev={prev ? () => void goTo(prev) : undefined}
                onNext={next ? () => void goTo(next) : undefined}
                onDeleteRow={onDeleteRow && !readonly ? () => onDeleteRow(row.id) : undefined}
                onClose={() => void handleClose()}
              />
            }
          >
            <div className="@container/row-detail flex min-h-0 flex-1 flex-col">
              <div
                ref={setBodyEl}
                className={cn(
                  FADE_SCROLL_CLASS,
                  "flex min-h-0 flex-1 flex-col pb-16 pl-8 pr-[26px]",
                  fieldsOnly
                    ? "pb-8"
                    : "@min-[960px]/row-detail:grid @min-[960px]/row-detail:grid-cols-[minmax(0,1fr)_320px] @min-[960px]/row-detail:grid-rows-[minmax(0,1fr)] @min-[960px]/row-detail:overflow-hidden @min-[960px]/row-detail:border-r-0 @min-[960px]/row-detail:p-0"
                )}
              >
                <div
                  ref={setMainEl}
                  className={cn(
                    FADE_SCROLL_CLASS,
                    "contents",
                    !fieldsOnly &&
                      "@min-[960px]/row-detail:block @min-[960px]/row-detail:pb-[72px] @min-[960px]/row-detail:pl-[60px] @min-[960px]/row-detail:pr-[46px] @min-[960px]/row-detail:pt-2.5"
                  )}
                >
                  {primaryColumn && (
                    <div className="order-1 mt-2 mb-5 @min-[960px]/row-detail:order-none">
                      {primaryColumn.type === "text" ? (
                        <TitleField
                          key={row.id}
                          rowId={row.id}
                          value={title}
                          placeholder={t("row.titlePlaceholder", { column: primaryColumn.title })}
                          readonly={readonly || Boolean(primaryColumn.readonly)}
                          onCommit={(targetRowId, value) =>
                            commitCell(targetRowId, primaryColumn.id, value)
                          }
                        />
                      ) : (
                        <PropertyRow
                          key={`${row.id}:${primaryColumn.id}`}
                          rowId={row.id}
                          column={primaryColumn}
                          value={displayRow?.[primaryColumn.id]}
                          pluginManager={pluginManager}
                          theme={theme}
                          readonly={readonly}
                          columnOrder={columnOrder}
                          moveColumn={moveColumn}
                          allowDelete={false}
                          onCommit={commitCell}
                          onEditColumn={setEditingColumnId}
                          onDeleteColumn={handleDeleteColumn}
                          onColumnChange={handleColumnConfigChange}
                        />
                      )}
                    </div>
                  )}
                  {compact && (
                    <PropertySummary
                      items={summary}
                      total={propertyColumns.length}
                      open={summaryOpen}
                      onToggle={() => setSummaryOpen(value => !value)}
                    >
                      {propertyList}
                    </PropertySummary>
                  )}
                  {RowDetailBody && !fieldsOnly && (
                    <div className="order-3 mt-7 max-w-[700px] @min-[960px]/row-detail:order-none @min-[960px]/row-detail:mt-0">
                      <RowDetailBody
                        key={row.id}
                        ref={bodyRef}
                        row={row}
                        readonly={readonly}
                        leadSlot={leadSlot}
                        onSaveFailureChange={reportSaveFailure}
                        isRowPresent={() => store.getState().rows.some(item => item.id === row.id)}
                        onRowChange={patch => {
                          if (!store.getState().rows.some(item => item.id === row.id)) return false;
                          if (commitRowPatch) return commitRowPatch(row.id, patch);
                          for (const [field, value] of Object.entries(patch)) {
                            if (field !== "id") commitCell(row.id, field, value);
                          }
                        }}
                      />
                    </div>
                  )}
                </div>

                <aside
                  ref={setRailEl}
                  className={cn(
                    FADE_SCROLL_CLASS,
                    "order-2",
                    compact && "hidden @min-[960px]/row-detail:block",
                    fieldsOnly && "mt-1",
                    "@min-[960px]/row-detail:order-none @min-[960px]/row-detail:pb-10 @min-[960px]/row-detail:pl-[26px] @min-[960px]/row-detail:pr-4 @min-[960px]/row-detail:pt-1.5"
                  )}
                >
                  {cover.length > 0 && (
                    <RowCover
                      rowId={row.id}
                      image={cover[0]}
                      onPreview={() => setPreviewIndex(0)}
                    />
                  )}
                  {readonly && !fieldsOnly && (
                    <div className="text-ink-3 text-tau-micro mb-1.5 flex h-7 items-center gap-1.5 px-2">
                      <Lock className="size-3" strokeWidth={2} />
                      {t("row.readonlyProperties")}
                    </div>
                  )}
                  {propertyList}
                </aside>
              </div>
            </div>

            <ImagePreview
              images={cover.map(image => ({ src: image.url, alt: image.alt }))}
              index={previewIndex ?? 0}
              onIndexChange={setPreviewIndex}
              open={previewIndex !== null}
              onOpenChange={open => !open && setPreviewIndex(null)}
              ImageComponent={Image}
            />
            {editingColumnData && (
              <ColumnEditModal
                open
                column={editingColumnData}
                onCancel={() => setEditingColumnId(null)}
                onSave={handleSaveColumnConfig}
                theme={theme}
                pluginManager={pluginManager}
              />
            )}
            <ConfirmDialog
              open={confirmDeleteColumn !== null}
              onOpenChange={open => {
                if (!open) setConfirmDeleteColumn(null);
              }}
              title={t("row.deletePropertyTitle")}
              context={confirmDeleteColumn?.title}
              impact={t("row.deletePropertyImpact")}
              danger
              confirmText={t("common.delete")}
              onConfirm={() => {
                const column = confirmDeleteColumn;
                if (column) deleteColumn(column.id);
              }}
            />
          </Dialog>
        </RelationStackContext.Provider>
      </RowDetailCloseContext.Provider>
    );
  }
);

/** 窄窗口的字段摘要：前几个有值的字段一行带过，「全部 N 个字段」原位展开，正文紧随标题 */
function PropertySummary({
  items,
  total,
  open,
  onToggle,
  children,
}: {
  items: { column: ColumnDef; text: string }[];
  total: number;
  open: boolean;
  onToggle(): void;
  children: React.ReactNode;
}) {
  const { t } = useDatabaseI18n();
  if (!total) return null;
  return (
    <div className="order-2 -mt-2 mb-1 @min-[960px]/row-detail:hidden">
      <div className="text-tau-meta text-ink-2 flex flex-wrap items-center gap-x-3.5 gap-y-1">
        {items.map(({ column, text }) => (
          <span key={column.id} className="flex max-w-full min-w-0 items-baseline gap-1">
            <span className="text-ink-3 shrink-0">{column.title}</span>
            <span className="truncate">{text}</span>
          </span>
        ))}
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="text-accent-text flex items-center gap-1 hover:underline hover:underline-offset-[3px]"
        >
          <Lock className="size-3" strokeWidth={2} />
          {t("row.allProperties", { count: total })}
          {open ? (
            <ChevronUp className="size-3" strokeWidth={2} />
          ) : (
            <ChevronDown className="size-3" strokeWidth={2} />
          )}
        </button>
      </div>
      {open && <div className="bg-page mt-2 rounded-[10px] px-2 py-1">{children}</div>}
    </div>
  );
}

const GHOST_BUTTON_CLASS =
  "text-ink-3 hover:bg-hover hover:text-ink-2 text-tau-meta ease-tau-out flex h-8 items-center gap-1.5 rounded-[7px] px-2 transition-colors";

RowDetailModal.displayName = "RowDetailModal";

export default RowDetailModal;
