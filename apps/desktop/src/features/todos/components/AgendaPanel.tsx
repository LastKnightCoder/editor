import { todosTranslator, todosNumber, todosCount, useTodosI18n } from "@/features/todos/i18n";
import { dayWord, monthDay, recurrenceText, weekday } from "@/utils/date-format";
/**
 * 议程面板（B3「两块板」左板）：时间主轴分段 —— 已逾期 / 今天 / 明天 / 本周稍后 / 以后 / 无日期，
 * 或按项目分段。段头 sticky（surface 实底 + 底缘渐透），段内零横线、行左侧「时间槽」列，
 * 今天段按时刻插入「现在」刻度线；已完成收进段尾折叠（一次性任务只保留今天完成的）。
 * 按项目分段时段内按 sortIndex 手动序。行用 motion 共享布局（layoutId）——条目变动（完成、改期）
 * 时其余行与段头平滑让位，跨段移动也连续；滚动容器 layoutScroll 校正滚动位移。
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { motion, type Transition } from "motion/react";
import {
  Bell,
  CalendarClock,
  CalendarDays,
  Check,
  ChevronDown,
  CornerDownRight,
  Flame,
  Inbox,
  Link2,
  ListTree,
  Repeat,
  Sun,
  Sunrise,
} from "lucide-react";
import { ContextMenu, Menu, cn } from "@tau/ui";
import { FadeScroll } from "@tau/ui";
import type { TodoGroup } from "@/types";
import type { DocTaskItem, DocTaskSource } from "@/types/doc-tasks";
import {
  bucketOf,
  comparePriorityDesc,
  dayDiff,
  doneToday,
  hm,
  isDateOnly,
  isOpen,
  isOverdue,
  nextOccurrence,
  priorityOf,
  scheduledToday,
  sortKey,
  tagsOf,
  TODO_PRIORITIES,
  todoReminders,
  streakOf,
  DAY_MS,
} from "../model";
import { summarizeReminders } from "@tau/shared/reminders";
import type { BucketKey, TodoEntry, TodoSnapshot } from "../types";
import {
  GroupDot,
  PRIORITY_TONE,
  PriorityBadge,
  PriorityIcon,
  TodoCheck,
  TodoTagChip,
  TypeIcon,
} from "./TodoBits";
import { DocTaskRow, docTaskBucket } from "./DocTaskBits";
const t = todosTranslator.t;

export type AgendaMode = "date" | "group" | "priority";

/** 按项目分段的已完成列表每次展开的条数（折叠时行也挂载，不一次渲染全量） */
const DONE_PAGE = 20;

/** 让位动画：短促、无回弹（生产力工具不要弹簧晃动） */
export const LAYOUT_TRANSITION: Transition = { duration: 0.22, ease: [0.22, 1, 0.36, 1] };

const BUCKETS: { key: BucketKey; label: string; hint?(now: number, locale: string): string }[] = [
  {
    key: "overdue",
    get label() {
      return t("bucket.overdue");
    },
  },
  {
    key: "today",
    get label() {
      return t("bucket.today");
    },
    hint: (now, locale) => `${monthDay(now, locale)} · ${weekday(now, locale)}`,
  },
  {
    key: "tomorrow",
    get label() {
      return t("bucket.tomorrow");
    },
    hint: (now, locale) => `${monthDay(now + DAY_MS, locale)} · ${weekday(now + DAY_MS, locale)}`,
  },
  {
    key: "week",
    get label() {
      return t("bucket.week");
    },
  },
  {
    key: "later",
    get label() {
      return t("bucket.later");
    },
  },
  {
    key: "none",
    get label() {
      return t("bucket.none");
    },
  },
];

interface Section {
  key: string;
  label: ReactNode;
  hint?: string;
  danger?: boolean;
  open: TodoEntry[];
  done: TodoEntry[];
  /** 文档里的勾选项（只列未完成），排在本段待办之后 */
  docs: DocTaskItem[];
  bucket?: BucketKey;
  groupId?: number;
}

export interface AgendaDocTasks {
  items: DocTaskItem[];
  sources: Map<number, DocTaskSource>;
  selected: DocTaskItem | null;
  onToggle(task: DocTaskItem): void;
  onOpen(task: DocTaskItem): void;
}

export interface DragPreviewState {
  id: number;
  targetGroupId?: number;
  targetBucket?: BucketKey;
  beforeId?: number;
  afterId?: number;
}

export function AgendaPanel({
  entries,
  snapshot,
  groups,
  mode,
  now,
  showGroup,
  selectedId,
  focusedId = null,
  onOpen,
  onToggle,
  renderMenu,
  docTasks,
  activeTagFilters,
  onToggleTagFilter,
  filtered = false,
  batchMode = false,
  batchSelectedIds,
  onToggleBatchSelect,
  onVisibleIdsChange,
  onRescheduleOverdue,
  onRescheduleOverdueCustom,
  onDragReorder,
  onDragReschedule,
  onDragMoveToGroup,
}: {
  /** 议程条目：按日期/按优先级 = 顶层任务 + 带日期的子任务；按项目 = 顶层任务 */
  entries: TodoEntry[];
  snapshot: TodoSnapshot;
  groups: TodoGroup[];
  mode: AgendaMode;
  now: number;
  /** 全部视图下行尾显示所属项目 */
  showGroup: boolean;
  selectedId: number | null;
  focusedId?: number | null;
  onOpen(entry: TodoEntry): void;
  onToggle(entry: TodoEntry): void;
  renderMenu(entry: TodoEntry): ReactNode;
  docTasks?: AgendaDocTasks;
  activeTagFilters?: ReadonlySet<string>;
  onToggleTagFilter?(tag: string): void;
  filtered?: boolean;
  batchMode?: boolean;
  batchSelectedIds?: ReadonlySet<number>;
  onToggleBatchSelect?(id: number, shiftKey?: boolean): void;
  onVisibleIdsChange?(ids: number[]): void;
  onRescheduleOverdue?(ids: number[], preset: "today" | "tomorrow" | "monday"): void;
  onRescheduleOverdueCustom?(ids: number[]): void;
  onDragReorder?(
    entry: TodoEntry,
    targetGroupId: number,
    beforeId?: number,
    afterId?: number
  ): void;
  onDragReschedule?(entry: TodoEntry, targetBucket: Exclude<BucketKey, "overdue">): void;
  onDragMoveToGroup?(entry: TodoEntry, targetGroupId: number): void;
}) {
  const { locale } = useTodosI18n();
  const [foldOpen, setFoldOpen] = useState<Set<string>>(() => new Set());
  const [doneShown, setDoneShown] = useState<Record<string, number>>({});
  const [dragPreview, setDragPreview] = useState<DragPreviewState | null>(null);
  const [ghostInfo, setGhostInfo] = useState<{
    entry: TodoEntry;
    left: number;
    top: number;
    width: number;
  } | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const dragSessionRef = useRef<{
    entry: TodoEntry;
    startX: number;
    startY: number;
    rect: DOMRect;
    active: boolean;
    hoverSidebarGroupId: number | null;
    preview: DragPreviewState | null;
  } | null>(null);
  const docItems = docTasks?.items;

  useEffect(() => {
    const clearSidebarHighlights = () => {
      document
        .querySelectorAll<HTMLElement>("[data-drop-group-id][data-drop-over='true']")
        .forEach(el => {
          delete el.dataset.dropOver;
        });
    };

    const onMove = (e: PointerEvent) => {
      const s = dragSessionRef.current;
      if (!s) return;
      const dx = e.clientX - s.startX;
      const dy = e.clientY - s.startY;
      if (!s.active) {
        if (Math.hypot(dx, dy) < 5) return;
        s.active = true;
        suppressClickRef.current = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        setGhostInfo({
          entry: s.entry,
          left: s.rect.left,
          top: s.rect.top,
          width: s.rect.width,
        });
        setDragPreview({ id: s.entry.id });
      }

      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.01)`;
      }

      // 1. 检测侧栏项目（跨项目迁移）
      let hitSidebarGroup: number | null = null;
      document.querySelectorAll<HTMLElement>("[data-drop-group-id]").forEach(el => {
        const r = el.getBoundingClientRect();
        const hit =
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom;
        if (hit) {
          el.dataset.dropOver = "true";
          hitSidebarGroup = Number(el.dataset.dropGroupId);
        } else {
          delete el.dataset.dropOver;
        }
      });
      s.hoverSidebarGroupId = hitSidebarGroup;
      if (hitSidebarGroup != null) return;

      // 2. 列表内实时重排 / 跨日期桶预览（驱动 motion layoutId 实时让位动画）
      if (mode === "group") {
        const rowEls = Array.from(
          document.querySelectorAll<HTMLElement>("[data-row-id][data-reorderable='true']")
        );
        for (const el of rowEls) {
          const rid = Number(el.dataset.rowId);
          if (rid === s.entry.id) continue;
          const r = el.getBoundingClientRect();
          if (
            e.clientX >= r.left &&
            e.clientX <= r.right &&
            e.clientY >= r.top &&
            e.clientY <= r.bottom
          ) {
            const after = e.clientY > r.top + r.height / 2;
            const sec = el.closest<HTMLElement>("[data-group-id]");
            const targetGroupId = sec ? Number(sec.dataset.groupId) : s.entry.groupId;
            const next: DragPreviewState = {
              id: s.entry.id,
              targetGroupId,
              beforeId: after ? undefined : rid,
              afterId: after ? rid : undefined,
            };
            if (
              s.preview?.targetGroupId !== next.targetGroupId ||
              s.preview?.beforeId !== next.beforeId ||
              s.preview?.afterId !== next.afterId
            ) {
              s.preview = next;
              setDragPreview(next);
            }
            return;
          }
        }
        const secEls = Array.from(document.querySelectorAll<HTMLElement>("[data-group-id]"));
        for (const sec of secEls) {
          const r = sec.getBoundingClientRect();
          if (e.clientY >= r.top && e.clientY <= r.bottom) {
            const targetGroupId = Number(sec.dataset.groupId);
            if (s.preview?.targetGroupId !== targetGroupId) {
              const next: DragPreviewState = { id: s.entry.id, targetGroupId };
              s.preview = next;
              setDragPreview(next);
            }
            return;
          }
        }
      } else if (mode === "date" && s.entry.type !== "recurring") {
        const bucketEls = Array.from(document.querySelectorAll<HTMLElement>("[data-bucket]"));
        for (const sec of bucketEls) {
          const b = sec.dataset.bucket as BucketKey | undefined;
          if (!b || b === "overdue") continue;
          const r = sec.getBoundingClientRect();
          if (e.clientY >= r.top && e.clientY <= r.bottom) {
            if (s.preview?.targetBucket !== b) {
              const next: DragPreviewState = { id: s.entry.id, targetBucket: b };
              s.preview = next;
              setDragPreview(next);
            }
            return;
          }
        }
      }
      if (s.preview) {
        s.preview = null;
        setDragPreview({ id: s.entry.id });
      }
    };

    const finishDrag = (commit: boolean) => {
      const s = dragSessionRef.current;
      if (!s) return;
      dragSessionRef.current = null;
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      clearSidebarHighlights();
      setGhostInfo(null);
      setDragPreview(null);
      if (!s.active || !commit) return;

      if (s.hoverSidebarGroupId != null) {
        if (s.hoverSidebarGroupId !== s.entry.groupId)
          onDragMoveToGroup?.(s.entry, s.hoverSidebarGroupId);
        return;
      }
      if (mode === "group" && s.preview?.targetGroupId != null) {
        onDragReorder?.(s.entry, s.preview.targetGroupId, s.preview.beforeId, s.preview.afterId);
      } else if (
        mode === "date" &&
        s.entry.type !== "recurring" &&
        s.preview?.targetBucket &&
        s.preview.targetBucket !== "overdue" &&
        s.preview.targetBucket !== bucketOf(s.entry, now)
      ) {
        onDragReschedule?.(s.entry, s.preview.targetBucket);
      }
    };

    const onUp = () => finishDrag(true);
    const onCancel = () => finishDrag(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !dragSessionRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onCancel();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [mode, now, onDragMoveToGroup, onDragReorder, onDragReschedule]);

  useEffect(
    () => () => {
      if (!dragSessionRef.current) return;
      dragSessionRef.current = null;
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      document.querySelectorAll<HTMLElement>("[data-drop-over='true']").forEach(element => {
        delete element.dataset.dropOver;
      });
    },
    []
  );

  const startRowDrag = (e: ReactPointerEvent, entry: TodoEntry) => {
    if (e.button !== 0 || batchMode || entry.isCompleted) return;
    if ((e.target as HTMLElement).closest("button")) return;
    suppressClickRef.current = false;
    const rowEl = e.currentTarget as HTMLElement;
    dragSessionRef.current = {
      entry,
      startX: e.clientX,
      startY: e.clientY,
      rect: rowEl.getBoundingClientRect(),
      active: false,
      hoverSidebarGroupId: null,
      preview: null,
    };
  };

  const sections = useMemo<Section[]>(() => {
    const byTime = (a: TodoEntry, b: TodoEntry) =>
      sortKey(a, now) - sortKey(b, now) || comparePriorityDesc(a, b) || a.sortIndex - b.sortIndex;
    const completedToday = (e: TodoEntry) =>
      e.type === "recurring"
        ? scheduledToday(e, now) && doneToday(e, now)
        : e.isCompleted && e.completedAt != null && dayDiff(e.completedAt, now) === 0;
    const docs = docItems ?? [];
    const byDue = (a: DocTaskItem, b: DocTaskItem) =>
      (a.dueAt ?? 0) - (b.dueAt ?? 0) || a.contentId - b.contentId || a.sortIndex - b.sortIndex;

    if (mode === "date") {
      const bucketOfWithDrag = (e: TodoEntry) =>
        dragPreview?.id === e.id && dragPreview.targetBucket
          ? dragPreview.targetBucket
          : bucketOf(e, now);
      return BUCKETS.map(({ key, label, hint }): Section => {
        const inBucket = entries.filter(e => bucketOfWithDrag(e) === key);
        return {
          key,
          bucket: key,
          label,
          hint: hint?.(now, locale),
          danger: key === "overdue",
          open: inBucket.filter(e => isOpen(e, now)).sort(byTime),
          done: inBucket.filter(completedToday),
          docs: docs.filter(t => docTaskBucket(t, now) === key).sort(byDue),
        };
      }).filter(
        s =>
          (s.key === "today" && !filtered) ||
          (dragPreview != null && s.key !== "overdue") ||
          s.open.length ||
          s.done.length ||
          s.docs.length
      );
    }

    if (mode === "priority") {
      return TODO_PRIORITIES.map((priority): Section => {
        const own = entries.filter(e => priorityOf(e) === priority);
        return {
          key: `p-${priority}`,
          label: (
            <span
              className={cn(
                "flex items-center gap-2",
                priority === "none" ? "text-ink-2" : PRIORITY_TONE[priority].text
              )}
            >
              {priority !== "none" && <PriorityIcon priority={priority} className="size-3.5" />}
              {t(`priority.full.${priority}`)}
            </span>
          ),
          open: own.filter(e => isOpen(e, now)).sort(byTime),
          done: own
            .filter(e => e.type !== "recurring" && e.isCompleted)
            .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0)),
          docs: priority === "none" ? [...docs].sort(byDue) : [],
        };
      }).filter(s => s.open.length || s.done.length || s.docs.length);
    }

    return groups
      .map((group): Section => {
        const groupOfWithDrag = (e: TodoEntry) =>
          dragPreview?.id === e.id && dragPreview.targetGroupId != null
            ? dragPreview.targetGroupId
            : e.groupId;
        const own = entries.filter(e => groupOfWithDrag(e) === group.id);
        const openSorted = own
          .filter(e => isOpen(e, now))
          .sort((a, b) => a.sortIndex - b.sortIndex);
        if (dragPreview && dragPreview.targetGroupId === group.id) {
          const dragIdx = openSorted.findIndex(e => e.id === dragPreview.id);
          if (dragIdx !== -1) {
            const [dragged] = openSorted.splice(dragIdx, 1);
            if (dragPreview.beforeId != null) {
              const targetIdx = openSorted.findIndex(e => e.id === dragPreview.beforeId);
              if (targetIdx !== -1) openSorted.splice(targetIdx, 0, dragged);
              else openSorted.push(dragged);
            } else if (dragPreview.afterId != null) {
              const targetIdx = openSorted.findIndex(e => e.id === dragPreview.afterId);
              if (targetIdx !== -1) openSorted.splice(targetIdx + 1, 0, dragged);
              else openSorted.push(dragged);
            } else {
              openSorted.push(dragged);
            }
          }
        }
        const displayTitle = group.systemType === "inbox" ? t("nav.inbox") : group.title;
        return {
          key: `g${group.id}`,
          groupId: group.id,
          label: (
            <span className="flex items-center gap-2">
              {group.systemType === "inbox" ? (
                <Inbox className="text-accent-text size-3.5" strokeWidth={1.85} />
              ) : (
                <GroupDot color={group.color} className="size-2.5 rounded-[3.5px]" />
              )}
              {displayTitle}
            </span>
          ),
          // 按项目 = 手动序
          open: openSorted,
          done: own
            .filter(e => e.type !== "recurring" && e.isCompleted)
            .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0)),
          docs: docs.filter(t => t.groupId === group.id),
        };
      })
      .filter(
        s =>
          s.open.length ||
          s.done.length ||
          s.docs.length ||
          dragPreview != null ||
          (groups.length <= 1 && !filtered)
      );
  }, [entries, groups, mode, now, docItems, locale, filtered, dragPreview]);

  const visibleIds = useMemo(
    () =>
      sections.flatMap(section => [
        ...section.open.map(entry => entry.id),
        ...(foldOpen.has(section.key)
          ? section.done.slice(0, doneShown[section.key] ?? DONE_PAGE).map(entry => entry.id)
          : []),
      ]),
    [sections, foldOpen, doneShown]
  );
  const reportedIds = useRef<number[] | null>(null);
  useEffect(() => {
    if (
      reportedIds.current &&
      visibleIds.length === reportedIds.current.length &&
      visibleIds.every((id, index) => id === reportedIds.current?.[index])
    )
      return;
    reportedIds.current = visibleIds;
    onVisibleIdsChange?.(visibleIds);
  }, [visibleIds, onVisibleIdsChange]);

  const toggleFold = (key: string) =>
    setFoldOpen(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const row = (entry: TodoEntry, bucket: BucketKey | undefined, noSlot: boolean) => (
    <motion.div
      key={entry.id}
      layoutId={`todo-row-${entry.id}`}
      layout="position"
      transition={LAYOUT_TRANSITION}
      data-row-id={entry.id}
      data-reorderable={!entry.isCompleted}
    >
      <AgendaRow
        entry={entry}
        bucket={bucket}
        mode={mode}
        now={now}
        noSlot={noSlot}
        snapshot={snapshot}
        group={showGroup ? groups.find(g => g.id === entry.groupId) : undefined}
        selected={batchMode ? Boolean(batchSelectedIds?.has(entry.id)) : selectedId === entry.id}
        focused={!batchMode && focusedId === entry.id}
        batchMode={batchMode}
        batchChecked={Boolean(batchSelectedIds?.has(entry.id))}
        dragging={dragPreview?.id === entry.id}
        onPointerDown={e => startRowDrag(e, entry)}
        onOpen={(item, modifiers) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          if (batchMode || modifiers?.metaKey || modifiers?.shiftKey) {
            onToggleBatchSelect?.(item.id, Boolean(modifiers?.shiftKey));
            return;
          }
          onOpen(item);
        }}
        onToggle={(item, shiftKey) => {
          if (batchMode) {
            onToggleBatchSelect?.(item.id, Boolean(shiftKey));
            return;
          }
          onToggle(item);
        }}
        menu={renderMenu(entry)}
        activeTagFilters={activeTagFilters}
        onToggleTagFilter={onToggleTagFilter}
      />
    </motion.div>
  );

  return (
    // 滚动区离纸底留 16px（同右栏分隔线），滚动条不压纸的圆角；段头吸顶处也走顶部渐隐
    <FadeScroll layoutScroll className="relative mb-4 min-h-0 min-w-0 flex-1 pr-2 pb-6 pl-[22px]">
      {sections.length === 0 && (
        <div className="text-ink-3 flex flex-col items-center gap-1.5 py-20 text-center text-[12.5px]">
          <p className="text-ink-2 text-[15px] font-medium">
            {filtered ? t("filter.empty") : t("agenda.clear")}
          </p>
          <p>{filtered ? t("filter.emptyHint") : t("agenda.clearHint")}</p>
        </div>
      )}
      {sections.map(section => {
        const nowLineAt =
          section.bucket === "today" ? section.open.findIndex(e => sortKey(e, now) > now) : -1;
        const isFoldOpen = foldOpen.has(section.key);
        const shownDone = section.done.slice(0, doneShown[section.key] ?? DONE_PAGE);
        const hiddenDone = section.done.length - shownDone.length;
        // 时间槽列只在按日期的带日期段出现（列宽按模式固定，不随数据跳动）；
        // 按项目/按优先级时时间进元信息行，无日期段本就无时间可显示
        const noSlot = mode !== "date" || section.bucket === "none";
        return (
          // 布局动画落在整段（非 sticky 的父级）：段头随段平移、不单独测量——吸顶段头若自带
          // layout，滚动后其「吸住的位置」会被当成位移补偿，出现段头错位
          <motion.section
            key={section.key}
            layout="position"
            transition={LAYOUT_TRANSITION}
            data-bucket={section.bucket}
            data-group-id={section.groupId}
            className="relative mb-[18px]"
          >
            {/* 段头与行同宽（-mx-1.5）：吸顶时完整盖住下面行的 hover 底色 */}
            <header className="sticky top-0 z-[2] -mx-1.5 flex items-baseline gap-2.5 bg-[linear-gradient(180deg,var(--tau-bg-surface)_calc(100%_-_10px),transparent)] px-2.5 pt-1.5 pb-2.5">
              <span
                className={cn(
                  "text-[16px] font-semibold tracking-[-0.01em]",
                  section.danger && "text-danger"
                )}
              >
                {section.label}
              </span>
              {section.hint && <span className="text-ink-3 text-[11.5px]">{section.hint}</span>}
              {section.bucket === "overdue" &&
                onRescheduleOverdue &&
                section.open.some(e => e.type !== "recurring") && (
                  <Menu
                    align="start"
                    trigger={
                      <button
                        type="button"
                        className="bg-danger-soft text-danger inline-flex h-[22px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:brightness-95"
                      >
                        {t("overdue.rescheduleAll")}
                        <ChevronDown className="size-3" strokeWidth={1.75} />
                      </button>
                    }
                  >
                    <Menu.Item
                      icon={<Sun className="size-[14px]" strokeWidth={1.75} />}
                      onSelect={() =>
                        onRescheduleOverdue(
                          section.open.filter(e => e.type !== "recurring").map(e => e.id),
                          "today"
                        )
                      }
                    >
                      {t("overdue.toToday")}
                    </Menu.Item>
                    <Menu.Item
                      icon={<Sunrise className="size-[14px]" strokeWidth={1.75} />}
                      onSelect={() =>
                        onRescheduleOverdue(
                          section.open.filter(e => e.type !== "recurring").map(e => e.id),
                          "tomorrow"
                        )
                      }
                    >
                      {t("overdue.toTomorrow")}
                    </Menu.Item>
                    <Menu.Item
                      icon={<CalendarClock className="size-[14px]" strokeWidth={1.75} />}
                      onSelect={() =>
                        onRescheduleOverdue(
                          section.open.filter(e => e.type !== "recurring").map(e => e.id),
                          "monday"
                        )
                      }
                    >
                      {t("overdue.toNextMonday")}
                    </Menu.Item>
                    {onRescheduleOverdueCustom && (
                      <>
                        <Menu.Separator />
                        <Menu.Item
                          icon={<CalendarDays className="size-[14px]" strokeWidth={1.75} />}
                          onSelect={() =>
                            onRescheduleOverdueCustom(
                              section.open.filter(e => e.type !== "recurring").map(e => e.id)
                            )
                          }
                        >
                          {t("action.pickDate")}
                        </Menu.Item>
                      </>
                    )}
                  </Menu>
                )}
              <span className="text-ink-3 ml-auto text-[11.5px] tabular-nums">
                {todosCount("count.tasks", section.open.length + section.docs.length)}
                {section.done.length > 0 && ` · ${todosCount("count.done", section.done.length)}`}
              </span>
            </header>
            <div className="-mx-1.5">
              {section.open.length === 0 && section.docs.length === 0 && (
                <motion.p
                  layout="position"
                  transition={LAYOUT_TRANSITION}
                  className="text-ink-3 px-3.5 py-2.5 text-[12.5px]"
                >
                  {section.bucket === "today" ? t("agenda.todayDone") : t("agenda.empty")}
                </motion.p>
              )}
              {section.open.map((entry, index) => (
                <div key={entry.id} className="contents">
                  {index === nowLineAt && <NowLine now={now} />}
                  {row(entry, section.bucket, noSlot)}
                </div>
              ))}
              {section.bucket === "today" && nowLineAt === -1 && section.open.length > 0 && (
                <NowLine now={now} />
              )}
              {docTasks &&
                section.docs.map(task => (
                  <motion.div
                    key={`doc-${task.contentId}-${task.taskId}`}
                    layoutId={`doc-row-${task.contentId}-${task.taskId}`}
                    layout="position"
                    transition={LAYOUT_TRANSITION}
                  >
                    <DocTaskRow
                      task={task}
                      source={docTasks.sources.get(task.contentId)}
                      now={now}
                      showSource
                      selected={
                        docTasks.selected?.contentId === task.contentId &&
                        docTasks.selected.taskId === task.taskId
                      }
                      onToggle={docTasks.onToggle}
                      onOpen={docTasks.onOpen}
                    />
                  </motion.div>
                ))}
              {section.done.length > 0 && (
                <>
                  <motion.button
                    layout="position"
                    transition={LAYOUT_TRANSITION}
                    type="button"
                    onClick={() => toggleFold(section.key)}
                    className={cn(
                      "text-ink-3 hover:text-ink-2 flex items-center gap-1.5 pb-1 pr-3.5 pt-1.5 text-[11.5px]",
                      noSlot ? "pl-5" : "pl-3.5"
                    )}
                  >
                    <ChevronDown
                      className={cn(
                        "ease-tau-out size-[13px] transition-transform duration-200",
                        !isFoldOpen && "-rotate-90"
                      )}
                      strokeWidth={1.75}
                    />
                    {todosCount("count.doneLabel", section.done.length)}
                  </motion.button>
                  <div
                    className={cn(
                      "ease-tau-out grid grid-rows-[0fr] transition-[grid-template-rows] duration-200",
                      isFoldOpen && "grid-rows-[1fr]"
                    )}
                  >
                    <div className="overflow-hidden">
                      {shownDone.map(entry => row(entry, section.bucket, noSlot))}
                      {hiddenDone > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setDoneShown(prev => ({
                              ...prev,
                              [section.key]: shownDone.length + DONE_PAGE,
                            }))
                          }
                          className={cn(
                            "text-ink-3 hover:text-ink-2 py-1.5 pr-3.5 text-[11.5px]",
                            noSlot ? "pl-5" : "pl-3.5"
                          )}
                        >
                          {todosCount("count.showMore", Math.min(hiddenDone, DONE_PAGE), {
                            total: todosNumber(section.done.length),
                          })}
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </motion.section>
        );
      })}
      {ghostInfo &&
        createPortal(
          <div
            ref={ghostRef}
            style={{
              position: "fixed",
              left: ghostInfo.left,
              top: ghostInfo.top,
              width: ghostInfo.width,
              zIndex: 280,
              pointerEvents: "none",
            }}
            className="bg-surface border-line-1 shadow-float flex h-[42px] items-center gap-2.5 rounded-[9px] border px-3 text-[13px] font-medium"
          >
            <PriorityBadge priority={priorityOf(ghostInfo.entry)} />
            <span className="truncate">{ghostInfo.entry.title || t("common.untitled")}</span>
          </div>,
          document.body
        )}
    </FadeScroll>
  );
}

function NowLine({ now }: { now: number }) {
  useTodosI18n();
  return (
    <motion.div
      layout="position"
      transition={LAYOUT_TRANSITION}
      aria-hidden
      className="text-accent-text after:bg-accent mx-2.5 my-px flex items-center gap-1.5 text-[10.5px] tabular-nums after:h-[1.5px] after:flex-1 after:rounded-[1px] after:opacity-55 after:content-['']"
    >
      {t("agenda.now", { time: hm(now) })}
    </motion.div>
  );
}

/* ---------- 行 ---------- */

function AgendaRow({
  entry,
  bucket,
  mode,
  now,
  noSlot,
  snapshot,
  group,
  selected,
  focused = false,
  batchMode = false,
  batchChecked = false,
  dragging = false,
  onPointerDown,
  onOpen,
  onToggle,
  menu,
  activeTagFilters,
  onToggleTagFilter,
}: {
  entry: TodoEntry;
  bucket?: BucketKey;
  mode: AgendaMode;
  now: number;
  /** 所在段不留时间槽列 */
  noSlot: boolean;
  snapshot: TodoSnapshot;
  group?: TodoGroup;
  selected: boolean;
  focused?: boolean;
  batchMode?: boolean;
  batchChecked?: boolean;
  dragging?: boolean;
  onPointerDown?(e: ReactPointerEvent): void;
  onOpen(entry: TodoEntry, modifiers?: { metaKey?: boolean; shiftKey?: boolean }): void;
  onToggle(entry: TodoEntry, shiftKey?: boolean): void;
  menu: ReactNode;
  activeTagFilters?: ReadonlySet<string>;
  onToggleTagFilter?(tag: string): void;
}) {
  const { locale } = useTodosI18n();
  const recurring = entry.type === "recurring";
  const checked = recurring ? doneToday(entry, now) : entry.isCompleted;
  const overdue = isOverdue(entry, now);
  const children = entry.childIds
    .map(id => snapshot.byId.get(id))
    .filter((c): c is TodoEntry => Boolean(c));
  const parent = entry.parentId != null ? snapshot.byId.get(entry.parentId) : undefined;
  const streak = recurring ? streakOf(entry, now) : 0;
  const slot = slotOf(entry, bucket, mode, now, locale);
  const priority = priorityOf(entry);
  const tags = tagsOf(entry);
  const shownTags = tags.slice(0, 3);
  const hiddenTags = tags.length - shownTags.length;

  return (
    <ContextMenu content={menu}>
      <div
        role="button"
        tabIndex={0}
        aria-current={selected || undefined}
        onPointerDown={onPointerDown}
        onClick={e => onOpen(entry, { metaKey: e.metaKey || e.ctrlKey, shiftKey: e.shiftKey })}
        onKeyDown={e => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter") {
            e.preventDefault();
            onOpen(entry);
          } else if (e.key === " ") {
            e.preventDefault();
            onToggle(entry);
          }
        }}
        className={cn(
          "ease-tau-out grid min-h-[42px] cursor-pointer select-none items-center gap-2 rounded-[9px] py-[3px] pr-2.5 outline-none transition-[background,opacity] duration-150 focus-visible:shadow-[var(--tau-focus-ring)]",
          // 无时间槽列时勾选框相对段头缩进一级
          noSlot
            ? "grid-cols-[22px_minmax(0,1fr)_auto] pl-5"
            : "grid-cols-[74px_22px_minmax(0,1fr)_auto] pl-2",
          dragging
            ? "border-line-1 bg-hover border border-dashed opacity-35"
            : selected
              ? "bg-selected"
              : focused
                ? "bg-selected/60 ring-accent/35 ring-1"
                : "hover:bg-hover"
        )}
      >
        {!noSlot && <Slot slot={slot} checked={checked} />}
        {batchMode ? (
          <button
            type="button"
            aria-pressed={batchChecked}
            onClick={e => {
              e.stopPropagation();
              onToggle(entry, e.shiftKey);
            }}
            className={cn(
              "inline-flex size-[17px] items-center justify-center rounded-[5px] border transition-colors",
              batchChecked
                ? "border-accent bg-accent text-white"
                : "border-ink-3/70 bg-surface hover:border-accent"
            )}
          >
            {batchChecked && <Check className="size-3" strokeWidth={2.5} />}
          </button>
        ) : (
          <TodoCheck
            checked={checked}
            recurring={recurring}
            overdue={overdue}
            label={
              recurring ? t("habit.today") : checked ? t("common.uncheck") : t("common.complete")
            }
            onToggle={() => onToggle(entry)}
          />
        )}
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            {mode !== "priority" && (
              <PriorityBadge priority={priority} dimmed={!recurring && checked} />
            )}
            <span
              className={cn(
                "text-tau-body min-w-0 truncate",
                !recurring && checked && "text-ink-3 line-through"
              )}
            >
              {entry.title || t("common.untitled")}
            </span>
          </span>
          <Meta
            items={[
              noSlot && slot && (
                <span
                  className={cn(
                    "inline-flex items-center gap-[3px]",
                    !checked && slot.tone === "overdue" && "text-danger"
                  )}
                >
                  {recurring ? <Repeat strokeWidth={1.75} /> : <CalendarClock strokeWidth={1.75} />}
                  {recurring ? slot.sub : `${slot.main} ${slot.sub}`}
                </span>
              ),
              parent && (
                <>
                  <CornerDownRight strokeWidth={1.75} />
                  <span className="max-w-[16em] truncate">{parent.title}</span>
                </>
              ),
              children.length > 0 && (
                <>
                  <ListTree strokeWidth={1.75} />
                  {children.filter(c => c.isCompleted).length}/{children.length}
                </>
              ),
              entry.noteLinks.length > 0 && (
                <>
                  <Link2 strokeWidth={1.75} />
                  {entry.noteLinks.length}
                </>
              ),
              !checked && entry.remindBefore != null && entry.type !== "normal" && !recurring && (
                <>
                  <Bell strokeWidth={1.75} />
                  {summarizeReminders(
                    todoReminders(entry),
                    entry.dueAt != null && isDateOnly(entry.dueAt),
                    { locale, compact: true }
                  )}
                </>
              ),
              streak > 0 && (
                <>
                  <Flame strokeWidth={1.75} />
                  {todosCount("count.streak", streak)}
                </>
              ),
              shownTags.length > 0 && (
                <span className="inline-flex flex-wrap items-center gap-1">
                  {shownTags.map(tag => (
                    <TodoTagChip
                      key={tag}
                      tag={tag}
                      active={activeTagFilters?.has(tag)}
                      onClick={onToggleTagFilter ? () => onToggleTagFilter(tag) : undefined}
                    />
                  ))}
                  {hiddenTags > 0 && (
                    <span
                      title={tags
                        .slice(3)
                        .map(tag => `#${tag}`)
                        .join(" ")}
                      className="text-ink-3 text-[11px]"
                    >
                      +{todosNumber(hiddenTags)}
                    </span>
                  )}
                </span>
              ),
            ]}
          />
        </span>
        <span className="flex items-center gap-2.5">
          {group && (
            <span className="text-ink-2 flex items-center gap-1.5 text-[11.5px] whitespace-nowrap">
              {group.systemType === "inbox" ? (
                <Inbox className="text-accent-text size-3" strokeWidth={1.85} />
              ) : (
                <GroupDot color={group.color} className="size-[7px] rounded-[2.5px]" />
              )}
              {group.systemType === "inbox" ? t("nav.inbox") : group.title}
            </span>
          )}
          <TypeIcon type={entry.type} />
        </span>
      </div>
    </ContextMenu>
  );
}

function Meta({ items }: { items: ReactNode[] }) {
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  return (
    <span className="text-ink-3 flex items-center gap-2.5 text-[11.5px] tabular-nums">
      {shown.map((node, i) => (
        <span key={i} className="inline-flex items-center gap-[3px] [&_svg]:size-[11px]">
          {node}
        </span>
      ))}
    </span>
  );
}

interface SlotInfo {
  main: string;
  sub: string;
  tone: "overdue" | "now" | null;
}

/** 时间槽：一眼读出节奏——截止显示时刻 + 截止、计划显示开始 + 至、周期显示打卡；无日期为 null */
function slotOf(
  entry: TodoEntry,
  bucket: BucketKey | undefined,
  mode: AgendaMode,
  now: number,
  locale: string
): SlotInfo | null {
  const far = mode !== "date" || bucket === "week" || bucket === "later";
  let main: string;
  let sub: string;
  let tone: SlotInfo["tone"] = null;

  if (entry.type === "deadline" && entry.dueAt != null) {
    const dateOnly = isDateOnly(entry.dueAt);
    if (bucket === "overdue" || (mode !== "date" && isOverdue(entry, now))) {
      main = monthDay(entry.dueAt, locale);
      sub = todosCount("count.overdueDays", -dayDiff(entry.dueAt, now));
      tone = "overdue";
    } else if (far) {
      main = dayWord(entry.dueAt, now, locale);
      sub = dateOnly ? t("kind.deadline") : t("agenda.deadlineTime", { time: hm(entry.dueAt) });
    } else {
      main = dateOnly ? t("agenda.allDay") : hm(entry.dueAt);
      sub = t("kind.deadline");
      if (bucket === "today") tone = "now";
    }
  } else if (entry.type === "recurring" && entry.recurrence) {
    if (mode !== "date") {
      main = t("kind.recurring");
      sub = recurrenceText(entry.recurrence, locale);
    } else {
      const next = nextOccurrence(entry.recurrence, now);
      main =
        bucket === "today" || bucket === "tomorrow" || next == null
          ? t("agenda.allDay")
          : dayWord(next, now, locale);
      sub = t("agenda.checkIn");
    }
  } else {
    return null;
  }
  return { main, sub, tone };
}

function Slot({ slot, checked }: { slot: SlotInfo | null; checked: boolean }) {
  if (!slot) return <span />;
  const { main, sub, tone } = slot;
  return (
    <span className="flex min-w-0 flex-col leading-[1.25]">
      <b
        className={cn(
          "truncate text-[12.5px] font-medium tabular-nums",
          checked ? "text-ink-3" : "text-ink-1",
          !checked && tone === "overdue" && "text-danger",
          !checked && tone === "now" && "text-accent-text"
        )}
      >
        {main}
      </b>
      <span className="text-ink-3 truncate text-[10.5px]">{sub}</span>
    </span>
  );
}
