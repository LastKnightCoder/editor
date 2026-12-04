import React, { useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import { Check, ChevronDown } from "lucide-react";
import { Button, DatePicker, DateRangePicker, Menu, Popover, cn } from "@tau/ui";
import type PluginManager from "../../../PluginManager";
import type { CellValue, ColumnDef, SelectOption } from "../../../types";
import {
  editableColumnsOf,
  supportsMultiValueBatchMode,
  type BatchEditAction,
} from "../../../core/batchEdit";
import {
  inputToPercent,
  numberAffixes,
  parseNumber,
  type NumberFormatConfig,
} from "../../../plugins/NumberPlugin/utils/numberUtils";
import type { DatePluginConfig, DateValue } from "../../../plugins/DatePlugin";
import type { ProgressValue } from "../../../plugins/ProgressPlugin/types";
import Star from "../../../plugins/StarPlugin/Star";
import { RelationPicker } from "../../../plugins/RelationPlugin/RelationPicker";
import SelectList from "./SelectList";
import ColumnIcon from "../../../ColumnIcon";
import { useDatabaseI18n } from "../../../i18n";

export interface BatchEditPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: HTMLElement | null;
  placement?: "top" | "top-start" | "top-end" | "bottom-start" | "right-start";
  columns: ColumnDef[];
  pluginManager: PluginManager;
  theme: "light" | "dark";
  /** 固定某一列（单列多格快捷改值入口）；缺省时顶部展示列选择下拉 */
  fixedColumn?: ColumnDef | null;
  targetCount: number;
  targetKind: "rows" | "cells";
  onApply: (column: ColumnDef, action: BatchEditAction) => void;
}

type MultiMode = "replace" | "append" | "remove";

const defaultValueForColumn = (column: ColumnDef, plugins: PluginManager): CellValue => {
  const custom = plugins.getPlugin(column.type)?.batchEdit;
  if (custom) return custom.defaultValue();
  switch (column.type) {
    case "checkbox":
      return true;
    case "star":
      return plugins.transformBeforeSave(column.type, 3, column.config);
    case "multiSelect":
    case "relation":
      return [];
    case "progress":
      return { current: 0, target: 100 };
    case "date":
      return { start: null, end: null };
    default:
      return "";
  }
};

const optionsOf = (column: ColumnDef): SelectOption[] => {
  const opts = (column.config as { options?: SelectOption[] } | undefined)?.options;
  return Array.isArray(opts) ? opts : [];
};

const BatchEditPopover: React.FC<BatchEditPopoverProps> = ({
  open,
  onOpenChange,
  anchor,
  placement = "top",
  columns,
  pluginManager,
  theme,
  fixedColumn,
  targetCount,
  targetKind,
  onApply,
}) => {
  const { t } = useDatabaseI18n();
  const editableColumns = useMemo(
    () => editableColumnsOf(columns, pluginManager),
    [columns, pluginManager]
  );

  const [selectedColumnId, setSelectedColumnId] = useState<string>(
    () => fixedColumn?.id ?? editableColumns[0]?.id ?? ""
  );
  const activeColumn = useMemo(() => {
    if (fixedColumn) return fixedColumn;
    return editableColumns.find(col => col.id === selectedColumnId) ?? editableColumns[0] ?? null;
  }, [fixedColumn, editableColumns, selectedColumnId]);

  const draftSession = useRef({ column: activeColumn, open, targetKind });
  if (
    draftSession.current.column !== activeColumn ||
    draftSession.current.open !== open ||
    draftSession.current.targetKind !== targetKind
  )
    draftSession.current = { column: activeColumn, open, targetKind };
  const editorSession = draftSession.current;

  const [clearMode, setClearMode] = useState(false);
  const [multiMode, setMultiMode] = useState<MultiMode>("replace");
  const [draft, setDraft] = useState<CellValue>(() =>
    activeColumn ? defaultValueForColumn(activeColumn, pluginManager) : ""
  );
  const [numberText, setNumberText] = useState("");
  const [progressCurrent, setProgressCurrent] = useState("0");
  const [progressTarget, setProgressTarget] = useState("100");

  useEffect(() => {
    if (!open) return;
    if (fixedColumn) setSelectedColumnId(fixedColumn.id);
    else if (!editableColumns.some(c => c.id === selectedColumnId)) {
      setSelectedColumnId(editableColumns[0]?.id ?? "");
    }
  }, [open, fixedColumn, editableColumns, selectedColumnId]);

  useEffect(() => {
    if (!open || !activeColumn) return;
    setClearMode(false);
    setMultiMode(supportsMultiValueBatchMode(activeColumn, pluginManager) ? "append" : "replace");
    setDraft(defaultValueForColumn(activeColumn, pluginManager));
    setNumberText("");
    setProgressCurrent("0");
    setProgressTarget("100");
  }, [open, activeColumn, targetKind, pluginManager]);

  if (!open) return null;

  const isMultiValue = activeColumn
    ? supportsMultiValueBatchMode(activeColumn, pluginManager)
    : false;

  const canSubmit = (() => {
    if (!activeColumn || targetCount <= 0) return false;
    if (clearMode) return true;
    const custom = pluginManager.getPlugin(activeColumn.type)?.batchEdit;
    if (custom?.canSubmit) return custom.canSubmit(draft);
    switch (activeColumn.type) {
      case "select":
        return typeof draft === "string" && draft.length > 0;
      case "multiSelect":
      case "relation":
        return Array.isArray(draft) && draft.length > 0;
      case "number":
        return parseNumber(numberText) !== null;
      case "date": {
        const val = draft as DateValue | null;
        return Boolean(val?.start !== null && val?.start !== undefined);
      }
      case "progress": {
        const target = Number(progressTarget);
        const current = Number(progressCurrent);
        return (
          progressCurrent.trim() !== "" &&
          progressTarget.trim() !== "" &&
          Number.isFinite(current) &&
          current >= 0 &&
          Number.isFinite(target) &&
          target > 0
        );
      }
      default:
        return true;
    }
  })();

  const handleSubmit = () => {
    if (!activeColumn || !canSubmit) return;
    if (clearMode) {
      onApply(activeColumn, { kind: "clear" });
      onOpenChange(false);
      return;
    }

    if (isMultiValue && (multiMode === "append" || multiMode === "remove")) {
      const custom = pluginManager.getPlugin(activeColumn.type)?.batchEdit;
      if (custom?.merge) {
        onApply(activeColumn, { kind: multiMode, ids: [], value: draft });
        onOpenChange(false);
        return;
      }
      const ids = Array.isArray(draft)
        ? draft.filter((item): item is string => typeof item === "string")
        : [];
      onApply(activeColumn, { kind: multiMode, ids });
      onOpenChange(false);
      return;
    }

    let nextValue: CellValue = draft;
    if (activeColumn.type === "number") {
      const parsed = parseNumber(numberText);
      const cfg = (activeColumn.config ?? {}) as NumberFormatConfig;
      nextValue = parsed !== null && cfg.format === "percent" ? inputToPercent(parsed) : parsed;
    } else if (activeColumn.type === "progress") {
      nextValue = {
        current: Number(progressCurrent),
        target: Number(progressTarget),
      } satisfies ProgressValue;
    }

    onApply(activeColumn, { kind: "set", value: nextValue });
    onOpenChange(false);
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Enter" && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      if (canSubmit) handleSubmit();
    }
  };

  const renderValueEditor = (column: ColumnDef) => {
    const customBatch = pluginManager.getPlugin(column.type)?.batchEdit;
    if (customBatch) {
      const CustomEditor = customBatch.Editor;
      return (
        <div className="ring-line-1 bg-surface overflow-hidden rounded-[9px] ring-1 ring-inset">
          <CustomEditor
            key={column.id}
            column={column}
            value={draft}
            onChange={next => {
              if (draftSession.current === editorSession) setDraft(next);
            }}
            onEscape={() => {
              onOpenChange(false);
              anchor?.focus({ preventScroll: true });
            }}
          />
        </div>
      );
    }
    switch (column.type) {
      case "select": {
        const opts = optionsOf(column);
        if (!opts.length) {
          return (
            <div className="text-ink-3 text-tau-meta py-2">{t("batch.editPopover.noOptions")}</div>
          );
        }
        return (
          <div className="ring-line-1 bg-surface flex max-h-[200px] flex-col gap-0.5 overflow-y-auto rounded-[9px] p-1 ring-1 ring-inset">
            {opts.map(option => {
              const selected = draft === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setDraft(option.id)}
                  className={cn(
                    "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left transition-colors",
                    selected ? "bg-accent-soft" : "hover:bg-hover"
                  )}
                >
                  <SelectList options={[option]} />
                  {selected && <Check className="text-accent-text ml-auto size-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        );
      }

      case "multiSelect": {
        const opts = optionsOf(column);
        const picked = new Set(
          Array.isArray(draft) ? draft.filter((id): id is string => typeof id === "string") : []
        );
        if (!opts.length) {
          return (
            <div className="text-ink-3 text-tau-meta py-2">{t("batch.editPopover.noOptions")}</div>
          );
        }
        return (
          <div className="ring-line-1 bg-surface flex max-h-[200px] flex-col gap-0.5 overflow-y-auto rounded-[9px] p-1 ring-1 ring-inset">
            {opts.map(option => {
              const selected = picked.has(option.id);
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => {
                    const next = selected
                      ? [...picked].filter(id => id !== option.id)
                      : [...picked, option.id];
                    setDraft(next);
                  }}
                  className={cn(
                    "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left transition-colors",
                    selected ? "bg-accent-soft" : "hover:bg-hover"
                  )}
                >
                  <SelectList options={[option]} />
                  {selected && <Check className="text-accent-text ml-auto size-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        );
      }

      case "relation": {
        const picked = Array.isArray(draft)
          ? draft.filter((id): id is string => typeof id === "string")
          : [];
        return (
          <div className="ring-line-1 bg-surface overflow-hidden rounded-[9px] ring-1 ring-inset">
            <RelationPicker
              key={column.id}
              column={column}
              value={picked}
              onChange={ids => {
                if (draftSession.current === editorSession) setDraft(ids);
              }}
              onClose={() => undefined}
              onEscape={() => {
                onOpenChange(false);
                anchor?.focus({ preventScroll: true });
              }}
            />
          </div>
        );
      }

      case "number": {
        const cfg = (column.config ?? {}) as NumberFormatConfig;
        const { prefix, suffix } = numberAffixes(cfg);
        return (
          <div className="bg-surface ring-line-1 focus-within:ring-accent flex h-9 items-center gap-1.5 rounded-lg px-2.5 ring-1 ring-inset focus-within:ring-[1.5px]">
            {prefix && <span className="text-ink-3 text-tau-sm shrink-0">{prefix}</span>}
            <input
              type="text"
              autoFocus
              value={numberText}
              onChange={event => setNumberText(event.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder={t("batch.editPopover.numberPlaceholder")}
              className="text-ink-1 placeholder:text-ink-3 h-full min-w-0 flex-1 bg-transparent font-mono text-[13px] outline-none"
            />
            {suffix && <span className="text-ink-3 text-tau-sm shrink-0">{suffix}</span>}
          </div>
        );
      }

      case "checkbox": {
        const checked = Boolean(draft);
        return (
          <div className="bg-hover grid grid-cols-2 gap-1 rounded-lg p-1">
            {[
              { value: true, label: t("batch.editPopover.checkboxTrue") },
              { value: false, label: t("batch.editPopover.checkboxFalse") },
            ].map(item => (
              <button
                key={String(item.value)}
                type="button"
                onClick={() => setDraft(item.value)}
                className={cn(
                  "h-7 cursor-pointer rounded-md text-[12.5px] transition-colors",
                  checked === item.value
                    ? "bg-surface text-ink-1 font-medium shadow-xs"
                    : "text-ink-2 hover:text-ink-1"
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        );
      }

      case "star": {
        const cfg = (column.config ?? {}) as { max?: number; step?: 0.5 | 1 };
        return (
          <div className="bg-surface ring-line-1 flex h-9 items-center rounded-lg px-2.5 ring-1 ring-inset">
            <Star
              value={typeof draft === "number" ? draft : 0}
              onChange={val => setDraft(val)}
              max={cfg.max ?? 5}
              step={cfg.step ?? 0.5}
              theme={theme}
              size={20}
            />
          </div>
        );
      }

      case "date": {
        const cfg = (column.config ?? {}) as DatePluginConfig;
        const showTime = Boolean(cfg.showTime);
        const isRange = Boolean(cfg.isRange);
        const fmt = showTime ? "YYYY-MM-DD HH:mm" : "YYYY-MM-DD";
        const val = (draft ?? { start: null, end: null }) as DateValue;
        const toMs = (str: string | null | undefined) => (str ? dayjs(str).valueOf() : null);

        if (isRange) {
          const rangeVal: [string, string] | null =
            val.start || val.end
              ? [
                  val.start ? dayjs(new Date(val.start)).format(fmt) : "",
                  val.end ? dayjs(new Date(val.end)).format(fmt) : "",
                ]
              : null;
          return (
            <DateRangePicker
              value={rangeVal}
              onValueChange={next => {
                if (!next) setDraft({ start: null, end: null });
                else setDraft({ start: toMs(next[0]), end: toMs(next[1]) });
              }}
              precision={showTime ? "minute" : "day"}
              clearable
              size="sm"
              className="w-full"
            />
          );
        }

        const singleVal = val.start ? dayjs(new Date(val.start)).format(fmt) : null;
        return (
          <DatePicker
            value={singleVal}
            onValueChange={next => {
              const ts = toMs(next);
              setDraft({ start: ts, end: ts });
            }}
            precision={showTime ? "minute" : "day"}
            clearable
            size="sm"
            placeholder={t("plugin.date.selectDate")}
            className="w-full"
          />
        );
      }

      case "progress":
        return (
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-ink-3 text-tau-meta">
                {t("batch.editPopover.progressCurrent")}
              </span>
              <input
                type="number"
                min={0}
                value={progressCurrent}
                onChange={e => setProgressCurrent(e.target.value)}
                className="bg-surface ring-line-1 focus:ring-accent text-ink-1 h-8 rounded-lg px-2.5 font-mono text-[12.5px] ring-1 outline-none ring-inset focus:ring-[1.5px]"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-ink-3 text-tau-meta">
                {t("batch.editPopover.progressTarget")}
              </span>
              <input
                type="number"
                min={0}
                step="any"
                value={progressTarget}
                onChange={e => setProgressTarget(e.target.value)}
                className="bg-surface ring-line-1 focus:ring-accent text-ink-1 h-8 rounded-lg px-2.5 font-mono text-[12.5px] ring-1 outline-none ring-inset focus:ring-[1.5px]"
              />
            </label>
          </div>
        );

      default:
        return (
          <input
            type="text"
            autoFocus
            value={typeof draft === "string" ? draft : ""}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={t("batch.editPopover.textPlaceholder")}
            className="bg-surface ring-line-1 focus:ring-accent text-ink-1 placeholder:text-ink-3 h-9 w-full rounded-lg px-2.5 text-[13px] ring-1 outline-none ring-inset focus:ring-[1.5px]"
          />
        );
    }
  };

  const confirmText = clearMode
    ? t("batch.editPopover.clearConfirm", { count: targetCount })
    : targetKind === "rows"
      ? t("batch.editPopover.applyRows", { count: targetCount })
      : t("batch.editPopover.applyCells", { count: targetCount });

  return (
    <Popover
      anchor={anchor}
      open={open}
      onOpenChange={onOpenChange}
      placement={placement}
      arrow={false}
      className="w-[336px] p-3.5"
    >
      <div
        onMouseDown={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
        }}
      >
        <div className="mb-3 flex items-center justify-between">
          <h4 className="text-ink-1 text-[13.5px] font-semibold">
            {fixedColumn
              ? t("batch.editPopover.titleSingleCol", { column: fixedColumn.title })
              : t("batch.editPopover.title")}
          </h4>
          <span className="text-ink-3 text-tau-meta">
            {targetKind === "rows"
              ? t("batch.editPopover.rowMeta", { count: targetCount })
              : t("batch.editPopover.cellMeta", { count: targetCount })}
          </span>
        </div>

        {!activeColumn ? (
          <div className="text-ink-3 text-tau-sm py-3">
            {t("batch.editPopover.noEditableColumns")}
          </div>
        ) : (
          <>
            {!fixedColumn && (
              <div className="mb-3">
                <div className="text-ink-2 text-tau-meta mb-1.5 font-medium">
                  {t("batch.editPopover.columnLabel")}
                </div>
                <Menu
                  align="start"
                  trigger={
                    <button
                      type="button"
                      className="bg-surface ring-line-1 hover:ring-ink-3 flex h-9 w-full cursor-pointer items-center rounded-lg px-2.5 text-left text-[13px] ring-1 transition-colors ring-inset"
                    >
                      <ColumnIcon type={activeColumn.type} pluginManager={pluginManager} />
                      <span className="text-ink-1 truncate">{activeColumn.title}</span>
                      <ChevronDown className="text-ink-3 ml-auto size-3.5 shrink-0" />
                    </button>
                  }
                >
                  {editableColumns.map(column => (
                    <Menu.Item key={column.id} onSelect={() => setSelectedColumnId(column.id)}>
                      <span className="flex w-full items-center">
                        <ColumnIcon type={column.type} pluginManager={pluginManager} />
                        <span className="truncate">{column.title}</span>
                        {column.id === activeColumn.id && (
                          <Check className="text-accent-text ml-auto size-3.5 shrink-0" />
                        )}
                      </span>
                    </Menu.Item>
                  ))}
                </Menu>
              </div>
            )}

            {clearMode ? (
              <div className="bg-warn-soft text-warn rounded-lg px-2.5 py-2 text-[12px]">
                {t("batch.editPopover.clearNotice", { count: targetCount })}
              </div>
            ) : (
              <div>
                {isMultiValue && (
                  <div className="mb-2">
                    <div className="text-ink-2 text-tau-meta mb-1.5 font-medium">
                      {t("batch.editPopover.modeLabel")}
                    </div>
                    <div className="bg-hover grid grid-cols-3 gap-1 rounded-lg p-0.5">
                      {(
                        [
                          ["replace", t("batch.editPopover.modeReplace")],
                          ["append", t("batch.editPopover.modeAppend")],
                          ["remove", t("batch.editPopover.modeRemove")],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setMultiMode(id)}
                          className={cn(
                            "h-6.5 cursor-pointer rounded-md text-[12px] transition-colors",
                            multiMode === id
                              ? "bg-surface text-ink-1 font-medium shadow-xs"
                              : "text-ink-2 hover:text-ink-1"
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!isMultiValue && (
                  <div className="text-ink-2 text-tau-meta mb-1.5 font-medium">
                    {t("batch.editPopover.valueLabel")}
                  </div>
                )}
                {renderValueEditor(activeColumn)}
              </div>
            )}

            <div className="border-line-2 mt-3 border-t pt-2.5">
              <button
                type="button"
                onClick={() => setClearMode(prev => !prev)}
                className="text-ink-2 hover:text-ink-1 flex cursor-pointer items-center gap-2 text-[12px]"
              >
                <span
                  className={cn(
                    "grid size-3.5 place-items-center rounded-[4px] transition-colors",
                    clearMode
                      ? "bg-accent text-ink-inverse"
                      : "bg-surface ring-line-1 ring-[1.5px] ring-inset"
                  )}
                >
                  {clearMode && <Check className="size-2.5" strokeWidth={2.8} />}
                </span>
                <span>{t("batch.editPopover.clearToggle")}</span>
              </button>
            </div>
          </>
        )}

        <div className="mt-3 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="sm" disabled={!canSubmit} onClick={handleSubmit}>
            {confirmText}
          </Button>
        </div>
      </div>
    </Popover>
  );
};

export default BatchEditPopover;
