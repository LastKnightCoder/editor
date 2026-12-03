import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { ChevronDown, ChevronLeft, ChevronRight, PanelLeft, Plus } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { Button, ConfirmDialog, cn } from "@tau/ui";
import { useDatabaseStore, useRowDetail } from "../../hooks";
import type {
  ColumnCellValue,
  ColumnDef,
  RowData,
  SelectOption,
  TimelineViewConfig,
  TimelineZoom,
} from "../../types";
import { getViewOptions } from "../../core/viewOptions";
import type { DatePluginConfig } from "../../plugins/DatePlugin";
import RowDetailModal from "../../components/RowDetailModal";
import ColumnEditModal from "../TableView/components/ColumnEditModal";
import type { DatabaseViewComponentProps } from "../types";
import { useDatabaseI18n, type DatabaseMessageKey } from "../../i18n";
import {
  addLocalDays,
  buildMonthBands,
  canDragSpan,
  canWriteTimelineColumn,
  isTimelineDateColumn,
  buildTimelineDateUpdates,
  buildTimelineWindow,
  computeDraggedDays,
  diffLocalDays,
  formatMonthDay,
  resolveTimelineSpan,
  startOfLocalDay,
  TIMELINE_ZOOM_SPECS,
  type TimelineDragEdge,
  type TimelineSpan,
} from "./model";

type TimelineViewProps = DatabaseViewComponentProps;

/** 把单选选项颜色映射到暖纸主题语义色 */
function barColorClass(optionColor: string | undefined): {
  bar: string;
  prog: string;
  dot: string;
} {
  switch (optionColor) {
    case "green":
      return { bar: "bg-ok-soft text-ok border-ok/25", prog: "bg-ok", dot: "bg-ok" };
    case "blue":
      return { bar: "bg-info-soft text-info border-info/25", prog: "bg-info", dot: "bg-info" };
    case "purple":
      return { bar: "bg-tag-3-soft text-tag-3 border-tag-3/25", prog: "bg-tag-3", dot: "bg-tag-3" };
    case "yellow":
      return { bar: "bg-warn-soft text-warn border-warn/25", prog: "bg-warn", dot: "bg-warn" };
    case "red":
      return {
        bar: "bg-danger-soft text-danger border-danger/25",
        prog: "bg-danger",
        dot: "bg-danger",
      };
    case "gray":
      return { bar: "bg-surface text-ink-2 border-line-1", prog: "bg-ink-3", dot: "bg-ink-3" };
    default:
      return {
        bar: "bg-accent-soft text-accent-text border-accent/25",
        prog: "bg-accent",
        dot: "bg-accent",
      };
  }
}

interface ActiveDragState {
  rowId: string;
  edge: TimelineDragEdge;
  origSpan: TimelineSpan;
  startDayMs: number;
  endDayMs: number;
  durationDays: number;
  clientX: number;
  clientY: number;
}

const TimelineView: React.FC<TimelineViewProps> = memo(
  ({
    pluginManager,
    theme,
    readonly,
    onRowDetailOpen,
    onRowAdd,
    onRowDelete,
    config,
    bare = false,
  }) => {
    const { t } = useDatabaseI18n();
    const {
      columns,
      viewConfig,
      projection,
      addRow,
      updateCells,
      addColumn,
      editColumn,
      columnWidths,
      deleteRow,
      setViewOptions,
    } = useDatabaseStore(state => ({
      columns: state.columns,
      viewConfig: state.viewConfig,
      projection: state.projection,
      addRow: state.addRow,
      updateCells: state.updateCells,
      addColumn: state.addColumn,
      editColumn: state.editColumn,
      columnWidths: state.columnWidths,
      deleteRow: state.deleteRow,
      setViewOptions: state.setViewOptions,
    }));

    const timeline = getViewOptions<TimelineViewConfig>(viewConfig, "timeline");
    const [localOptions, setLocalOptions] = useState<Partial<TimelineViewConfig>>({});
    const canEditView = !readonly || config?.allowViewEditing;
    const zoom: TimelineZoom = (!canEditView && localOptions.zoom) || timeline?.zoom || "day";
    const showSidebar =
      (!canEditView ? localOptions.showSidebar : undefined) ?? timeline?.showSidebar ?? true;

    const [anchorMs, setAnchorMs] = useState<number | null>(null);
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
    const [unschedOpen, setUnschedOpen] = useState(false);
    const [dragState, setDragState] = useState<ActiveDragState | null>(null);
    const [confirmDeleteRowId, setConfirmDeleteRowId] = useState<string | null>(null);
    const [columnEditOpen, setColumnEditOpen] = useState(false);
    const [editingColumnId, setEditingColumnId] = useState<string | null>(null);
    const canvasWrapRef = useRef<HTMLDivElement>(null);

    const cancelDragRef = useRef<(() => void) | null>(null);
    useLayoutEffect(
      () => () => cancelDragRef.current?.(),
      [readonly, columns, viewConfig, projection]
    );

    const { detailRowId, openRowDetail, showRowDetail, closeRowDetail } =
      useRowDetail(onRowDetailOpen);

    const dateColumns = useMemo(
      () => columns.filter(col => isTimelineDateColumn(col, pluginManager)),
      [columns, pluginManager]
    );
    const startColumn =
      dateColumns.find(col => col.id === timeline?.startDateColumnId) ?? dateColumns[0];
    const endColumn = dateColumns.find(
      col => col.id === timeline?.endDateColumnId && col.id !== startColumn?.id
    );

    const colorColumn = useMemo(() => {
      if (!timeline?.colorColumnId) return undefined;
      return columns.find(
        col =>
          col.id === timeline.colorColumnId && pluginManager.hasCapability(col.type, "singleOption")
      );
    }, [columns, timeline?.colorColumnId, pluginManager]);

    const progressColumn = useMemo(
      () => columns.find(col => col.type === "progress" && !col.hidden),
      [columns]
    );

    const primaryColumn = useMemo(() => columns.find(col => col.isPrimary), [columns]);

    const optionColorMap = useMemo(() => {
      const map = new Map<string, string>();
      if (!colorColumn) return map;
      const options =
        (colorColumn.config as { options?: SelectOption[] } | undefined)?.options ?? [];
      for (const opt of options) {
        map.set(opt.id, opt.color);
      }
      return map;
    }, [colorColumn]);

    const canSchedule =
      !readonly &&
      startColumn &&
      canWriteTimelineColumn(startColumn) &&
      (!endColumn || canWriteTimelineColumn(endColumn));

    // 将分组行拆成：已排期分组 + 底部未排期列表
    const { scheduledGroups, unscheduledRows, spanByRowId } = useMemo(() => {
      const spans = new Map<string, TimelineSpan>();
      const unsched: RowData[] = [];
      if (!startColumn) {
        return { scheduledGroups: [], unscheduledRows: [], spanByRowId: spans };
      }

      const groups = projection.groups.map(group => {
        const scheduled: RowData[] = [];
        for (const row of group.rows) {
          const span = resolveTimelineSpan(row, startColumn, endColumn, pluginManager);
          if (span) {
            spans.set(row.id, span);
            scheduled.push(row);
          } else {
            unsched.push(row);
          }
        }
        return { ...group, rows: scheduled };
      });
      return { scheduledGroups: groups, unscheduledRows: unsched, spanByRowId: spans };
    }, [projection.groups, startColumn, endColumn, pluginManager]);

    const initialAnchor = useMemo(() => {
      if (anchorMs !== null) return anchorMs;
      const today = startOfLocalDay(Date.now());
      const window = buildTimelineWindow(today, zoom);
      let nearest = today;
      let distance = Infinity;
      for (const span of spanByRowId.values()) {
        if (span.startDayMs <= window.windowEndMs && span.endDayMs >= window.windowStartMs)
          return today;
        const day = span.endDayMs < today ? span.endDayMs : span.startDayMs;
        if (Math.abs(day - today) < distance) {
          nearest = day;
          distance = Math.abs(day - today);
        }
      }
      return nearest;
    }, [anchorMs, spanByRowId, zoom]);
    useEffect(() => {
      if (anchorMs === null && spanByRowId.size) setAnchorMs(initialAnchor);
    }, [anchorMs, initialAnchor, spanByRowId]);
    const { windowStartMs, windowEndMs, totalDays, dayWidth } = useMemo(
      () => buildTimelineWindow(initialAnchor, zoom),
      [initialAnchor, zoom]
    );
    const monthBands = useMemo(
      () => buildMonthBands(windowStartMs, totalDays),
      [windowStartMs, totalDays]
    );
    const totalWidth = totalDays * dayWidth;
    const todayDayMs = startOfLocalDay(Date.now());
    const todayOffset = diffLocalDays(windowStartMs, todayDayMs);

    const rangeLabel = useMemo(() => {
      const a = new Date(windowStartMs);
      const b = new Date(windowEndMs);
      const aLabel = t("calendar.title", {
        year: a.getFullYear(),
        monthName: t(`calendar.monthName.${a.getMonth() + 1}` as DatabaseMessageKey, {
          month: a.getMonth() + 1,
        }),
      });
      if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) return aLabel;
      const bLabel = t("calendar.title", {
        year: b.getFullYear(),
        monthName: t(`calendar.monthName.${b.getMonth() + 1}` as DatabaseMessageKey, {
          month: b.getMonth() + 1,
        }),
      });
      return `${aLabel} – ${bLabel}`;
    }, [windowStartMs, windowEndMs, t]);

    const patchTimelineOptions = useMemoizedFn((patch: Partial<TimelineViewConfig>) => {
      if (!canEditView) {
        setLocalOptions(prev => ({ ...prev, ...patch }));
        return;
      }
      setViewOptions("timeline", {
        ...timeline,
        startDateColumnId: startColumn?.id,
        ...patch,
      });
    });

    const handleStep = useMemoizedFn((dir: -1 | 1) => {
      const step = TIMELINE_ZOOM_SPECS[zoom].stepDays;
      setAnchorMs(prev => addLocalDays(prev ?? initialAnchor, dir * step));
    });

    const handleToday = useMemoizedFn(() => {
      setAnchorMs(startOfLocalDay(Date.now()));
      canvasWrapRef.current?.scrollTo({ left: 0, behavior: "smooth" });
    });

    const handleScheduleRow = useMemoizedFn((row: RowData) => {
      if (!startColumn || !canSchedule) return;
      const startDay = startOfLocalDay(Date.now());
      const dateConfig = startColumn.config as DatePluginConfig | undefined;
      const endDay =
        dateConfig?.isRange || (endColumn && endColumn.id !== startColumn.id)
          ? addLocalDays(startDay, 2)
          : startDay;
      const updates = buildTimelineDateUpdates(null, startDay, endDay, startColumn, endColumn);
      updateCells(updates.map(item => ({ rowId: row.id, ...item })));
    });

    const handleAddRow = useMemoizedFn(() => {
      if (readonly || config?.allowAddRow === false || !startColumn) return;
      const startDay = startOfLocalDay(Date.now());
      const dateConfig = startColumn.config as DatePluginConfig | undefined;
      const endDay =
        dateConfig?.isRange || (endColumn && endColumn.id !== startColumn.id)
          ? addLocalDays(startDay, 2)
          : startDay;
      const updates = buildTimelineDateUpdates(null, startDay, endDay, startColumn, endColumn);
      const newRowData: Partial<RowData> = {};
      for (const item of updates) {
        newRowData[item.columnId] = item.value;
      }
      if (onRowAdd) {
        onRowAdd(newRowData);
      } else {
        const newId = uuidv4();
        newRowData.id = newId;
        addRow(newRowData);
        showRowDetail(newId);
      }
    });

    const startDrag = useMemoizedFn(
      (event: React.MouseEvent, row: RowData, origSpan: TimelineSpan, edge: TimelineDragEdge) => {
        if (event.button !== 0 || readonly || !startColumn || !canDragSpan(origSpan, edge)) return;
        cancelDragRef.current?.();
        event.preventDefault();
        event.stopPropagation();

        const startX = event.clientX;
        let moved = false;
        let latest = {
          startDayMs: origSpan.startDayMs,
          endDayMs: origSpan.endDayMs,
          durationDays: origSpan.durationDays,
        };

        const onMove = (ev: MouseEvent) => {
          const dx = ev.clientX - startX;
          if (!moved && Math.abs(dx) < 4) return;
          moved = true;
          const deltaDays = Math.round(dx / dayWidth);
          latest = computeDraggedDays(origSpan, edge, deltaDays);
          setDragState({
            rowId: row.id,
            edge,
            origSpan,
            startDayMs: latest.startDayMs,
            endDayMs: latest.endDayMs,
            durationDays: latest.durationDays,
            clientX: ev.clientX,
            clientY: ev.clientY,
          });
        };

        const cancel = () => {
          cancelDragRef.current = null;
          window.removeEventListener("blur", cancel);
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          setDragState(null);
        };
        const onUp = () => {
          cancel();
          if (!moved) {
            openRowDetail(row);
            return;
          }
          if (latest.startDayMs === origSpan.startDayMs && latest.endDayMs === origSpan.endDayMs) {
            return;
          }
          const updates = buildTimelineDateUpdates(
            origSpan,
            latest.startDayMs,
            latest.endDayMs,
            startColumn,
            endColumn,
            edge
          );
          updateCells(updates.map(item => ({ rowId: row.id, ...item })));
        };

        cancelDragRef.current = cancel;
        window.addEventListener("blur", cancel);
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      }
    );

    const handleDeleteRow = useMemoizedFn((rowId: string) => {
      if (onRowDelete) onRowDelete(rowId);
      else setConfirmDeleteRowId(rowId);
    });

    const allowAddColumn = config?.allowAddColumn ?? true;
    const allowDeleteColumn = config?.allowDeleteColumn ?? true;

    const handleAddColumn = useMemoizedFn(() => {
      if (!allowAddColumn) return;
      setEditingColumnId(null);
      setColumnEditOpen(true);
    });

    const handleSaveColumn = useMemoizedFn(
      (columnData: Partial<ColumnDef>, cellValues?: ColumnCellValue[]) => {
        if (editingColumnId) {
          editColumn(editingColumnId, columnData, cellValues);
        } else {
          if (!allowAddColumn) return;
          addColumn({
            title: columnData.title || `列 ${columns.length + 1}`,
            type: columnData.type || "text",
            ...columnData,
          });
        }
        setColumnEditOpen(false);
        setEditingColumnId(null);
      }
    );

    const toggleGroup = useMemoizedFn((key: string) => {
      setCollapsedGroups(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    });

    const rowTitle = (row: RowData) =>
      primaryColumn
        ? pluginManager.getCellText(row[primaryColumn.id], primaryColumn) || t("common.unnamed")
        : t("common.unnamed");

    const rowProgressPct = (row: RowData): number => {
      if (!progressColumn) return 0;
      const val = row[progressColumn.id];
      if (typeof val === "number" && Number.isFinite(val)) {
        return Math.max(0, Math.min(100, val <= 1 ? Math.round(val * 100) : Math.round(val)));
      }
      if (val && typeof val === "object" && "current" in val && "target" in val) {
        const { current, target } = val as { current?: number; target?: number };
        if (typeof current === "number" && typeof target === "number" && target > 0) {
          return Math.max(0, Math.min(100, Math.round((current / target) * 100)));
        }
      }
      return 0;
    };

    if (!startColumn) {
      return (
        <div className="flex h-full items-center justify-center">
          <div className="text-center">
            <p className="text-ink-2 mb-4">{t("timeline.needDateColumn")}</p>
            {!readonly && allowAddColumn && (
              <Button variant="primary" size="sm" onClick={handleAddColumn}>
                {t("timeline.addDateColumn")}
              </Button>
            )}
          </div>
          {columnEditOpen && (
            <ColumnEditModal
              open={columnEditOpen}
              initialType="date"
              column={null}
              onCancel={() => setColumnEditOpen(false)}
              onSave={handleSaveColumn}
              theme={theme}
              pluginManager={pluginManager}
            />
          )}
        </div>
      );
    }

    const showGroupHeaders = projection.grouped && scheduledGroups.length > 0;

    return (
      <div className="bg-surface flex h-full w-full flex-col">
        {/* 顶栏：与日历视图保持统一轻盈密度 */}
        <div
          className={cn(
            "border-line-2 flex items-center gap-2 border-b py-2",
            bare ? "pr-7 pl-8" : "px-4"
          )}
        >
          <button
            type="button"
            onClick={() => patchTimelineOptions({ showSidebar: !showSidebar })}
            title={t("timeline.toggleSidebar")}
            aria-pressed={showSidebar}
            className={cn(
              "grid size-7 cursor-pointer place-items-center rounded-[7px] transition-colors",
              showSidebar
                ? "bg-accent-soft text-accent-text"
                : "text-ink-2 hover:bg-hover hover:text-ink-1"
            )}
          >
            <PanelLeft className="size-4" strokeWidth={1.75} />
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => handleStep(-1)}
              className="text-ink-2 hover:bg-hover hover:text-ink-1 grid size-7 cursor-pointer place-items-center rounded-full transition-colors"
            >
              <ChevronLeft className="size-4" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={() => handleStep(1)}
              className="text-ink-2 hover:bg-hover hover:text-ink-1 grid size-7 cursor-pointer place-items-center rounded-full transition-colors"
            >
              <ChevronRight className="size-4" strokeWidth={1.75} />
            </button>
            <Button variant="secondary" size="sm" onClick={handleToday} className="ml-0.5">
              {t("timeline.today")}
            </Button>
          </div>

          <h2 className="text-ink-1 ml-1 text-[14px] font-semibold">{rangeLabel}</h2>

          <div className="ml-auto flex items-center gap-2">
            <div
              role="tablist"
              aria-label={t("timeline.zoom.label")}
              className="bg-hover inline-flex items-center gap-0.5 rounded-[9px] p-0.5"
            >
              {(["day", "week", "month", "quarter"] as const).map(item => (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={zoom === item}
                  onClick={() => patchTimelineOptions({ zoom: item })}
                  className={cn(
                    "h-6 cursor-pointer rounded-[7px] px-2.5 text-[12px] transition-colors",
                    zoom === item
                      ? "bg-surface text-ink-1 font-medium shadow-xs"
                      : "text-ink-2 hover:text-ink-1"
                  )}
                >
                  {t(`timeline.zoom.${item}` as DatabaseMessageKey)}
                </button>
              ))}
            </div>

            {!readonly && config?.allowAddRow !== false && (
              <Button variant="primary" size="sm" onClick={handleAddRow}>
                <Plus className="mr-1 size-3.5" strokeWidth={2} />
                {t("timeline.addRow")}
              </Button>
            )}
          </div>
        </div>

        {/* 主体：左任务表（可折叠）+ 右时间轴画布 */}
        <div ref={canvasWrapRef} className="min-h-0 flex-1 overflow-auto">
          <div
            className="flex min-h-full min-w-full"
            style={{ width: totalWidth + (showSidebar ? 248 : 0) }}
          >
            {showSidebar && (
              <div className="border-line-1 bg-surface sticky left-0 z-30 flex w-[248px] shrink-0 flex-col border-r">
                <div className="border-line-1 text-ink-3 bg-surface sticky top-0 z-10 flex h-[52px] shrink-0 items-end justify-between border-b px-3.5 pb-2 text-[11.5px]">
                  <span>{t("timeline.columnTask")}</span>
                  <span>{t("timeline.columnDuration")}</span>
                </div>
                <div>
                  {scheduledGroups.map(group => {
                    const collapsed = collapsedGroups.has(group.key);
                    return (
                      <React.Fragment key={group.key}>
                        {showGroupHeaders && (
                          <button
                            type="button"
                            onClick={() => toggleGroup(group.key)}
                            className="border-line-2 hover:bg-hover text-ink-2 flex h-8 w-full cursor-pointer items-center gap-1.5 border-b px-3 text-left text-[12px] font-medium"
                          >
                            {collapsed ? (
                              <ChevronRight className="text-ink-3 size-3.5" strokeWidth={1.75} />
                            ) : (
                              <ChevronDown className="text-ink-3 size-3.5" strokeWidth={1.75} />
                            )}
                            <span className="truncate">
                              {group.label || t("kanban.uncategorized")}
                            </span>
                            <span className="text-ink-3 font-mono text-[11px]">
                              {group.rows.length}
                            </span>
                          </button>
                        )}
                        {!collapsed &&
                          group.rows.map(row => {
                            const span = spanByRowId.get(row.id);
                            const colorOpt = colorColumn
                              ? optionColorMap.get(String(row[colorColumn.id] ?? ""))
                              : undefined;
                            const palette = barColorClass(colorOpt);
                            return (
                              <button
                                key={row.id}
                                type="button"
                                onClick={() => openRowDetail(row)}
                                className="border-line-2 hover:bg-hover flex h-10 w-full cursor-pointer items-center gap-2 border-b px-3.5 text-left transition-colors"
                              >
                                <span
                                  className={cn("size-1.5 shrink-0 rounded-full", palette.dot)}
                                />
                                <span className="text-ink-1 min-w-0 flex-1 truncate text-[12.5px]">
                                  {rowTitle(row)}
                                </span>
                                <span className="text-ink-3 shrink-0 font-mono text-[11px]">
                                  {span?.isMilestone
                                    ? t("timeline.milestone")
                                    : t("timeline.daysCount", { count: span?.durationDays ?? 1 })}
                                </span>
                              </button>
                            );
                          })}
                      </React.Fragment>
                    );
                  })}
                  {!readonly && config?.allowAddRow !== false && (
                    <button
                      type="button"
                      onClick={handleAddRow}
                      className="text-ink-3 hover:bg-hover hover:text-ink-1 flex h-9 w-full cursor-pointer items-center gap-1.5 px-3.5 text-[12px] transition-colors"
                    >
                      <Plus className="size-3.5" strokeWidth={1.75} />
                      <span>{t("timeline.addTask")}</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 右侧横向滚动时间网格 */}
            <div className="min-w-0 flex-1 select-none">
              <div style={{ width: totalWidth, minWidth: "100%" }} className="relative">
                {/* 双层吸顶时间标尺 */}
                <div className="border-line-1 bg-surface sticky top-0 z-20 h-[52px] border-b">
                  <div className="border-line-2 flex h-6 border-b">
                    {monthBands.map(band => (
                      <div
                        key={band.key}
                        style={{ width: band.dayCount * dayWidth }}
                        className="border-line-2 text-ink-2 flex shrink-0 items-center truncate border-r pl-2.5 text-[11.5px] font-medium"
                      >
                        {t("calendar.title", {
                          year: band.year,
                          monthName: t(`calendar.monthName.${band.month}` as DatabaseMessageKey, {
                            month: band.month,
                          }),
                        })}
                      </div>
                    ))}
                  </div>
                  <div className="flex h-7">
                    {zoom === "day"
                      ? Array.from({ length: totalDays }, (_, i) => {
                          const ms = addLocalDays(windowStartMs, i);
                          const d = new Date(ms);
                          const dow = d.getDay();
                          const wknd = dow === 0 || dow === 6;
                          const isToday = i === todayOffset;
                          return (
                            <div
                              key={i}
                              style={{ width: dayWidth }}
                              className={cn(
                                "border-line-2 relative flex shrink-0 items-center justify-center border-r font-mono text-[11px]",
                                wknd && "bg-hover/40",
                                isToday ? "text-accent-text font-semibold" : "text-ink-3"
                              )}
                            >
                              {d.getDate()}
                              {isToday && (
                                <span className="bg-accent absolute bottom-0 left-1/2 h-0.5 w-4 -translate-x-1/2 rounded-full" />
                              )}
                            </div>
                          );
                        })
                      : zoom === "week"
                        ? Array.from({ length: Math.ceil(totalDays / 7) }, (_, wIdx) => {
                            const startOff = wIdx * 7;
                            const span = Math.min(7, totalDays - startOff);
                            const isToday =
                              todayOffset >= startOff && todayOffset < startOff + span;
                            return (
                              <div
                                key={wIdx}
                                style={{ width: span * dayWidth }}
                                className={cn(
                                  "border-line-2 flex shrink-0 items-center justify-center border-r font-mono text-[11px]",
                                  isToday ? "text-accent-text font-semibold" : "text-ink-3"
                                )}
                              >
                                {formatMonthDay(addLocalDays(windowStartMs, startOff))}
                              </div>
                            );
                          })
                        : monthBands.map(band => (
                            <div
                              key={band.key}
                              style={{ width: band.dayCount * dayWidth }}
                              className="border-line-2 text-ink-3 flex shrink-0 items-center justify-center border-r font-mono text-[11px]"
                            >
                              {t(`calendar.monthName.${band.month}` as DatabaseMessageKey, {
                                month: band.month,
                              })}
                            </div>
                          ))}
                  </div>
                </div>

                {/* 背景竖向刻度线 + 周末底纹 + 今天指示线 */}
                <div className="pointer-events-none absolute top-[52px] right-0 bottom-0 left-0 flex">
                  {zoom === "day"
                    ? Array.from({ length: totalDays }, (_, i) => {
                        const dow = new Date(addLocalDays(windowStartMs, i)).getDay();
                        const wknd = dow === 0 || dow === 6;
                        return (
                          <div
                            key={i}
                            style={{ width: dayWidth }}
                            className={cn(
                              "border-line-2 h-full shrink-0 border-r",
                              wknd && "bg-hover/40"
                            )}
                          />
                        );
                      })
                    : zoom === "week"
                      ? Array.from({ length: Math.ceil(totalDays / 7) }, (_, wIdx) => {
                          const span = Math.min(7, totalDays - wIdx * 7);
                          return (
                            <div
                              key={wIdx}
                              style={{ width: span * dayWidth }}
                              className="border-line-2 h-full shrink-0 border-r"
                            />
                          );
                        })
                      : monthBands.map(band => (
                          <div
                            key={band.key}
                            style={{ width: band.dayCount * dayWidth }}
                            className="border-line-2 h-full shrink-0 border-r"
                          />
                        ))}
                </div>

                {todayOffset >= 0 && todayOffset < totalDays && (
                  <div
                    style={{ left: todayOffset * dayWidth + dayWidth / 2 }}
                    className="bg-accent pointer-events-none absolute top-[52px] bottom-0 z-10 w-[1.5px]"
                  >
                    <span className="bg-accent absolute -top-1 -left-[3px] size-[7px] rounded-full" />
                  </div>
                )}

                {/* 任务轨道 */}
                <div className="relative z-10" style={{ width: totalWidth }}>
                  {scheduledGroups.map(group => {
                    const collapsed = collapsedGroups.has(group.key);
                    return (
                      <React.Fragment key={group.key}>
                        {showGroupHeaders && <div className="border-line-2 h-8 border-b" />}
                        {!collapsed &&
                          group.rows.map(row => {
                            const origSpan = spanByRowId.get(row.id);
                            if (!origSpan) return null;
                            const canEditDates = !readonly && canDragSpan(origSpan, "move");
                            const activeDrag = dragState?.rowId === row.id ? dragState : null;
                            const startDayMs = activeDrag?.startDayMs ?? origSpan.startDayMs;
                            const endDayMs = activeDrag?.endDayMs ?? origSpan.endDayMs;
                            const startOff = diffLocalDays(windowStartMs, startDayMs);
                            const spanDays = Math.max(1, diffLocalDays(startDayMs, endDayMs) + 1);
                            const colorOpt = colorColumn
                              ? optionColorMap.get(String(row[colorColumn.id] ?? ""))
                              : undefined;
                            const palette = barColorClass(colorOpt);
                            const visibleStart = Math.max(0, startOff);
                            const visibleEnd = Math.min(totalDays, startOff + spanDays);
                            const pct = rowProgressPct(row);
                            const title = rowTitle(row);

                            return (
                              <div
                                key={row.id}
                                className="border-line-2 hover:bg-hover/30 relative h-10 overflow-hidden border-b"
                              >
                                {visibleStart >= visibleEnd ? null : origSpan.isMilestone ? (
                                  <div
                                    data-timeline-milestone={row.id}
                                    style={{ left: startOff * dayWidth + dayWidth / 2 - 6 }}
                                    onMouseDown={e => startDrag(e, row, origSpan, "move")}
                                    onClick={() => {
                                      if (!canEditDates) openRowDetail(row);
                                    }}
                                    className={cn(
                                      "absolute top-2 inline-flex h-6 items-center gap-2 pr-2",
                                      canEditDates ? "cursor-grab" : "cursor-pointer"
                                    )}
                                    title={`${title} · ${formatMonthDay(startDayMs)}`}
                                  >
                                    <span
                                      className={cn(
                                        "ring-surface size-3 shrink-0 rotate-45 rounded-[2.5px] ring-2",
                                        palette.dot
                                      )}
                                    />
                                    <span className="text-ink-1 text-[12px] font-medium whitespace-nowrap">
                                      {title}
                                    </span>
                                  </div>
                                ) : (
                                  <div
                                    data-timeline-bar={row.id}
                                    style={{
                                      left: visibleStart * dayWidth + 1,
                                      width: Math.max(
                                        1,
                                        (visibleEnd - visibleStart) * dayWidth - 2
                                      ),
                                    }}
                                    onMouseDown={e => startDrag(e, row, origSpan, "move")}
                                    onClick={() => {
                                      if (!canEditDates) openRowDetail(row);
                                    }}
                                    className={cn(
                                      "group/bar absolute top-1.5 flex h-7 items-center gap-1.5 overflow-hidden rounded-[7px] border px-2.5 text-[12px] font-medium transition-shadow",
                                      palette.bar,
                                      canEditDates ? "cursor-grab" : "cursor-pointer",
                                      activeDrag && "shadow-lift z-30 cursor-grabbing"
                                    )}
                                    title={`${title} (${formatMonthDay(startDayMs)} – ${formatMonthDay(endDayMs)})`}
                                  >
                                    {pct > 0 && (
                                      <span
                                        style={{ width: `${pct}%` }}
                                        className={cn(
                                          "pointer-events-none absolute top-0 bottom-0 left-0 opacity-15",
                                          palette.prog
                                        )}
                                      />
                                    )}

                                    {!readonly && canDragSpan(origSpan, "l") && startOff >= 0 && (
                                      <span
                                        data-resize-edge="l"
                                        onClick={e => e.stopPropagation()}
                                        onMouseDown={e => startDrag(e, row, origSpan, "l")}
                                        className="absolute top-0.5 bottom-0.5 left-0 flex w-2 cursor-ew-resize items-center justify-center opacity-0 transition-opacity group-hover/bar:opacity-100"
                                      >
                                        <span className="h-3 w-0.5 rounded-full bg-current opacity-60" />
                                      </span>
                                    )}

                                    <span className="relative z-10 truncate">{title}</span>
                                    {pct > 0 && spanDays * dayWidth > 110 && (
                                      <span className="relative z-10 ml-auto shrink-0 font-mono text-[10.5px] opacity-75">
                                        {pct}%
                                      </span>
                                    )}

                                    {!readonly &&
                                      canDragSpan(origSpan, "r") &&
                                      startOff + spanDays <= totalDays && (
                                        <span
                                          data-resize-edge="r"
                                          onClick={e => e.stopPropagation()}
                                          onMouseDown={e => startDrag(e, row, origSpan, "r")}
                                          className="absolute top-0.5 right-0 bottom-0.5 flex w-2 cursor-ew-resize items-center justify-center opacity-0 transition-opacity group-hover/bar:opacity-100"
                                        >
                                          <span className="h-3 w-0.5 rounded-full bg-current opacity-60" />
                                        </span>
                                      )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                      </React.Fragment>
                    );
                  })}
                  <div className="h-9" />
                </div>
              </div>
            </div>
          </div>
        </div>
        {/* 底部可折叠未排期抽屉 */}
        {unscheduledRows.length > 0 && (
          <div className="border-line-1 bg-surface shrink-0 border-t">
            <button
              type="button"
              onClick={() => setUnschedOpen(prev => !prev)}
              className="hover:bg-hover text-ink-2 flex w-full cursor-pointer items-center gap-1.5 px-4 py-2 text-left text-[12px] transition-colors"
            >
              {unschedOpen ? (
                <ChevronDown className="text-ink-3 size-3.5" strokeWidth={1.75} />
              ) : (
                <ChevronRight className="text-ink-3 size-3.5" strokeWidth={1.75} />
              )}
              <span>{t("timeline.unscheduled", { count: unscheduledRows.length })}</span>
            </button>
            {unschedOpen && (
              <div className="flex flex-wrap gap-2 px-4 pb-3">
                {unscheduledRows.map(row => (
                  <div
                    key={row.id}
                    className="border-line-1 bg-surface inline-flex h-7 items-center gap-2 rounded-[8px] border border-dashed px-2.5 text-[12px]"
                  >
                    <button
                      type="button"
                      onClick={() => openRowDetail(row)}
                      className="text-ink-1 hover:text-accent-text max-w-[180px] cursor-pointer truncate"
                    >
                      {rowTitle(row)}
                    </button>
                    {canSchedule && (
                      <button
                        type="button"
                        onClick={() => handleScheduleRow(row)}
                        className="bg-accent-soft text-accent-text cursor-pointer rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium hover:opacity-85"
                      >
                        {t("timeline.scheduleToday")}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 拖拽实时日期浮标 */}
        {dragState && (
          <div
            style={{ left: dragState.clientX + 12, top: dragState.clientY - 28 }}
            className="bg-ink-1 text-ink-inverse shadow-lift pointer-events-none fixed z-50 rounded-[7px] px-2.5 py-1 font-mono text-[11.5px] whitespace-nowrap"
          >
            {dragState.origSpan.isMilestone
              ? `${t("timeline.milestone")} · ${formatMonthDay(dragState.startDayMs)}`
              : `${formatMonthDay(dragState.startDayMs)} → ${formatMonthDay(dragState.endDayMs)} · ${t("timeline.daysCount", { count: dragState.durationDays })}`}
          </div>
        )}

        {detailRowId && (
          <RowDetailModal
            rowId={detailRowId}
            columns={columns}
            pluginManager={pluginManager}
            theme={theme}
            onClose={closeRowDetail}
            onDeleteRow={config?.allowDeleteRow !== false ? handleDeleteRow : undefined}
            onAddColumn={handleAddColumn}
            readonly={readonly}
            allowDeleteColumn={allowDeleteColumn}
          />
        )}

        {columnEditOpen && (
          <ColumnEditModal
            open={columnEditOpen}
            column={
              editingColumnId
                ? (() => {
                    const found = columns.find(c => c.id === editingColumnId);
                    if (!found) return null;
                    const width = columnWidths[editingColumnId] || found.width || 200;
                    return { ...found, width } as ColumnDef;
                  })()
                : null
            }
            onCancel={() => setColumnEditOpen(false)}
            onSave={handleSaveColumn}
            theme={theme}
            pluginManager={pluginManager}
          />
        )}

        <ConfirmDialog
          open={confirmDeleteRowId !== null}
          onOpenChange={open => {
            if (!open) setConfirmDeleteRowId(null);
          }}
          title={t("timeline.deleteRowTitle")}
          danger
          confirmText={t("common.delete")}
          onConfirm={() => {
            const rowId = confirmDeleteRowId;
            if (!rowId) return;
            deleteRow(rowId);
          }}
        />
      </div>
    );
  }
);

TimelineView.displayName = "TimelineView";

export default TimelineView;
