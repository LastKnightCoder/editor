import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { ArrowUpRight, Check, Plus } from "lucide-react";
import { cn, toast } from "@tau/ui";
import type { ColumnDef, RowData } from "../../types";
import { relationConfigOf } from "../../core/relations";
import { useRelationContext } from "../../RelationHostContext";
import { useDatabaseI18n } from "../../i18n";
import { RelationChip } from "./RelationChip";
import { useRelationTarget } from "./useRelationTarget";

/** 选择列表一次最多渲染的行数；更多结果靠搜索缩小 */
const LIST_LIMIT = 100;

interface RelationPickerProps {
  column: ColumnDef;
  value: string[];
  onChange(ids: string[]): void;
  /** 「只关联一行」选中后、Esc 时调用 */
  onClose(): void;
  /** 批量编辑时单选完成保留面板，Esc 仍关闭所属浮层 */
  onEscape?(): void;
}

/** 关联选择：已选胶囊、搜索与目标行列表在同一块，点击或回车切换选中 */
export const RelationPicker: React.FC<RelationPickerProps> = ({
  column,
  value,
  onChange,
  onClose,
  onEscape,
}) => {
  const { t } = useDatabaseI18n();
  const { host } = useRelationContext();
  const target = useRelationTarget(column);
  const single = relationConfigOf(column).limit === "one";
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [creating, setCreating] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const session = useRef<object>({});
  const pendingCreate = useRef<object | null>(null);
  const selectionKey = JSON.stringify(value);
  const current = useRef({ column, selectionKey });
  if (current.current.column !== column || current.current.selectionKey !== selectionKey) {
    current.current = { column, selectionKey };
    session.current = {};
    pendingCreate.current = null;
  }
  useLayoutEffect(
    () => () => {
      session.current = {};
      pendingCreate.current = null;
    },
    []
  );
  useEffect(() => {
    setQuery("");
    setActive(0);
  }, [column]);
  useEffect(() => setCreating(false), [column, selectionKey]);
  const selected = new Set(value);
  const tableTitle = target.table?.title || t("relation.targetFallback");

  const matches = useMemo(() => {
    const rows = target.table?.rows ?? [];
    const text = query.trim().toLowerCase();
    if (!text) return rows;
    return rows.filter(
      row =>
        target.titleOf(row).toLowerCase().includes(text) ||
        target.hintOf(row).toLowerCase().includes(text)
    );
  }, [target, query]);
  const visible = matches.slice(0, LIST_LIMIT);
  const canCreate = Boolean(
    host?.createRow && target.targetId !== undefined && query.trim() && !matches.length
  );
  const optionCount = canCreate ? 1 : visible.length;

  const changeSelection = useMemoizedFn((ids: string[]) => {
    session.current = {};
    pendingCreate.current = null;
    setCreating(false);
    onChange(ids);
  });

  const toggle = useMemoizedFn((row: RowData) => {
    if (single) {
      changeSelection(selected.has(row.id) ? [] : [row.id]);
      if (!selected.has(row.id)) onClose();
      return;
    }
    changeSelection(selected.has(row.id) ? value.filter(id => id !== row.id) : [...value, row.id]);
  });

  const create = useMemoizedFn(async () => {
    if (!host?.createRow || target.targetId === undefined || pendingCreate.current) return;
    const epoch = session.current;
    const request = {};
    pendingCreate.current = request;
    setCreating(true);
    try {
      const id = await host.createRow(target.targetId, query.trim());
      if (session.current !== epoch) return;
      if (!id) {
        toast.error(t("relation.saveFailed"));
        return;
      }
      onChange(single ? [id] : [...value, id]);
      setQuery("");
      if (single) onClose();
    } catch (error) {
      if (session.current === epoch) {
        console.error("新建关联行失败:", error);
        toast.error(t("relation.saveFailed"));
      }
    } finally {
      if (pendingCreate.current === request) {
        pendingCreate.current = null;
        setCreating(false);
      }
    }
  });

  const handleKeyDown = useMemoizedFn((event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!optionCount) return;
      const next = (active + (event.key === "ArrowDown" ? 1 : -1) + optionCount) % optionCount;
      setActive(next);
      listRef.current
        ?.querySelector<HTMLElement>(`[data-index="${next}"]`)
        ?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (canCreate) void create();
      else if (visible[active]) toggle(visible[active]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      (onEscape ?? onClose)();
    } else if (event.key === "Backspace" && !query && value.length) {
      changeSelection(value.slice(0, -1));
    }
  });

  if (target.missing)
    return <div className="text-ink-3 text-tau-sm p-3">{t("relation.missingTarget")}</div>;

  const selectedRows = value.flatMap(id => {
    const row = target.rowById.get(id);
    return row ? [row] : [];
  });

  return (
    <div className="flex w-[340px] flex-col" onKeyDown={handleKeyDown} aria-busy={creating}>
      <div className="border-line-1 flex min-h-9 flex-wrap items-center gap-1 border-b px-2 py-1.5">
        {selectedRows.map(row => (
          <RelationChip
            key={row.id}
            title={target.titleOf(row) || t("common.unnamed")}
            removeLabel={t("relation.remove")}
            onRemove={() => changeSelection(value.filter(id => id !== row.id))}
          />
        ))}
        <input
          autoFocus
          value={query}
          onChange={event => {
            setQuery(event.target.value);
            setActive(0);
          }}
          placeholder={t("relation.searchPlaceholder", { table: tableTitle })}
          className="text-ink-1 placeholder:text-ink-3 text-tau-body h-6 min-w-20 flex-1 bg-transparent outline-none"
        />
      </div>
      <div className="text-ink-3 text-tau-meta flex justify-between px-3 pt-1.5 pb-1">
        <span>
          {matches.length || !query.trim()
            ? t("relation.rowCount", { table: tableTitle, count: matches.length })
            : t("relation.noMatch", { table: tableTitle })}
        </span>
        {!single && value.length > 0 && (
          <span>{t("relation.selectedCount", { count: value.length })}</span>
        )}
      </div>
      <div ref={listRef} className="max-h-[260px] overflow-y-auto px-1.5 pb-1.5">
        {canCreate ? (
          <button
            type="button"
            disabled={creating}
            data-index={0}
            className="text-accent-text bg-hover flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left"
            onMouseDown={event => event.preventDefault()}
            onClick={() => void create()}
          >
            <Plus className="size-3.5" />
            <span className="truncate">{t("relation.createRow", { title: query.trim() })}</span>
          </button>
        ) : (
          visible.map((row, index) => {
            const isSelected = selected.has(row.id);
            return (
              <button
                key={row.id}
                type="button"
                data-index={index}
                className={cn(
                  "flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left",
                  index === active && "bg-hover"
                )}
                onMouseEnter={() => setActive(index)}
                onMouseDown={event => event.preventDefault()}
                onClick={() => toggle(row)}
              >
                <span
                  className={cn(
                    "grid size-4 flex-none place-items-center rounded",
                    isSelected
                      ? "bg-accent text-ink-inverse"
                      : "ring-line-1 ring-[1.5px] ring-inset"
                  )}
                >
                  {isSelected && <Check className="size-3" strokeWidth={2.5} />}
                </span>
                <span className="text-ink-1 min-w-0 flex-1 truncate">
                  {target.titleOf(row) || t("common.unnamed")}
                </span>
                <span className="text-ink-3 text-tau-meta max-w-[40%] truncate">
                  {target.hintOf(row)}
                </span>
              </button>
            );
          })
        )}
        {matches.length > LIST_LIMIT && (
          <div className="text-ink-3 text-tau-meta px-2 py-1.5">
            {t("relation.narrowDown", { count: matches.length - LIST_LIMIT })}
          </div>
        )}
      </div>
      <div className="border-line-1 text-ink-3 text-tau-meta flex items-center gap-3 border-t px-3 py-1.5">
        <span>{t("relation.keyHint")}</span>
        {host?.openTable && target.targetId !== undefined && (
          <button
            type="button"
            className="text-ink-2 hover:text-ink-1 ml-auto inline-flex items-center gap-0.5"
            onClick={() => host.openTable?.(target.targetId!)}
          >
            {t("relation.openTable", { table: tableTitle })}
            <ArrowUpRight className="size-3" />
          </button>
        )}
      </div>
    </div>
  );
};
