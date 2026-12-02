/**
 * 检查页左侧：搜索 + 筛选 + 选择条 + 虚拟目录树。
 * 树按 WAI-ARIA tree 交互：方向键移动，←/→ 折叠展开，Space 勾选；勾文件夹级联整棵子树。
 * 筛选与搜索把树压成扁平列表并显示路径，行下展开该篇的问题说明。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, FileText, Folder, Info, Search, Table2 } from "lucide-react";
import { Checkbox, FilterPill, Input, cn } from "@tau/ui";
import type { ImportDiagnostic, ImportPlan, PlanDoc, PlanTable } from "@tau/content-import";
import { docIssueCount, docIssues, skippedEntries, sourceNotes } from "./issues";
import {
  checkState,
  initialExpanded,
  parentPath,
  searchDocs,
  toggleDocs,
  visibleRows,
  type ReviewModel,
} from "./reviewModel";
import { useImportText, type ImportText } from "./useImportText";

export type ReviewFilter = "all" | "issues" | "skipped" | "tables";

type Row =
  | { kind: "tree"; id: number }
  | { kind: "doc"; doc: PlanDoc }
  | { kind: "issue"; doc: PlanDoc }
  | { kind: "table"; table: PlanTable }
  | { kind: "tables-head" }
  | { kind: "skipped"; item: ImportDiagnostic }
  | { kind: "notice"; item: ImportDiagnostic }
  | { kind: "empty" };

const focusable = (row: Row) => row.kind === "tree" || row.kind === "doc" || row.kind === "table";

const ROW = 30;

function tagFor(doc: PlanDoc, text: ImportText) {
  if (doc.missingAssets.length)
    return { tone: "warn", label: text.count("count.missing", doc.missingAssets.length) };
  if (doc.unresolvedLinks.length)
    return { tone: "warn", label: text.count("count.unresolved", doc.unresolvedLinks.length) };
  if (doc.notes.length) return { tone: "mute", label: text.t("issue.conversion") };
  return null;
}

function Tag({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span
      className={cn(
        "text-tau-tiny ml-auto shrink-0 rounded-full px-[7px] whitespace-nowrap",
        tone === "warn" && "bg-warn-soft text-warn",
        tone === "mute" && "bg-surface-hover text-ink-3",
        tone === "err" && "bg-danger-soft text-danger"
      )}
    >
      {children}
    </span>
  );
}

export function ContentTree({
  plan,
  model,
  selected,
  tables,
  filter,
  onFilter,
  onSelected,
  onTables,
}: {
  plan: ImportPlan;
  model: ReviewModel;
  selected: ReadonlySet<number>;
  tables: ReadonlySet<string>;
  filter: ReviewFilter;
  onFilter: (filter: ReviewFilter) => void;
  onSelected: (next: Set<number>) => void;
  onTables: (next: Set<string>) => void;
}) {
  const text = useImportText();
  const { t, number, count } = text;
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(() => initialExpanded(model));
  const [focusIndex, setFocusIndex] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowElements = useRef(new Map<number, HTMLDivElement>());
  const pendingFocus = useRef<number | null>(null);
  const skipped = useMemo(() => skippedEntries(plan), [plan]);
  const notices = useMemo(() => sourceNotes(plan), [plan]);

  const rows = useMemo<Row[]>(() => {
    const list: Row[] = [];
    const withIssues = (docs: PlanDoc[], expand: boolean) => {
      for (const doc of docs) {
        list.push({ kind: "doc", doc });
        if (expand && docIssueCount(doc)) list.push({ kind: "issue", doc });
      }
    };
    if (query.trim()) {
      const needle = query.trim().toLocaleLowerCase();
      withIssues(searchDocs(plan.docs, query), false);
      for (const table of plan.tables)
        if (
          table.title.toLocaleLowerCase().includes(needle) ||
          table.path.toLocaleLowerCase().includes(needle)
        )
          list.push({ kind: "table", table });
      for (const item of skipped)
        if (
          item.sourceId.toLocaleLowerCase().includes(needle) ||
          item.message.toLocaleLowerCase().includes(needle)
        )
          list.push({ kind: "skipped", item });
      for (const item of notices)
        if (
          item.sourceId.toLocaleLowerCase().includes(needle) ||
          item.message.toLocaleLowerCase().includes(needle)
        )
          list.push({ kind: "notice", item });
    } else if (filter === "issues") {
      withIssues(model.issueDocs, true);
      for (const item of notices) list.push({ kind: "notice", item });
    } else if (filter === "skipped")
      for (const item of skipped) list.push({ kind: "skipped", item });
    else if (filter === "tables")
      for (const table of plan.tables) list.push({ kind: "table", table });
    else {
      for (const entry of visibleRows(model, expanded)) list.push({ kind: "tree", id: entry.id });
      if (plan.tables.length) {
        list.push({ kind: "tables-head" });
        for (const table of plan.tables) list.push({ kind: "table", table });
      }
    }
    if (!list.length) list.push({ kind: "empty" });
    return list;
  }, [plan, model, expanded, filter, query, skipped, notices]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    estimateSize: index => (rows[index].kind === "issue" ? 52 : ROW),
    overscan: 10,
  });

  useEffect(() => {
    setFocusIndex(index => {
      const next = Math.min(index, rows.length - 1);
      return focusable(rows[next]) ? next : Math.max(0, rows.findIndex(focusable));
    });
  }, [rows]);

  const toggleExpanded = (id: number, open?: boolean) =>
    setExpanded(current => {
      const next = new Set(current);
      if (open ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });

  const toggleRow = (row: Row) => {
    if (row.kind === "table") {
      const next = new Set(tables);
      if (next.has(row.table.path)) next.delete(row.table.path);
      else next.add(row.table.path);
      onTables(next);
    } else if (row.kind === "doc") {
      onSelected(toggleDocs(selected, [row.doc.key], !selected.has(row.doc.key)));
    } else if (row.kind === "tree") {
      const entry = model.entries.get(row.id)!;
      onSelected(toggleDocs(selected, entry.docs, checkState(entry, selected) !== "on"));
    }
  };

  const move = (from: number, step: number) => {
    let index = from + step;
    while (index >= 0 && index < rows.length && !focusable(rows[index])) index += step;
    if (index < 0 || index >= rows.length) return;
    pendingFocus.current = index;
    setFocusIndex(index);
    virtualizer.scrollToIndex(index, { align: "auto" });
    const element = rowElements.current.get(index);
    if (element) {
      pendingFocus.current = null;
      element.focus({ preventScroll: true });
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const row = rows[focusIndex];
    if (!row) return;
    if (event.key === "ArrowDown") move(focusIndex, 1);
    else if (event.key === "ArrowUp") move(focusIndex, -1);
    else if (event.key === "Home") move(-1, 1);
    else if (event.key === "End") move(rows.length, -1);
    else if (event.key === " ") toggleRow(row);
    else if (row.kind === "tree" && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      const entry = model.entries.get(row.id)!;
      const open = expanded.has(row.id);
      if (event.key === "ArrowRight" && entry.hasChildren && !open) toggleExpanded(row.id, true);
      else if (event.key === "ArrowRight" && entry.hasChildren && open) move(focusIndex, 1);
      else if (event.key === "ArrowLeft" && entry.hasChildren && open)
        toggleExpanded(row.id, false);
      else if (event.key === "ArrowLeft" && entry.parent !== undefined) {
        const parentIndex = rows.findIndex(r => r.kind === "tree" && r.id === entry.parent);
        if (parentIndex >= 0) move(parentIndex, 0);
      } else return;
    } else return;
    event.preventDefault();
  };

  // 「/」聚焦搜索（输入框内输入不拦截）
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.target instanceof HTMLInputElement) return;
      if (!viewport.current?.closest("[role=dialog]")?.contains(document.activeElement)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const filters: Array<[ReviewFilter, number]> = [
    ["all", plan.docs.length + plan.tables.length],
    ["issues", model.issueDocs.length + notices.length],
    ["skipped", skipped.length],
    ["tables", plan.tables.length],
  ];
  const docCount = useMemo(() => {
    let n = 0;
    for (const key of selected) if (model.docsByKey.has(key)) n++;
    return n;
  }, [selected, model]);

  const selection =
    filter === "issues"
      ? [
          model.issueDocs.length ? count("selection.issues", model.issueDocs.length) : null,
          notices.length ? count("selection.sourceNotes", notices.length) : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : filter === "skipped"
        ? count("selection.skipped", skipped.length)
        : [
            count("selection.docs", docCount),
            plan.tables.length ? count("selection.tables", tables.size) : null,
          ]
            .filter(Boolean)
            .join(" · ");

  const renderRow = (row: Row, index: number) => {
    const focused = index === focusIndex;
    const common = {
      ref: (element: HTMLDivElement | null) => {
        if (!element) rowElements.current.delete(index);
        else {
          rowElements.current.set(index, element);
          if (pendingFocus.current === index) {
            pendingFocus.current = null;
            element.focus({ preventScroll: true });
          }
        }
      },
      role: "treeitem" as const,
      tabIndex: focused ? 0 : -1,
      className: cn(
        "flex h-[30px] items-center gap-[7px] rounded-[7px] pr-2 outline-none",
        "hover:bg-hover focus-visible:shadow-[var(--tau-focus-ring)]"
      ),
      onFocus: () => setFocusIndex(index),
    };
    if (row.kind === "tree") {
      const entry = model.entries.get(row.id)!;
      const state = checkState(entry, selected);
      const open = expanded.has(row.id);
      const doc = entry.node.doc;
      const tag = doc ? tagFor(doc, text) : null;
      const unselected = entry.docs.length - entry.docs.filter(key => selected.has(key)).length;
      return (
        <div
          {...common}
          aria-level={entry.depth + 1}
          aria-expanded={entry.hasChildren ? open : undefined}
          aria-checked={state === "mixed" ? "mixed" : state === "on"}
          style={{ paddingLeft: entry.depth * 18 + 4 }}
          onClick={() => toggleRow(row)}
        >
          <button
            type="button"
            tabIndex={-1}
            aria-hidden
            className={cn(
              "text-ink-3 hover:text-ink-1 grid size-4 shrink-0 place-items-center",
              !entry.hasChildren && "invisible"
            )}
            onClick={event => {
              event.stopPropagation();
              toggleExpanded(row.id);
            }}
          >
            <ChevronRight
              className={cn("size-3 transition-transform duration-150", open && "rotate-90")}
              strokeWidth={2.2}
            />
          </button>
          <Checkbox
            tabIndex={-1}
            checked={state === "on"}
            indeterminate={state === "mixed"}
            aria-label={entry.node.title}
            onClick={event => event.stopPropagation()}
            onChange={() => toggleRow(row)}
          />
          {entry.hasChildren && !doc ? (
            <Folder className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
          ) : (
            <FileText className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
          )}
          <span
            title={entry.node.title}
            className={cn(
              "text-tau-body min-w-0 truncate",
              state === "off" ? "text-ink-3" : "text-ink-1"
            )}
          >
            {entry.node.title}
          </span>
          {entry.hasChildren && (
            <span className="text-ink-3 text-tau-meta shrink-0 tabular-nums">
              {number(entry.docs.length)}
            </span>
          )}
          {entry.hasChildren && state === "mixed" ? (
            <Tag tone="mute">{count("review.unselected", unselected)}</Tag>
          ) : (
            tag && <Tag tone={tag.tone}>{tag.label}</Tag>
          )}
        </div>
      );
    }
    if (row.kind === "doc") {
      const checked = selected.has(row.doc.key);
      const tag = tagFor(row.doc, text);
      return (
        <div
          {...common}
          aria-level={1}
          aria-checked={checked}
          style={{ paddingLeft: 4 }}
          onClick={() => toggleRow(row)}
        >
          <Checkbox
            tabIndex={-1}
            checked={checked}
            aria-label={row.doc.title}
            onClick={event => event.stopPropagation()}
            onChange={() => toggleRow(row)}
          />
          <FileText className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
          <span
            className={cn(
              "text-tau-body min-w-0 shrink truncate",
              checked ? "text-ink-1" : "text-ink-3"
            )}
          >
            {row.doc.title}
          </span>
          <span className="text-ink-3 text-tau-meta min-w-0 truncate">{parentPath(row.doc)}</span>
          {tag && <Tag tone={tag.tone}>{tag.label}</Tag>}
        </div>
      );
    }
    if (row.kind === "issue") {
      const issues = docIssues(row.doc);
      const first = issues[0];
      return (
        <div className="bg-hover text-ink-2 text-tau-meta mt-0.5 mb-1.5 ml-[46px] flex flex-col rounded-[9px] px-3 py-1.5">
          <span className="text-ink-1 font-semibold">{t(`issue.${first.kind}.effect`)}</span>
          <span className="font-tau-mono truncate">
            {text.list(issues.slice(0, 6).map(issue => issue.detail))}
          </span>
        </div>
      );
    }
    if (row.kind === "table") {
      const checked = tables.has(row.table.path);
      return (
        <div
          {...common}
          aria-level={1}
          aria-checked={checked}
          style={{ paddingLeft: 4 }}
          onClick={() => toggleRow(row)}
        >
          <Checkbox
            tabIndex={-1}
            checked={checked}
            aria-label={row.table.title}
            onClick={event => event.stopPropagation()}
            onChange={() => toggleRow(row)}
          />
          <Table2 className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
          <span
            className={cn("text-tau-body min-w-0 truncate", checked ? "text-ink-1" : "text-ink-3")}
          >
            {row.table.title}
          </span>
          <span className="text-ink-3 text-tau-meta shrink-0 tabular-nums">
            {count("review.tableRows", row.table.rowCount)}
          </span>
        </div>
      );
    }
    if (row.kind === "tables-head")
      return (
        <div className="text-ink-3 text-tau-meta flex items-center gap-2 pt-2.5 pl-1">
          <Table2 className="size-[13px]" strokeWidth={1.75} />
          {t("review.tablesGroup")}
        </div>
      );
    if (row.kind === "skipped" || row.kind === "notice")
      return (
        <div className="flex min-h-[30px] items-start gap-[7px] py-1 pr-2 pl-1">
          {row.kind === "skipped" ? (
            <Checkbox tabIndex={-1} checked={false} disabled aria-label={row.item.sourceId} />
          ) : (
            <Info className="text-warn mt-0.5 size-[14px] shrink-0" />
          )}
          <span className="text-ink-3 text-tau-body min-w-0 truncate">{row.item.sourceId}</span>
          <span
            className="text-ink-2 text-tau-meta min-w-0 flex-1 truncate"
            title={row.item.message}
          >
            {row.item.message}
          </span>
          <Tag tone={row.kind === "skipped" ? "err" : "warn"}>
            {t(row.kind === "skipped" ? "review.skippedTag" : "scan.notes")}
          </Tag>
        </div>
      );
    return (
      <div className="text-ink-3 text-tau-meta px-2 py-6 text-center">{t("review.noMatch")}</div>
    );
  };

  return (
    <div className="flex min-h-0 flex-col pl-[22px]">
      <div
        role="toolbar"
        aria-label={t("review.search")}
        className="flex items-center gap-1.5 pr-3.5 pb-2"
      >
        <Input
          ref={searchRef}
          size="sm"
          lead={Search}
          clearable
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={t("review.search")}
          aria-label={t("review.search")}
          wrapperClassName="w-[240px] min-w-[140px] shrink"
        />
        {filters.map(([key, value]) =>
          key === "all" || value > 0 ? (
            <FilterPill
              key={key}
              active={!query.trim() && filter === key}
              onClick={() => {
                setQuery("");
                onFilter(key);
              }}
              label={t(`review.filter.${key}`)}
              count={value}
            />
          ) : null
        )}
      </div>
      <div className="bg-hover text-ink-2 text-tau-meta mr-3.5 flex items-center gap-2.5 rounded-[9px] px-2.5 py-1.5">
        <span className="tabular-nums" aria-live="polite">
          {selection}
        </span>
        {filter !== "skipped" && (
          <span className="ml-auto flex gap-3">
            <button
              type="button"
              className="text-accent-text hover:underline"
              onClick={() => {
                onSelected(new Set(plan.docs.map(doc => doc.key)));
                onTables(new Set(plan.tables.map(table => table.path)));
              }}
            >
              {t("review.selectAll")}
            </button>
            <button
              type="button"
              className="text-accent-text hover:underline"
              onClick={() => {
                onSelected(new Set());
                onTables(new Set());
              }}
            >
              {t("review.selectNone")}
            </button>
          </span>
        )}
      </div>
      <div
        ref={viewport}
        role="tree"
        aria-multiselectable
        aria-label={t("review.filter.all")}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-y-auto pt-1 pr-3.5 pb-3"
      >
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(item => (
            <div
              key={item.key}
              data-index={item.index}
              ref={virtualizer.measureElement}
              className="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${item.start}px)` }}
            >
              {renderRow(rows[item.index], item.index)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
