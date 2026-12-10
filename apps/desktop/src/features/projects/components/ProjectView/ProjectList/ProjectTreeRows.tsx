import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { useMemoizedFn } from "ahooks";
import type { ProjectItem, Whiteboard } from "@/types";
import type { ProjectTreeData } from "@/utils/projectTree";
import {
  openEntryKey,
  readPersistedOpen,
  useProjectTreeExpandedStore,
} from "@/features/projects/projectTreeExpandedStore";
import { ProjectReviewContext, ProjectReviewSlot } from "../../../review/ProjectReviewContext";
import ProjectItemRow from "./ProjectItem";
import {
  visibleProjectTreeRows,
  retainPinnedProjectTreeRows,
  type VisibleProjectTreeRow,
} from "./visibleProjectTree";
import { useAnimatedProjectTreeRows } from "./useAnimatedProjectTreeRows";
import { useProjectTreeRowItems } from "./useProjectTreeRowItems";
import { projectNodeSelectionKey } from "./projectBatchModel";
import { useProjectsI18n } from "@/features/projects/i18n";
import { projectTagNodeIds } from "./projectTags";

export interface ProjectTreeSelection {
  selecting: boolean;
  rootNodeIds: ReadonlySet<string>;
  inheritedNodeIds: ReadonlySet<string>;
  descendantCounts: ReadonlyMap<string, number>;
  onToggle(nodeId: string, shiftKey: boolean): void;
  onStartMultiSelect(nodeId: string): void;
}

interface ProjectTreeRowsProps {
  projectId: number;
  databaseName: string;
  treeData: ProjectTreeData;
  tagFilter?: string | null;
  activeItemId?: number;
  activeAncestorIds?: ReadonlySet<number>;
  whiteboards: Whiteboard[];
  onProjectItemChange: (item: ProjectItem) => void;
  onOpenItem: (id: number) => void;
  onLinkDocument?: (parentProjectItemId: number) => void;
  refreshProject: () => void;
  metadataError?: boolean;
  selection?: ProjectTreeSelection;
  visibleSelectionKeysRef?: MutableRefObject<string[]>;
}

export const ProjectTreeRows = memo(function ProjectTreeRows({
  projectId,
  databaseName,
  treeData,
  tagFilter = null,
  activeItemId,
  activeAncestorIds,
  whiteboards,
  onProjectItemChange,
  onOpenItem,
  onLinkDocument,
  refreshProject,
  metadataError,
  selection,
  visibleSelectionKeysRef,
}: ProjectTreeRowsProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const { t } = useProjectsI18n();
  const includedNodeIds = useMemo(
    () => (tagFilter === null ? undefined : projectTagNodeIds(treeData, tagFilter)),
    [treeData, tagFilter]
  );
  const [filterExpansion, setFilterExpansion] = useState({
    tag: tagFilter,
    collapsed: new Set<string>(),
  });
  const filteredCollapsed = useMemo(
    () => (filterExpansion.tag === tagFilter ? filterExpansion.collapsed : new Set<string>()),
    [filterExpansion, tagFilter]
  );
  useEffect(() => {
    setFilterExpansion({ tag: tagFilter, collapsed: new Set() });
  }, [tagFilter]);
  const setFilteredOpen = useMemoizedFn((mountKey: string, open: boolean) => {
    setFilterExpansion(current => {
      const collapsed = new Set(current.tag === tagFilter ? current.collapsed : []);
      if (open) collapsed.delete(mountKey);
      else collapsed.add(mountKey);
      return { tag: tagFilter, collapsed };
    });
  });
  const branchKeys = useMemo(
    () =>
      [...treeData.itemMap.values()]
        .filter(item => item.children.length)
        .map(item => openEntryKey(databaseName, item.id)),
    [treeData.itemMap, databaseName]
  );
  const expandedBranches = useProjectTreeExpandedStore(state =>
    branchKeys
      .map(key => (state.open[key] === undefined ? "?" : state.open[key] ? "1" : "0"))
      .join("")
  );
  const persisted = useRef({ databaseName, values: new Map<number, boolean | undefined>() });
  if (persisted.current.databaseName !== databaseName)
    persisted.current = { databaseName, values: new Map() };
  const review = useContext(ProjectReviewContext);
  const desired = useMemo(
    () =>
      visibleProjectTreeRows(
        treeData,
        node => {
          if (includedNodeIds) return !filteredCollapsed.has(node.mountKey);
          if (!persisted.current.values.has(node.item.id))
            persisted.current.values.set(
              node.item.id,
              readPersistedOpen(databaseName, node.item.id)
            );
          return (
            useProjectTreeExpandedStore.getState().open[openEntryKey(databaseName, node.item.id)] ??
            persisted.current.values.get(node.item.id) ??
            node.path.length === 1
          );
        },
        id => Boolean(review?.marksUnder(id).length),
        includedNodeIds
      ),
    [treeData, expandedBranches, databaseName, review, includedNodeIds, filteredCollapsed]
  );
  const elements = useRef(new Map<string, HTMLElement>());
  const animation = useAnimatedProjectTreeRows(desired, elements, viewport);
  const [pinned, setPinned] = useState<ReadonlySet<string>>(new Set());
  const retainedRows = useRef<ReadonlyMap<string, VisibleProjectTreeRow>>(new Map());
  const effectivePins = useMemo(() => {
    if (!review?.current) return pinned;
    const row = [...desired, ...retainedRows.current.values()].find(
      row =>
        row.kind === "review" &&
        review.marksUnder(row.node.item.id).some(mark => mark.id === review.current)
    );
    return row ? new Set([...pinned, row.key]) : pinned;
  }, [pinned, review, desired]);
  const desiredByKey = useMemo(() => new Map(desired.map(row => [row.key, row])), [desired]);
  const retention = useMemo(() => {
    const next = retainPinnedProjectTreeRows(
      retainedRows.current,
      animation.rows,
      desiredByKey,
      effectivePins,
      treeData.nodeMap
    );
    retainedRows.current = next.retained;
    return next;
  }, [animation.rows, desiredByKey, effectivePins, treeData.nodeMap]);
  const rows = retention.rows;
  useEffect(() => {
    if (!visibleSelectionKeysRef) return;
    visibleSelectionKeysRef.current = desired.flatMap(row =>
      row.kind === "item" ? [projectNodeSelectionKey(row.node)] : []
    );
  }, [desired, visibleSelectionKeysRef]);
  const getActiveItemId = useMemoizedFn(() => activeItemId);
  const onInteractionChange = useMemoizedFn((key: string, active: boolean) => {
    setPinned(previous => {
      if (previous.has(key) === active) return previous;
      const next = new Set(previous);
      if (active) next.add(key);
      else next.delete(key);
      return next;
    });
  });
  const indexes = useMemo(() => new Map(rows.map((row, index) => [row.key, index])), [rows]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    getItemKey: useCallback((index: number) => rows[index].key, [rows]),
    estimateSize: useCallback((index: number) => (rows[index].kind === "review" ? 32 : 34), [rows]),
    overscan: 8,
    rangeExtractor: useCallback(
      range =>
        [
          ...new Set([
            ...defaultRangeExtractor(range),
            ...[...effectivePins].flatMap(key => {
              const index = indexes.get(key);
              return index === undefined ? [] : [index];
            }),
            ...[...animation.leaving].flatMap(key => {
              const index = indexes.get(key);
              return index === undefined ? [] : [index];
            }),
          ]),
        ].sort((a, b) => a - b),
      [indexes, effectivePins, animation.leaving]
    ),
  });
  const reveal = useRef<number | undefined>(undefined);
  const virtualRows = virtualizer.getVirtualItems();
  const rowItems = useProjectTreeRowItems(
    databaseName,
    projectId,
    virtualRows.flatMap(row => (rows[row.index].kind === "item" ? [rows[row.index].node.item] : []))
  );
  useEffect(() => {
    if (activeItemId == null || reveal.current === activeItemId) return;
    const index = rows.findIndex(row => row.kind === "item" && row.node.item.id === activeItemId);
    if (index < 0) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      reveal.current = activeItemId;
      virtualizer.scrollToIndex(index, { align: "auto" });
    });
    return () => {
      cancelled = true;
    };
  }, [activeItemId, rows, virtualizer]);

  return (
    <div
      ref={viewport}
      className="group/tree min-h-0 flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      role="tree"
    >
      {rowItems.error && !metadataError ? (
        <button type="button" onClick={rowItems.retry}>
          {t("tree.loadFailed")} · {t("tree.retry")}
        </button>
      ) : null}
      {tagFilter !== null && desired.length === 0 && !metadataError && (
        <p className="text-tau-meta text-ink-3 px-2 py-4">{t("tagFilter.noDocuments")}</p>
      )}
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualRows.map(virtualRow => {
          const row = rows[virtualRow.index];
          const node = row.node;
          return (
            <div
              key={`${databaseName}:${projectId}:${row.key}:${node.item.createTime}:${node.item.contentId}`}
              ref={element => {
                if (element) elements.current.set(row.key, element);
                else elements.current.delete(row.key);
                virtualizer.measureElement(element);
              }}
              data-index={virtualRow.index}
              data-project-tree-row={row.key}
              aria-hidden={retention.hidden.has(row.key) || undefined}
              inert={retention.hidden.has(row.key)}
              className="absolute inset-x-0 top-0"
              style={{
                transform: `translateY(${virtualRow.start}px)`,
                height: animation.entering.has(row.key) ? virtualRow.size : undefined,
              }}
            >
              <div
                className="grid grid-cols-1 overflow-hidden transition-[grid-template-rows] motion-reduce:transition-none"
                style={{
                  gridTemplateRows:
                    animation.collapsed(row.key) || retention.hidden.has(row.key) ? "0fr" : "1fr",
                  transitionDuration: `${animation.durationMs}ms`,
                }}
                onTransitionEnd={event => {
                  if (event.target === event.currentTarget) animation.finish(row.key);
                }}
              >
                <div className="min-h-0">
                  <div className="relative pb-[3px]">
                    {row.ancestors.map((id, depth) => {
                      const next = rows[virtualRow.index + 1];
                      const continues =
                        next &&
                        next.node.path.length > depth + 1 &&
                        node.path
                          .slice(0, depth + 1)
                          .every((value, index) => next.node.path[index] === value);
                      const color = activeAncestorIds?.has(id)
                        ? "bg-accent/40"
                        : depth === 0
                          ? "bg-accent/20"
                          : depth === 1
                            ? "bg-accent/10"
                            : "bg-line-1 group-hover/tree:bg-ink-3/25";
                      return (
                        <span
                          key={depth}
                          aria-hidden
                          className={`pointer-events-none absolute top-0 w-px transition-colors ${color}`}
                          style={{ left: depth * 12 + 8, bottom: continues ? -2 : 6 }}
                        />
                      );
                    })}
                    {row.kind === "review" ? (
                      <div style={{ paddingLeft: row.ancestors.length * 12 }}>
                        <ProjectReviewSlot itemId={node.item.id} />
                      </div>
                    ) : rowItems.items.get(node.item.id)?.contentId === node.item.contentId &&
                      rowItems.items.get(node.item.id)?.createTime === node.item.createTime ? (
                      <ProjectItemRow
                        projectId={projectId}
                        databaseName={databaseName}
                        projectItem={rowItems.items.get(node.item.id)!}
                        metadata={node.item}
                        mountKey={row.key}
                        selectionKey={projectNodeSelectionKey(node)}
                        projectItemId={node.item.id}
                        parentProjectItemId={node.parentId}
                        isRoot={node.isRoot}
                        path={node.path}
                        parentChildren={node.parentChildren}
                        expanded={
                          includedNodeIds ? !filteredCollapsed.has(node.mountKey) : undefined
                        }
                        hasVisibleChildren={
                          includedNodeIds
                            ? node.children.some(child => includedNodeIds.has(child.nodeId))
                            : undefined
                        }
                        onExpandedChange={
                          includedNodeIds ? open => setFilteredOpen(node.mountKey, open) : undefined
                        }
                        isActive={node.item.id === activeItemId}
                        onProjectItemChange={onProjectItemChange}
                        onOpenItem={onOpenItem}
                        onLinkDocument={onLinkDocument}
                        whiteboards={whiteboards}
                        refreshProject={refreshProject}
                        onInteractionChange={onInteractionChange}
                        getActiveItemId={getActiveItemId}
                        selecting={selection?.selecting}
                        isRootSelected={selection?.rootNodeIds.has(node.nodeId)}
                        isInherited={selection?.inheritedNodeIds.has(node.nodeId)}
                        descendantCount={selection?.descendantCounts.get(node.nodeId)}
                        onToggleSelect={selection?.onToggle}
                        onStartMultiSelect={selection?.onStartMultiSelect}
                      />
                    ) : (
                      <div
                        aria-busy="true"
                        className="text-ink-2 flex min-h-[32px] items-center text-[13px]"
                        style={{ paddingLeft: row.ancestors.length * 12 + 25 }}
                      >
                        {node.item.title}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
