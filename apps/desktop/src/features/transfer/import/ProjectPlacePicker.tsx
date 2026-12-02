/**
 * 项目位置选择只读取目录元数据，正文不进入选择器；可见行按需展开并虚拟化。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, FileText, Folder, Search } from "lucide-react";
import { Input, Loading, cn } from "@tau/ui";
import { getProjectList, getProjectTree } from "@/commands/project";
import type { Project, ProjectTreeItem } from "@/types/project";
import { useImportText } from "./useImportText";

export interface ProjectPlace {
  projectId: number;
  projectTitle: string;
  parentItemId?: number;
  parentTitle?: string;
}

interface PlaceRow {
  project: Project;
  node?: ProjectTreeItem;
  depth: number;
}

interface LoadedTree {
  projectId: number;
  nodes: ReadonlyMap<number, ProjectTreeItem>;
  failed?: boolean;
}

const ROW_HEIGHT = 28;

export function ProjectPlacePicker({
  value,
  onChange,
}: {
  value?: ProjectPlace;
  onChange: (place: ProjectPlace) => void;
}) {
  const { t } = useImportText();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [tree, setTree] = useState<LoadedTree | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [focusIndex, setFocusIndex] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const pendingFocus = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    getProjectList()
      .then(list => alive && setProjects(list.filter(project => !project.archived)))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  const project = projects?.find(item => item.id === value?.projectId);
  useEffect(() => {
    if (!project) return;
    let alive = true;
    setTree(null);
    setExpanded(new Set());
    getProjectTree(project.id)
      .then(nodes => {
        if (alive)
          setTree({ projectId: project.id, nodes: new Map(nodes.map(node => [node.id, node])) });
      })
      .catch(() => {
        if (alive) setTree({ projectId: project.id, nodes: new Map(), failed: true });
      });
    return () => {
      alive = false;
    };
  }, [project]);

  const rows = useMemo(() => {
    const result: PlaceRow[] = [];
    const needle = query.trim().toLocaleLowerCase();
    for (const item of projects ?? []) {
      if (needle && !item.title.toLocaleLowerCase().includes(needle)) continue;
      result.push({ project: item, depth: 0 });
      if (item.id !== value?.projectId || tree?.projectId !== item.id || tree.failed) continue;
      const seen = new Set<number>();
      const stack = item.children.map(id => ({ id, depth: 1 })).reverse();
      while (stack.length) {
        const entry = stack.pop();
        if (!entry || seen.has(entry.id)) continue;
        const node = tree.nodes.get(entry.id);
        if (!node) continue;
        seen.add(entry.id);
        result.push({ project: item, node, depth: entry.depth });
        if (expanded.has(node.id)) {
          for (let index = node.children.length - 1; index >= 0; index--)
            stack.push({ id: node.children[index], depth: entry.depth + 1 });
        }
      }
    }
    return result;
  }, [projects, query, tree, value?.projectId, expanded]);

  const rowKey = useCallback(
    (index: number) => `${rows[index].project.id}:${rows[index].node?.id ?? "root"}`,
    [rows]
  );
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: rowKey,
    overscan: 6,
  });

  useEffect(() => {
    setFocusIndex(index => Math.max(0, Math.min(index, rows.length - 1)));
  }, [rows.length]);

  const toggle = (id: number, open: boolean) =>
    setExpanded(current => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });

  const pick = (row: PlaceRow) =>
    onChange({
      projectId: row.project.id,
      projectTitle: row.project.title,
      ...(row.node
        ? { parentItemId: row.node.id, parentTitle: row.node.title || `#${row.node.id}` }
        : {}),
    });

  const focus = (index: number) => {
    if (index < 0 || index >= rows.length) return;
    pendingFocus.current = index;
    setFocusIndex(index);
    virtualizer.scrollToIndex(index, { align: "auto" });
    const button = buttons.current.get(index);
    if (button) {
      pendingFocus.current = null;
      button.focus({ preventScroll: true });
    }
  };

  const keyDown = (event: KeyboardEvent, row: PlaceRow, index: number) => {
    if (event.key === "ArrowDown") focus(index + 1);
    else if (event.key === "ArrowUp") focus(index - 1);
    else if (event.key === "Home") focus(0);
    else if (event.key === "End") focus(rows.length - 1);
    else if (event.key === "ArrowRight") {
      if (!row.node) {
        if (value?.projectId !== row.project.id) pick(row);
        else focus(index + 1);
      } else if (row.node.children.length) {
        if (expanded.has(row.node.id)) focus(index + 1);
        else toggle(row.node.id, true);
      } else return;
    } else if (event.key === "ArrowLeft" && row.node) {
      if (row.node.children.length && expanded.has(row.node.id)) toggle(row.node.id, false);
      else {
        let parent = index - 1;
        while (parent >= 0 && rows[parent].depth >= row.depth) parent--;
        focus(parent);
      }
    } else return;
    event.preventDefault();
  };

  if (failed) return <p className="text-danger text-tau-meta">{t("dest.loadFailed")}</p>;
  if (!projects) return <Loading label="" minHeight="48px" />;
  if (!projects.length) return <p className="text-ink-3 text-tau-meta">{t("dest.noProjects")}</p>;

  const loading = !!project && tree?.projectId !== project.id;
  const treeFailed = tree?.projectId === project?.id && tree?.failed;
  return (
    <div className="flex min-h-0 flex-col gap-1">
      <Input
        size="sm"
        lead={Search}
        value={query}
        onChange={event => setQuery(event.target.value)}
        placeholder={t("dest.pickProject")}
        aria-label={t("dest.pickProject")}
      />
      <div
        ref={viewport}
        role="group"
        aria-label={t("dest.pickProject")}
        className="relative min-h-0 overflow-y-auto"
        style={{ height: Math.min(220, Math.max(ROW_HEIGHT, rows.length * ROW_HEIGHT)) }}
      >
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(item => {
            const row = rows[item.index];
            if (!row) return null;
            const open = row.node ? expanded.has(row.node.id) : value?.projectId === row.project.id;
            const hasChildren = row.node
              ? row.node.children.length > 0
              : row.project.children.length > 0;
            const active =
              value?.projectId === row.project.id && value?.parentItemId === row.node?.id;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                aria-expanded={hasChildren ? open : undefined}
                tabIndex={focusIndex === item.index ? 0 : -1}
                ref={button => {
                  if (!button) buttons.current.delete(item.index);
                  else {
                    buttons.current.set(item.index, button);
                    if (pendingFocus.current === item.index) {
                      pendingFocus.current = null;
                      button.focus({ preventScroll: true });
                    }
                  }
                }}
                onFocus={() => setFocusIndex(item.index)}
                onKeyDown={event => keyDown(event, row, item.index)}
                onClick={() => pick(row)}
                className={cn(
                  "text-tau-meta absolute inset-x-0 top-0 flex h-7 w-full items-center gap-1.5 rounded-[7px] pr-2 text-left outline-none",
                  "focus-visible:shadow-[var(--tau-focus-ring)]",
                  active ? "bg-selected text-ink-1" : "text-ink-2 hover:bg-hover hover:text-ink-1"
                )}
                style={{
                  paddingLeft: row.depth * 14 + 4,
                  transform: `translateY(${item.start}px)`,
                }}
              >
                <ChevronRight
                  aria-hidden
                  className={cn(
                    "text-ink-3 size-3 shrink-0 transition-transform",
                    open && "rotate-90",
                    !hasChildren && "invisible"
                  )}
                  strokeWidth={2}
                  onClick={event => {
                    if (!row.node) return;
                    event.stopPropagation();
                    toggle(row.node.id, !open);
                  }}
                />
                {row.node &&
                  (hasChildren ? (
                    <Folder className="text-ink-3 size-[13px] shrink-0" strokeWidth={1.75} />
                  ) : (
                    <FileText className="text-ink-3 size-[13px] shrink-0" strokeWidth={1.75} />
                  ))}
                <span className="truncate">
                  {row.node ? row.node.title || `#${row.node.id}` : row.project.title}
                </span>
                {active && !row.node && (
                  <span className="text-ink-3 ml-auto shrink-0">{t("dest.projectRoot")}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      {loading && <Loading label="" minHeight="28px" />}
      {treeFailed && (
        <p className="text-danger text-tau-meta" role="alert">
          {t("dest.loadFailed")}
        </p>
      )}
    </div>
  );
}
