import React, { useState } from "react";
import { Plus, X } from "lucide-react";
import { Popover } from "@tau/ui";
import type { CellValue, ColumnDef, RowData } from "../../types";
import { LOOKUP_TYPE, RELATION_TYPE, primaryColumnOf, relationIdsOf } from "../../core/relations";
import { useRelationContext } from "../../RelationHostContext";
import { useRelationStack } from "../../components/RowDetailModal/RelationStackContext";
import { useDatabaseI18n } from "../../i18n";
import { RelationPicker } from "./RelationPicker";
import { useRelationTarget } from "./useRelationTarget";

/** 关联行超过这个数量时折叠，点击展开 */
const COLLAPSED_LIMIT = 8;
/** 每个关联行除标题外展示的属性数 */
const ROW_PROPERTIES = 2;
const noop = () => {};

/**
 * 行详情里的关联字段：展开成关联行列表，每行给标题和目标表的前两个属性；
 * 点行叠开它的详情（不在详情里时交给宿主打开），悬停出现移除，末尾可再关联。
 */
const RelationDetail: React.FC<{
  value: CellValue;
  column: ColumnDef;
  theme: "light" | "dark";
  readonly: boolean;
  onCellValueChange: (value: CellValue) => void;
}> = ({ value, column, theme, readonly, onCellValueChange }) => {
  const { t } = useDatabaseI18n();
  const { host, pluginManager } = useRelationContext();
  const stack = useRelationStack();
  const target = useRelationTarget(column);
  const [expanded, setExpanded] = useState(false);
  const [picking, setPicking] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const ids = relationIdsOf(value);

  if (target.missing)
    return (
      <span className="text-ink-3 text-tau-sm px-2">
        {ids.length ? t("relation.missingCount", { count: ids.length }) : t("row.emptyValue")}
      </span>
    );

  const rows = ids.flatMap(id => {
    const row = target.rowById.get(id);
    return row ? [row] : [];
  });
  const shown = expanded ? rows : rows.slice(0, COLLAPSED_LIMIT);
  const primary = target.table ? primaryColumnOf(target.table.columns) : undefined;
  const properties = (target.table?.columns ?? [])
    .filter(
      item =>
        item !== primary && !item.hidden && item.type !== RELATION_TYPE && item.type !== LOOKUP_TYPE
    )
    .slice(0, ROW_PROPERTIES);
  const tableTitle = target.table?.title || t("relation.targetFallback");
  const open = (row: RowData) => {
    if (target.targetId === undefined) return;
    if (stack) stack.push(target.targetId, row.id);
    else host?.openRow?.(target.targetId, row.id);
  };

  return (
    <div className="ring-line-1 my-1 flex w-full flex-col overflow-hidden rounded-lg ring-1 ring-inset">
      {shown.map(row => (
        <div
          key={row.id}
          role="button"
          tabIndex={0}
          className="group/rel hover:bg-hover border-line-2 flex h-9 cursor-pointer items-center gap-2 border-t pr-1.5 pl-3 first:border-t-0"
          onClick={() => open(row)}
          onKeyDown={event => {
            if (event.key === "Enter") open(row);
          }}
        >
          <span className="text-ink-1 min-w-0 flex-1 truncate">
            {target.titleOf(row) || t("common.unnamed")}
          </span>
          {properties.map(property => {
            const Renderer = pluginManager.getPlugin(property.type)?.Renderer;
            const cell = row[property.id];
            if (!Renderer || cell === null || cell === undefined || cell === "") return null;
            return (
              <span key={property.id} className="flex h-full max-w-[40%] flex-none items-center">
                <Renderer
                  value={pluginManager.transformAfterLoad(property.type, cell, property.config)}
                  column={property}
                  theme={theme}
                  readonly
                  onCellValueChange={noop}
                />
              </span>
            );
          })}
          {!readonly && (
            <button
              type="button"
              aria-label={t("relation.remove")}
              className="text-ink-3 hover:text-ink-1 grid size-6 flex-none place-items-center rounded-md opacity-0 group-hover/rel:opacity-100"
              onClick={event => {
                event.stopPropagation();
                onCellValueChange(ids.filter(id => id !== row.id));
              }}
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      ))}
      {rows.length > COLLAPSED_LIMIT && !expanded && (
        <button
          type="button"
          className="text-ink-3 hover:text-ink-1 text-tau-sm border-line-2 h-8 border-t px-3 text-left"
          onClick={() => setExpanded(true)}
        >
          {t("relation.moreRows", { count: rows.length - COLLAPSED_LIMIT })}
        </button>
      )}
      {!readonly && (
        <>
          <button
            ref={setAnchor}
            type="button"
            className="text-ink-3 hover:text-ink-1 text-tau-sm border-line-2 flex h-8 items-center gap-1.5 px-3 text-left [&:not(:first-child)]:border-t"
            onClick={() => setPicking(true)}
          >
            <Plus className="size-3.5" />
            {t("relation.addRelation", { table: tableTitle })}
          </button>
          <Popover
            anchor={anchor}
            placement="bottom-start"
            open={picking}
            onOpenChange={setPicking}
            arrow={false}
            className="w-auto p-0"
          >
            <RelationPicker
              column={column}
              value={ids}
              onChange={onCellValueChange}
              onClose={() => setPicking(false)}
            />
          </Popover>
        </>
      )}
    </div>
  );
};

export default RelationDetail;
