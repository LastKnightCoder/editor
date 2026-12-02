import { useContext, type ReactNode } from "react";
import { ArrowUpRight, ChevronLeft, X } from "lucide-react";
import { IconButton, Tooltip, toast } from "@tau/ui";
import type { CellValue, ColumnDef, RowData } from "../../types";
import type PluginManager from "../../PluginManager";
import { LOOKUP_TYPE, primaryColumnOf } from "../../core/relations";
import { useDatabaseStore } from "../../hooks";
import { RelationContext } from "../../RelationHostContext";
import { useDatabaseI18n } from "../../i18n";
import PropertyRow from "./PropertyRow";

export interface RelatedFrame {
  targetId: number;
  rowId: string;
}

interface RelatedRowFrameInput {
  frame: RelatedFrame | null;
  /** 返回胶囊上的文字：上一层的行标题 */
  backTitle: string;
  theme: "light" | "dark";
  readonly: boolean;
  pluginManager: PluginManager;
  onBack(): void;
  onClose(): void;
  /** 目标是本表时沿用详情自己的写入 */
  commitSelf(rowId: string, columnId: string, value: CellValue): void;
}

const noop = () => {};

/**
 * 叠开的关联行：同一个详情换成目标行的标题与字段。字段可改时经宿主写入目标表；
 * 引用列只在目标表自己的页面里计算，这里不显示。正文留给「在原表中打开」。
 */
export function useRelatedRowFrame({
  frame,
  backTitle,
  theme,
  readonly,
  pluginManager,
  onBack,
  onClose,
  commitSelf,
}: RelatedRowFrameInput): { title: string; header: ReactNode; body: ReactNode } | null {
  const { t } = useDatabaseI18n();
  // 详情也可能脱离 Database 单独渲染：没有关联上下文时不会叠开
  const host = useContext(RelationContext)?.host ?? null;
  const related = useDatabaseStore(state => state.related);
  const selfColumns = useDatabaseStore(state => state.columns);
  const selfRows = useDatabaseStore(state => state.rows);
  if (!frame) return null;
  const isSelf = frame.targetId === related.selfId;
  const snapshot = related.tables.get(frame.targetId);
  const columns = isSelf ? selfColumns : (snapshot?.columns ?? []);
  const row: RowData | undefined = (isSelf ? selfRows : (snapshot?.rows ?? [])).find(
    item => item.id === frame.rowId
  );
  const tableTitle = snapshot?.title || t("relation.targetFallback");
  const primary = primaryColumnOf(columns);
  const title = row && primary ? pluginManager.getCellText(row[primary.id], primary) : "";
  const writable = !readonly && (isSelf || Boolean(host?.patchRow));
  const commit = async (rowId: string, columnId: string, value: CellValue, expected: CellValue) => {
    if (isSelf) return commitSelf(rowId, columnId, value);
    const column = columns.find(item => item.id === columnId);
    if (!column || !row) return;
    const next = pluginManager.transformBeforeSave(column.type, value, column.config);
    try {
      const applied = await host?.patchRow?.(
        frame.targetId,
        rowId,
        { [columnId]: next },
        { [columnId]: expected ?? null }
      );
      if (!applied) toast.error(t("relation.saveConflict"));
      return Boolean(applied);
    } catch (error) {
      console.error("保存关联行属性失败:", error);
      toast.error(t("relation.saveFailed"));
      return false;
    }
  };

  const header = (
    <div className="flex h-[50px] shrink-0 items-center gap-1.5 pr-3 pl-4">
      <button
        type="button"
        onClick={onBack}
        className="text-ink-2 hover:bg-hover text-tau-meta flex h-7 min-w-0 items-center gap-0.5 rounded-[8px] pr-2 pl-1"
      >
        <ChevronLeft className="size-4 shrink-0" strokeWidth={1.75} />
        <span className="truncate">{backTitle || t("common.unnamed")}</span>
      </button>
      <span className="text-ink-3 text-tau-meta shrink-0">
        {t("relation.frameFrom", { table: tableTitle })}
      </span>
      <span className="flex-1" />
      {host?.openRow && !isSelf && (
        <Tooltip content={t("relation.openInTable", { table: tableTitle })}>
          <IconButton
            aria-label={t("relation.openInTable", { table: tableTitle })}
            className="size-7 rounded-[8px]"
            onClick={() => host.openRow?.(frame.targetId, frame.rowId)}
          >
            <ArrowUpRight className="size-[15px]" />
          </IconButton>
        </Tooltip>
      )}
      <IconButton aria-label={t("common.close")} className="size-7 rounded-[8px]" onClick={onClose}>
        <X className="size-[15px]" />
      </IconButton>
    </div>
  );

  const body = row ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8 pt-2 pb-10">
      <h2 className="text-tau-title text-ink-1 mt-2 mb-5 font-semibold">
        {title || t("common.unnamed")}
      </h2>
      <div className="flex max-w-[560px] flex-col gap-px">
        {columns
          .filter(column => column !== primary && !column.hidden && column.type !== LOOKUP_TYPE)
          .map(column => (
            <FrameProperty
              key={`${frame.targetId}:${row.id}:${column.id}`}
              row={row}
              column={column}
              pluginManager={pluginManager}
              theme={theme}
              readonly={!writable}
              onCommit={commit}
            />
          ))}
      </div>
    </div>
  ) : (
    <div className="text-ink-3 text-tau-sm flex flex-1 items-center justify-center">
      {t("relation.frameGone")}
    </div>
  );
  return { title, header, body };
}

function FrameProperty({
  row,
  column,
  pluginManager,
  theme,
  readonly,
  onCommit,
}: {
  row: RowData;
  column: ColumnDef;
  pluginManager: PluginManager;
  theme: "light" | "dark";
  readonly: boolean;
  onCommit(
    rowId: string,
    columnId: string,
    value: CellValue,
    expected: CellValue
  ): Promise<boolean | void>;
}) {
  return (
    <PropertyRow
      rowId={row.id}
      column={column}
      value={pluginManager.transformAfterLoad(column.type, row[column.id], column.config)}
      storedValue={row[column.id] ?? null}
      pluginManager={pluginManager}
      theme={theme}
      readonly={readonly}
      fixedLabel
      columnOrder={[]}
      moveColumn={noop}
      allowDelete={false}
      onCommit={onCommit}
      onEditColumn={noop}
      onDeleteColumn={noop}
      onColumnChange={noop}
    />
  );
}
