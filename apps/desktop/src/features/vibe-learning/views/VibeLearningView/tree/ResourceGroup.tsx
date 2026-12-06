import {
  notebookCount,
  notebookNumber,
  notebookTranslator,
  type NotebookMessageKey,
  useNotebookI18n,
} from "@/features/vibe-learning/i18n";
/**
 * 目录「资料」组：拖拽排序、处理状态、重新处理 / 索引、重命名、删除、对话范围勾选。
 * 点行交给页面决定打开方式（阅读区或系统默认程序）。
 */

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  Clapperboard,
  FileText,
  FolderOpen,
  Globe,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Plus,
  RotateCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useMemoizedFn } from "ahooks";
import { useDrag, useDrop } from "react-dnd";
import { ConfirmDialog, IconButton, Menu, Tooltip, cn, toast } from "@tau/ui";

import { isElectron } from "@/electron";
import type { VLResource, VLResourceCardSummary, VLResourceStatus } from "@/types/vibe-learning";
import { useResourcesStatus, statusConfig } from "@/hooks/useVibeLearningStatus";
import {
  updateVLResource,
  deleteVLResourceComplete,
  addVLIndexTask,
  reorderVLResources,
} from "@/commands/vibe-learning";
import EditTitleModal, { type EditTitleResult } from "@/components/EditTitleModal";
import { TreeActionRow, TreeGroupHeader, TreeRow } from "./TreeRow";
import { IndexUpgradeDialog } from "./IndexUpgradeDialog";
import {
  computeUpgradeCounts,
  getUpgradeGapSignature,
  isUpgradePhaseActive,
  type UpgradeMode,
} from "./upgradeCounts";
import { useIndexUpgrade } from "./useIndexUpgrade";
import { isDocument, openResourceExternally, resourceIcon } from "../resourceKinds";
import type { AddResourceTab } from "../AddResourceModal";
import type { NotebookChatScope } from "../useNotebookChatScope";
const t = notebookTranslator.t;

const ADD_SOURCES: { tab: AddResourceTab; icon: typeof FileText; label: NotebookMessageKey }[] = [
  { tab: "file", icon: FileText, label: "resource.addFile" },
  ...(isElectron
    ? [{ tab: "pdf" as const, icon: BookOpen, label: "resource.addPdfLibrary" as const }]
    : []),
  { tab: "url", icon: Globe, label: "resource.addWeb" },
  { tab: "video", icon: Clapperboard, label: "resource.addVideo" },
  { tab: "note", icon: NotebookPen, label: "resource.addNote" },
];

type DropPlace = "before" | "after";
type DragItem = { id: number };

const sameOrder = (a: number[], b: number[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

function moveInOrder(list: VLResource[], dragId: number, hoverId: number, place: DropPlace) {
  const from = list.findIndex(r => r.id === dragId);
  const to = list.findIndex(r => r.id === hoverId);
  if (from < 0 || to < 0 || from === to) return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  const insert = place === "before" ? to : to + 1;
  next.splice(insert > from ? insert - 1 : insert, 0, moved);
  return sameOrder(
    next.map(r => r.id),
    list.map(r => r.id)
  )
    ? list
    : next;
}

const splitName = (fileName: string) => {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return { base: fileName, ext: "" };
  return { base: fileName.slice(0, dot), ext: fileName.slice(dot) };
};

/** 状态标记：完成不标；处理中 accent + 进度，失败 danger，待处理 / 需重建等 warn */
function StatusFlag({
  status,
  percent,
  error,
}: {
  status: VLResourceStatus;
  percent: number | null;
  error?: string;
}) {
  useNotebookI18n();
  if (status === "completed") return null;
  const config = statusConfig[status];
  if (config.spin)
    return (
      <span className="text-accent-text">
        {t(`status.${status}` as NotebookMessageKey)}
        {percent !== null && ` ${percent}%`}
      </span>
    );
  if (status === "failed")
    return (
      <Tooltip content={error || t("resource.processingFailed")}>
        <span className="text-danger">{t("common.failed")}</span>
      </Tooltip>
    );
  if (status === "pending")
    return <span className="text-ink-3">{t(`status.${status}` as NotebookMessageKey)}</span>;
  return <span className="text-warn">{t(`status.${status}` as NotebookMessageKey)}</span>;
}

interface ResourceRowProps {
  resource: VLResource;
  card?: VLResourceCardSummary;
  status: VLResourceStatus;
  percent: number | null;
  error?: string;
  active: boolean;
  scopeReady: boolean;
  scopeChecked: boolean;
  showCheckboxAlways: boolean;
  onToggleScope?: () => void;
  onMove: (dragId: number, hoverId: number, place: DropPlace) => void;
  onCommitOrder: () => void;
  onCancelOrder: () => void;
  onOpen: (resource: VLResource, status: VLResourceStatus) => void;
  onReprocess: (resource: VLResource, indexOnly: boolean) => void;
  onRename: (resource: VLResource) => void;
  onDelete: (resource: VLResource) => void;
}

function ResourceRow(props: ResourceRowProps) {
  useNotebookI18n();
  const {
    resource,
    card,
    status,
    percent,
    active,
    scopeReady,
    scopeChecked,
    showCheckboxAlways,
    onToggleScope,
    onMove,
    onCommitOrder,
    onCancelOrder,
  } = props;
  const rowRef = useRef<HTMLDivElement>(null);

  const [{ isDragging }, drag] = useDrag(
    () => ({
      type: "VL_RESOURCE",
      item: { id: resource.id } as DragItem,
      end: (_item, monitor) => (monitor.didDrop() ? onCommitOrder() : onCancelOrder()),
      collect: monitor => ({ isDragging: monitor.isDragging() }),
    }),
    [resource.id, onCancelOrder, onCommitOrder]
  );
  const [, drop] = useDrop<DragItem, { dropped: true }, unknown>({
    accept: "VL_RESOURCE",
    hover: (item, monitor) => {
      if (item.id === resource.id || !rowRef.current) return;
      const rect = rowRef.current.getBoundingClientRect();
      const offset = monitor.getClientOffset();
      if (!offset) return;
      onMove(item.id, resource.id, offset.y - rect.top < rect.height / 2 ? "before" : "after");
    },
    drop: () => ({ dropped: true }),
  });
  drag(drop(rowRef));

  const Icon = resourceIcon(resource);
  const busy = statusConfig[status].spin;
  const excluded = scopeReady && !scopeChecked;
  const revealCheck = showCheckboxAlways || excluded;

  // 固定 18px 行首槽：全选常态显示类型图标，悬停或进入部分勾选态原位切换为勾选框
  const leadingIcon =
    scopeReady && onToggleScope ? (
      <span className="relative grid size-[18px] place-items-center">
        <Icon
          className={cn(
            "size-[15px] transition-opacity duration-120",
            revealCheck ? "opacity-0" : "group-hover:opacity-0"
          )}
          strokeWidth={1.75}
        />
        <button
          type="button"
          role="checkbox"
          aria-checked={scopeChecked}
          aria-label={scopeChecked ? t("scope.exclude") : t("scope.include")}
          title={scopeChecked ? t("scope.exclude") : t("scope.include")}
          onClick={event => {
            event.stopPropagation();
            onToggleScope();
          }}
          className={cn(
            "absolute inset-0 m-auto grid size-[15px] cursor-pointer place-items-center rounded-[4px] border-[1.5px] transition-[opacity,background-color,border-color] duration-120 outline-none focus-visible:opacity-100 focus-visible:shadow-[var(--tau-focus-ring)]",
            scopeChecked
              ? "border-accent bg-accent text-ink-inverse"
              : "border-ink-3 hover:border-accent bg-transparent",
            revealCheck
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"
          )}
        >
          {scopeChecked && <Check className="size-[11px]" strokeWidth={2.6} />}
        </button>
      </span>
    ) : (
      <span className="grid size-[18px] place-items-center">
        <Icon className="size-[15px]" strokeWidth={1.75} />
      </span>
    );

  const summary = card?.summary?.trim();
  const keywords = (card?.keywords ?? []).filter(k => k.trim().length > 0).slice(0, 4);
  const scaleText =
    typeof card?.totalChars === "number" && card.totalChars > 0
      ? card.totalChars >= 1000
        ? t("brief.charsK", { count: (card.totalChars / 1000).toFixed(1) })
        : t("brief.chars", { count: notebookNumber(card.totalChars) })
      : undefined;
  const cardTooltip =
    summary || keywords.length > 0 ? (
      <span className="block max-w-[260px] [overflow-wrap:anywhere]">
        <span className="mb-0.5 flex items-baseline justify-between gap-2 font-medium">
          <span className="truncate">{resource.name}</span>
          {scaleText && (
            <span className="shrink-0 text-[11px] tabular-nums opacity-70">{scaleText}</span>
          )}
        </span>
        {summary && <span className="line-clamp-3 block opacity-85">{summary}</span>}
        {keywords.length > 0 && (
          <span className="mt-1 flex flex-wrap gap-1 opacity-75">
            {keywords.map(keyword => (
              <span key={keyword} className="max-w-full text-[11px]">
                #{keyword}
              </span>
            ))}
          </span>
        )}
      </span>
    ) : undefined;

  return (
    <TreeRow
      ref={rowRef}
      icon={leadingIcon}
      title={resource.name}
      tooltip={cardTooltip}
      active={active}
      className={cn(isDragging && "opacity-40", excluded && !active && "text-ink-3 opacity-70")}
      flag={<StatusFlag status={status} percent={percent} error={props.error} />}
      onClick={() => props.onOpen(resource, status)}
      menu={
        <>
          {!busy && (
            <Menu.Item
              icon={<RotateCw className="size-4" strokeWidth={1.75} />}
              onSelect={() => props.onReprocess(resource, status === "completed")}
            >
              {status === "completed" &&
              resource.sourceType !== "note" &&
              resource.sourceType !== "material"
                ? t("resource.reindex")
                : t("resource.reprocess")}
            </Menu.Item>
          )}
          {isDocument(resource) && (
            <Menu.Item
              icon={<FolderOpen className="size-4" strokeWidth={1.75} />}
              onSelect={() => void openResourceExternally(resource)}
            >
              {t("resource.openDefault")}
            </Menu.Item>
          )}
          <Menu.Item
            icon={<Pencil className="size-4" strokeWidth={1.75} />}
            onSelect={() => props.onRename(resource)}
          >
            {t("resource.rename")}
          </Menu.Item>
          <Menu.Separator />
          <Menu.Item
            danger
            icon={<Trash2 className="size-4" strokeWidth={1.75} />}
            onSelect={() => props.onDelete(resource)}
          >
            {t("common.delete")}
          </Menu.Item>
        </>
      }
    />
  );
}

export interface ResourceGroupRef {
  openUpgrade: (mode?: UpgradeMode) => void;
}

interface ResourceGroupProps {
  projectId: number;
  mainDbName: string;
  resources: VLResource[];
  cardMap?: Map<number, VLResourceCardSummary>;
  activeResourceId: number | null;
  scope?: NotebookChatScope;
  onOpen: (resource: VLResource, status: VLResourceStatus) => void;
  onAdd: (tab?: AddResourceTab) => void;
  onOpenSearch?: () => void;
  onResourcesChange: () => void | Promise<void>;
  /** 资源被删除（阅读区若正打开它要关掉） */
  onDeleted: (resourceId: number) => void;
}

export const ResourceGroup = forwardRef<ResourceGroupRef, ResourceGroupProps>(
  function ResourceGroup(props, ref) {
    useNotebookI18n();
    const {
      projectId,
      mainDbName,
      resources,
      cardMap,
      activeResourceId,
      scope,
      onResourcesChange,
    } = props;
    const [open, setOpen] = useState(true);
    const [ordered, setOrdered] = useState(resources);
    const [renaming, setRenaming] = useState<VLResource | null>(null);
    const [deleting, setDeleting] = useState<VLResource | null>(null);
    const [upgradeOpen, setUpgradeOpen] = useState(false);
    const [upgradeInitialMode, setUpgradeInitialMode] = useState<UpgradeMode>("missing");
    const {
      status: upgradeStatus,
      statusError,
      refreshStatus: refreshUpgradeStatus,
      onBatchStarted,
      stop: handleStopUpgradeFromTree,
    } = useIndexUpgrade(mainDbName, projectId, resources);
    const dismissStorageKey = `vibe-learning-upgrade-dismissed-${mainDbName.replace(/\.db$/, "")}-${projectId}`;
    const [dismissedSig, setDismissedSig] = useState<string>(() => {
      try {
        return localStorage.getItem(dismissStorageKey) ?? "";
      } catch {
        return "";
      }
    });

    useEffect(() => {
      try {
        setDismissedSig(localStorage.getItem(dismissStorageKey) ?? "");
      } catch {
        setDismissedSig("");
      }
    }, [dismissStorageKey]);

    const upgradeCounts = computeUpgradeCounts(upgradeStatus);
    const upgradeGapSig = getUpgradeGapSignature(upgradeStatus);
    const activeUpgradeItems = upgradeStatus?.batch?.resources ?? [];
    const upgradeRunning = activeUpgradeItems.some(item => isUpgradePhaseActive(item.phase));

    const openUpgradeDialog = useMemoizedFn((nextMode: UpgradeMode = "missing") => {
      setUpgradeInitialMode(nextMode);
      setUpgradeOpen(true);
    });

    useImperativeHandle(
      ref,
      () => ({
        openUpgrade: mode => openUpgradeDialog(mode ?? "missing"),
      }),
      [openUpgradeDialog]
    );

    const dismissUpgradeBanner = () => {
      setDismissedSig(upgradeGapSig);
      try {
        localStorage.setItem(dismissStorageKey, upgradeGapSig);
      } catch {
        // 忽略存储受限错误
      }
    };

    const sourceRef = useRef(resources);
    const orderedRef = useRef(resources);
    const persistedRef = useRef(resources.map(r => r.id));
    const pendingRef = useRef<number[] | null>(null);
    const persistingRef = useRef(false);

    useEffect(() => {
      sourceRef.current = resources;
      orderedRef.current = resources;
      persistedRef.current = resources.map(r => r.id);
      setOrdered(resources);
    }, [resources]);

    const {
      getStatus,
      getProgress,
      getFailure,
      refresh: refreshStatus,
    } = useResourcesStatus(resources, mainDbName, {
      projectId,
      onResourceUpdate: onResourcesChange,
    });

    const percentOf = (id: number) => {
      const p = getProgress(id);
      if (!p || p.total <= 0) return null;
      return Math.max(0, Math.min(100, Math.floor(((p.completed + p.failed) / p.total) * 100)));
    };

    const handleReprocess = useMemoizedFn(async (resource: VLResource, indexOnly: boolean) => {
      const status = getStatus(resource.id);
      // 笔记与摘录类资料的 Markdown 来自数据库实时内容，重处理必须走 full 重新导出再索引。
      const forceFull = resource.sourceType === "note" || resource.sourceType === "material";
      const useIndexOnly = !forceFull && (indexOnly || status === "need_index");
      try {
        const result = await addVLIndexTask({
          resourceId: resource.id,
          projectId,
          mainDbName,
          originalPath: resource.originalPath,
          resourceName: resource.name,
          markdownPath: resource.markdownPath || undefined,
          type: useIndexOnly ? "index_only" : "full",
        });
        if (!result.accepted && result.reason === "already_running") {
          toast.info(t("resource.busy"));
          return;
        }
        toast.success(useIndexOnly ? t("resource.indexQueued") : t("resource.processQueued"));
        refreshStatus();
      } catch (error) {
        console.error("Reprocess failed:", error);
        toast.error(t("resource.queueFailed"));
      }
    });

    const handleDelete = useMemoizedFn(async (resource: VLResource) => {
      try {
        await deleteVLResourceComplete({
          resourceId: resource.id,
          projectId,
          mainDbName,
          markdownPath: resource.markdownPath || undefined,
        });
        toast.success(t("resource.deleted"));
        props.onDeleted(resource.id);
        onResourcesChange();
      } catch (error) {
        console.error("Delete failed:", error);
        toast.error(t("common.deleteFailed"));
      }
    });

    const handleRename = useMemoizedFn(async (result: EditTitleResult) => {
      const target = renaming;
      setRenaming(null);
      if (!target) return;
      const base = result.title.trim();
      if (!base) {
        toast.warning(t("resource.emptyName"));
        return;
      }
      const name = base + splitName(target.name).ext;
      if (name === target.name) return;
      try {
        await updateVLResource({ id: target.id, name });
        onResourcesChange();
      } catch (error) {
        console.error("Rename failed:", error);
        toast.error(t("resource.renameFailed"));
      }
    });

    const flushOrder = useMemoizedFn(async () => {
      if (persistingRef.current || !pendingRef.current) return;
      const next = pendingRef.current;
      pendingRef.current = null;
      if (sameOrder(next, persistedRef.current)) return;
      persistingRef.current = true;
      try {
        await reorderVLResources(projectId, next);
        persistedRef.current = next;
        await Promise.resolve(onResourcesChange());
      } catch (error) {
        console.error("Failed to reorder resources:", error);
        orderedRef.current = sourceRef.current;
        setOrdered(sourceRef.current);
        toast.error(t("resource.orderFailed"));
      } finally {
        persistingRef.current = false;
        if (pendingRef.current) void flushOrder();
      }
    });

    const handleMove = useMemoizedFn((dragId: number, hoverId: number, place: DropPlace) => {
      const next = moveInOrder(orderedRef.current, dragId, hoverId, place);
      if (next === orderedRef.current) return;
      orderedRef.current = next;
      setOrdered(next);
    });

    const handleCommitOrder = useMemoizedFn(() => {
      const next = orderedRef.current.map(r => r.id);
      if (sameOrder(next, persistedRef.current)) return;
      pendingRef.current = next;
      void flushOrder();
    });

    const handleCancelOrder = useMemoizedFn(() => {
      orderedRef.current = sourceRef.current;
      setOrdered(sourceRef.current);
    });

    return (
      <section>
        <TreeGroupHeader
          title={t("list.metric")}
          count={ordered.length}
          countLabel={
            scope?.isScoped
              ? `${scope.selectedResources.length}/${scope.readyResources.length}`
              : undefined
          }
          countAccent={Boolean(scope?.isScoped)}
          open={open}
          onToggle={() => setOpen(v => !v)}
          action={
            <div className="flex items-center gap-0.5">
              {scope?.isScoped && (
                <button
                  type="button"
                  onClick={scope.selectAll}
                  className="text-tau-micro text-accent-text hover:bg-accent-soft cursor-pointer rounded-[5px] px-1.5 py-0.5 font-medium transition-colors"
                >
                  {t("scope.selectAll")}
                </button>
              )}
              {ordered.length > 0 && props.onOpenSearch && (
                <Tooltip content={t("search.triggerTooltip")} placement="bottom">
                  <IconButton
                    className="size-[24px]"
                    aria-label={t("search.dialogTitle")}
                    onClick={props.onOpenSearch}
                  >
                    <Search className="size-[14px]" strokeWidth={1.75} />
                  </IconButton>
                </Tooltip>
              )}
              {ordered.length > 0 && (
                <Menu
                  trigger={
                    <Tooltip content={t("upgrade.menuTrigger")} placement="bottom">
                      <IconButton
                        className="relative size-[24px]"
                        aria-label={t("upgrade.menuTrigger")}
                      >
                        <MoreHorizontal className="size-[15px]" strokeWidth={1.75} />
                        {upgradeCounts.needAny.length > 0 && !upgradeRunning && (
                          <span className="bg-accent absolute top-1 right-1 size-[5px] rounded-full" />
                        )}
                      </IconButton>
                    </Tooltip>
                  }
                >
                  <Menu.Item
                    icon={<Sparkles className="size-4" strokeWidth={1.75} />}
                    onSelect={() =>
                      openUpgradeDialog(upgradeCounts.needAny.length > 0 ? "missing" : "all")
                    }
                  >
                    {t("upgrade.menuTitle")}
                  </Menu.Item>
                  <Menu.Item
                    icon={<FileText className="size-4" strokeWidth={1.75} />}
                    disabled={upgradeCounts.missingCards.length === 0 || !upgradeStatus?.cardModel}
                    onSelect={() => openUpgradeDialog("cards-only")}
                  >
                    {t("upgrade.menuCardsOnly")}
                  </Menu.Item>
                </Menu>
              )}
              <Tooltip content={t("resource.addTitle")} placement="bottom">
                <IconButton
                  className="size-[24px]"
                  aria-label={t("resource.addTitle")}
                  onClick={() => props.onAdd()}
                >
                  <Plus className="size-[15px]" strokeWidth={1.75} />
                </IconButton>
              </Tooltip>
            </div>
          }
        />
        {open &&
          (ordered.length === 0 ? (
            /* 空态把添加弹窗的来源摊成行，点哪行就落在哪个页签 */
            <div className="flex flex-col gap-px">
              {ADD_SOURCES.map(source => (
                <TreeActionRow
                  key={source.tab}
                  icon={<source.icon className="size-[15px]" strokeWidth={1.75} />}
                  label={t(source.label)}
                  onClick={() => props.onAdd(source.tab)}
                />
              ))}
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-px">
                {ordered.map(resource => (
                  <ResourceRow
                    key={resource.id}
                    resource={resource}
                    card={cardMap?.get(resource.id)}
                    status={getStatus(resource.id)}
                    percent={percentOf(resource.id)}
                    error={getFailure(resource.id)?.error}
                    active={resource.id === activeResourceId}
                    scopeReady={scope ? scope.isReady(resource) : false}
                    scopeChecked={scope ? scope.isSelected(resource.id) : true}
                    showCheckboxAlways={Boolean(scope?.isScoped)}
                    onToggleScope={scope ? () => scope.toggle(resource.id) : undefined}
                    onMove={handleMove}
                    onCommitOrder={handleCommitOrder}
                    onCancelOrder={handleCancelOrder}
                    onOpen={props.onOpen}
                    onReprocess={handleReprocess}
                    onRename={setRenaming}
                    onDelete={setDeleting}
                  />
                ))}
              </div>
              {upgradeRunning ? (
                <div className="bg-accent-soft/45 border-accent/25 mt-1.5 flex flex-col gap-1.5 rounded-[8px] border px-2 py-1.5 text-[11px]">
                  <div className="text-accent-text flex items-center justify-between gap-2 font-medium">
                    <span className="truncate">{t("upgrade.runningTitle")}</span>
                    <span className="shrink-0 tabular-nums">
                      {activeUpgradeItems.filter(item => !isUpgradePhaseActive(item.phase)).length}/
                      {activeUpgradeItems.length}
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={t("upgrade.runningTitle")}
                    aria-valuemin={0}
                    aria-valuemax={activeUpgradeItems.length}
                    aria-valuenow={
                      activeUpgradeItems.filter(item => !isUpgradePhaseActive(item.phase)).length
                    }
                    className="bg-accent-soft h-1 overflow-hidden rounded-full"
                  >
                    <div
                      className="bg-accent h-full rounded-full transition-all duration-200"
                      style={{
                        width: `${Math.round(
                          (activeUpgradeItems.filter(item => !isUpgradePhaseActive(item.phase))
                            .length /
                            Math.max(1, activeUpgradeItems.length)) *
                            100
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="text-ink-2 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openUpgradeDialog("missing")}
                      className="hover:text-ink-1 cursor-pointer truncate underline underline-offset-2"
                    >
                      {t("upgrade.detailToggle", { amount: activeUpgradeItems.length })}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleStopUpgradeFromTree()}
                      className="hover:text-danger shrink-0 cursor-pointer font-medium"
                    >
                      {t("upgrade.runningStop")}
                    </button>
                  </div>
                </div>
              ) : (
                upgradeCounts.needAny.length > 0 &&
                dismissedSig !== upgradeGapSig && (
                  <div className="border-line-1 bg-hover/40 text-ink-2 mt-1.5 flex items-center justify-between gap-1.5 rounded-[8px] border px-2 py-1.5 text-[11px]">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Sparkles className="text-accent-text size-3 shrink-0" strokeWidth={1.75} />
                      <span className="truncate">
                        {upgradeCounts.legacyIndex.length > 0
                          ? t("upgrade.bannerUpgrade", { amount: upgradeCounts.needAny.length })
                          : t("upgrade.bannerCardsOnly", {
                              amount: upgradeCounts.missingCards.length,
                            })}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openUpgradeDialog("missing")}
                        className="text-accent-text hover:bg-accent-soft cursor-pointer rounded px-1 py-0.5 font-medium transition-colors"
                      >
                        {t("upgrade.bannerAction")}
                      </button>
                      <button
                        type="button"
                        aria-label={t("upgrade.bannerDismiss")}
                        title={t("upgrade.bannerDismiss")}
                        onClick={dismissUpgradeBanner}
                        className="text-ink-3 hover:bg-hover hover:text-ink-1 grid size-4 cursor-pointer place-items-center rounded transition-colors"
                      >
                        <X className="size-3" strokeWidth={1.75} />
                      </button>
                    </span>
                  </div>
                )
              )}
              {scope?.isScoped && (
                <div
                  className={cn(
                    "text-tau-micro mt-1.5 flex items-center justify-between gap-2 rounded-[7px] px-2 py-1",
                    scope.isEmptySelection
                      ? "bg-warn-soft text-warn"
                      : "bg-accent-soft text-accent-text"
                  )}
                >
                  <span className="min-w-0 truncate">
                    {scope.isEmptySelection
                      ? t("scope.treeEmpty")
                      : notebookCount("scope.treePartial", scope.selectedResources.length)}
                  </span>
                  <button
                    type="button"
                    onClick={scope.selectAll}
                    className="shrink-0 cursor-pointer font-medium underline underline-offset-2"
                  >
                    {t("scope.restoreAll")}
                  </button>
                </div>
              )}
            </>
          ))}

        <IndexUpgradeDialog
          open={upgradeOpen}
          onOpenChange={setUpgradeOpen}
          projectId={projectId}
          mainDbName={mainDbName}
          status={upgradeStatus}
          initialMode={upgradeInitialMode}
          statusError={statusError}
          onRefreshStatus={refreshUpgradeStatus}
          onBatchStarted={onBatchStarted}
          onStop={handleStopUpgradeFromTree}
        />
        <EditTitleModal
          open={renaming !== null}
          onCancel={() => setRenaming(null)}
          onConfirm={handleRename}
          initialTitle={renaming ? splitName(renaming.name).base : ""}
          modalTitle={t("resource.renameTitle")}
          modalDescription={
            renaming
              ? t("resource.extension", {
                  ext: splitName(renaming.name).ext || t("resource.noExtension"),
                })
              : t("resource.namePlaceholder")
          }
          placeholder={t("resource.name")}
        />
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={next => !next && setDeleting(null)}
          title={t("resource.deleteTitle")}
          context={deleting?.name}
          description={t("resource.deleteHint")}
          danger
          confirmText={t("common.delete")}
          onConfirm={() => {
            const target = deleting;
            setDeleting(null);
            if (target) void handleDelete(target);
          }}
        />
      </section>
    );
  }
);
