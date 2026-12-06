import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocalStorageState } from "ahooks";
import { Clapperboard, LayoutGrid, List, Mic, Plus, Search, Sparkles } from "lucide-react";
import { Button, Input, Loading, Popover, Select, cn, toast } from "@tau/ui";
import { usePageParams } from "@/page/PageProvider";
import { openPage } from "@/services/page-navigation";
import { useVideoProviders } from "@/hooks/useVideoProviders";
import { useAudioProviders } from "@/hooks/useAudioProviders";
import useSettingStore from "@/stores/useSettingStore";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import { recordingKey, useRecordingSession } from "@/components/MediaNote/recordingSession";
import type { MediaNoteEntry, MediaWatchStatus } from "@/types/media-note";
import {
  DEFAULT_MEDIA_FILTER,
  countMediaStatuses,
  filterAndSortMediaNotes,
  matchesTagPrefix,
  pickContinueItems,
  watchStatusLabel,
  type MediaFilterState,
  type MediaKindFilter,
  type MediaSortBy,
  type MediaStatusFilter,
  type MediaViewMode,
} from "../model";
import { useMediaNoteLibrary, useMediaNoteMutations, useMediaNoteTagTree } from "../queries";
import { MediaAddDialog } from "../components/MediaAddDialog";
import { MediaBatchBar } from "../components/MediaBatchBar";
import { MediaBatchTranscribeDialog } from "../components/MediaBatchTranscribeDialog";
import { MediaDeleteDialog } from "../components/MediaDeleteDialog";
import { MediaInfoDialog } from "../components/MediaInfoDialog";
import { ContinueStrip, MediaCardGrid, MediaListTable } from "../components/MediaItems";
import { MediaTagPicker } from "../components/MediaTagPicker";
import { LinkToProjectDialog } from "../components/LinkToProjectDialog";
import { useMediaTranscribeQueue } from "../transcribeQueue";

const KIND_TABS = (): Array<{ key: MediaKindFilter; label: string }> => [
  { key: "all", label: mediaNoteT("library.filter.all") },
  { key: "video", label: mediaNoteT("library.kind.video") },
  { key: "audio", label: mediaNoteT("library.kind.audio") },
];

const STATUS_CHIPS = (): Array<{ key: MediaStatusFilter; label: string }> => [
  { key: "all", label: mediaNoteT("library.filter.all") },
  { key: "unwatched", label: mediaNoteT("library.filter.unwatched") },
  { key: "watching", label: mediaNoteT("library.filter.watching") },
  { key: "done", label: mediaNoteT("library.filter.done") },
  { key: "archived", label: mediaNoteT("library.status.archived") },
];

const SORT_OPTIONS = (): Array<{ value: MediaSortBy; label: string }> => [
  { value: "recent", label: mediaNoteT("library.sort.recent") },
  { value: "notes", label: mediaNoteT("library.sort.notes") },
  { value: "duration", label: mediaNoteT("library.sort.duration") },
  { value: "title", label: mediaNoteT("library.sort.title") },
];

export function MediaNotesView() {
  const { locale } = useMediaNoteI18n();
  const params = usePageParams<{ id?: string }>();
  const activeTag = params.id ?? "";
  const activeDb = useSettingStore(s => s.setting.database.active);
  const connectionId = useDatabaseConnectionId(activeDb);
  const { items, projects, isLoading } = useMediaNoteLibrary();
  const { tree } = useMediaNoteTagTree();
  const mutations = useMediaNoteMutations();
  const videoProviders = useVideoProviders();
  const audioProviders = useAudioProviders();
  const allTranscribeTasks = useMediaTranscribeQueue(s => s.tasks);
  const cancelTranscribe = useMediaTranscribeQueue(s => s.cancel);
  const retryTranscribe = useMediaTranscribeQueue(s => s.retry);

  const transcribeTasks = useMemo(() => {
    const scoped: typeof allTranscribeTasks = {};
    for (const task of Object.values(allTranscribeTasks)) {
      if (task.databaseName === activeDb && task.connectionId === connectionId)
        scoped[task.entry.key] = task;
    }
    return scoped;
  }, [allTranscribeTasks, activeDb, connectionId]);

  const queueStats = useMemo(() => {
    const list = Object.values(transcribeTasks);
    return {
      list,
      running: list.filter(t => t.status === "running").length,
      waiting: list.filter(t => t.status === "queued").length,
      failed: list.filter(t => t.status === "failed").length,
    };
  }, [transcribeTasks]);

  const disabledPluginKeys = useMemo(() => {
    const keys = new Set<string>();
    if (!videoProviders.ready || !audioProviders.ready) return keys;
    const enabledVideo = new Set(videoProviders.providers.map(p => p.id));
    const enabledAudio = new Set(audioProviders.providers.map(p => p.id));
    for (const item of items) {
      if (item.sourceKind !== "plugin") continue;
      const type = String((item.metaInfo as { type?: unknown }).type ?? "");
      if (item.kind === "video" ? !enabledVideo.has(type) : !enabledAudio.has(type)) {
        keys.add(item.key);
      }
    }
    return keys;
  }, [items, videoProviders, audioProviders]);

  const [viewMode = "grid", setViewMode] = useLocalStorageState<MediaViewMode>(
    "media-notes-view-mode",
    { defaultValue: "grid" }
  );
  const [filter, setFilter] = useState<Omit<MediaFilterState, "tag">>({
    kind: DEFAULT_MEDIA_FILTER.kind,
    status: DEFAULT_MEDIA_FILTER.status,
    onlyNoNotes: DEFAULT_MEDIA_FILTER.onlyNoNotes,
    query: DEFAULT_MEDIA_FILTER.query,
    sort: DEFAULT_MEDIA_FILTER.sort,
  });

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [lastSelectedKey, setLastSelectedKey] = useState<string | null>(null);

  // 弹窗与按需锚定浮层态
  const [addOpen, setAddOpen] = useState(false);
  const [infoTarget, setInfoTarget] = useState<MediaNoteEntry | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<MediaNoteEntry[]>([]);
  const [linkTargets, setLinkTargets] = useState<MediaNoteEntry[]>([]);
  const [transcribeTargets, setTranscribeTargets] = useState<MediaNoteEntry[]>([]);
  useEffect(() => {
    setTranscribeTargets([]);
    setSelectedKeys(new Set());
  }, [activeDb, connectionId]);
  const [singleTagTarget, setSingleTagTarget] = useState<{
    entry: MediaNoteEntry;
    anchor: HTMLElement | null;
  } | null>(null);

  const fullFilter: MediaFilterState = useMemo(
    () => ({ ...filter, tag: activeTag }),
    [filter, activeTag]
  );
  const visibleItems = useMemo(
    () => filterAndSortMediaNotes(items, fullFilter),
    [items, fullFilter]
  );
  const statusCounts = useMemo(() => {
    const scoped = activeTag ? items.filter(i => matchesTagPrefix(i.tags, activeTag)) : items;
    return countMediaStatuses(scoped);
  }, [items, activeTag]);

  const continueItems = useMemo(() => {
    const isOverview =
      !activeTag &&
      filter.status === "all" &&
      filter.kind === "all" &&
      !filter.onlyNoNotes &&
      !filter.query.trim() &&
      selectedKeys.size === 0;
    return isOverview ? pickContinueItems(items, 3) : [];
  }, [items, activeTag, filter, selectedKeys.size]);

  // 切换标签或列表缩水时清理不存在的勾选
  useEffect(() => {
    setSelectedKeys(prev => {
      if (prev.size === 0) return prev;
      const valid = new Set(visibleItems.map(i => i.key));
      const next = new Set(Array.from(prev).filter(k => valid.has(k)));
      return next.size === prev.size ? prev : next;
    });
  }, [visibleItems]);

  const selectedEntries = useMemo(
    () => visibleItems.filter(i => selectedKeys.has(i.key)),
    [visibleItems, selectedKeys]
  );

  // 快捷键：⌘A 全选当前，Esc 清空勾选
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable;
      if (e.key === "Escape" && selectedKeys.size > 0) {
        setSelectedKeys(new Set());
        return;
      }
      if (!typing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        if (visibleItems.length > 0) {
          e.preventDefault();
          setSelectedKeys(new Set(visibleItems.map(i => i.key)));
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visibleItems, selectedKeys.size]);

  const openEntryDetail = useCallback((entry: MediaNoteEntry) => {
    if (entry.kind === "video") {
      void openPage("video-note-detail", {
        id: entry.id,
        title: entry.title,
        resumeMs: entry.lastPositionMs,
        resumeRequest: Date.now(),
      });
    } else {
      void openPage("audio-note-detail", {
        id: entry.id,
        title: entry.title,
        resumeMs: entry.lastPositionMs,
        resumeRequest: Date.now(),
      });
    }
  }, []);

  const handleToggleSelect = useCallback(
    (key: string, shiftKey: boolean) => {
      setSelectedKeys(prev => {
        const next = new Set(prev);
        if (shiftKey && lastSelectedKey) {
          const keys = visibleItems.map(i => i.key);
          const a = keys.indexOf(lastSelectedKey);
          const b = keys.indexOf(key);
          if (a >= 0 && b >= 0) {
            for (const k of keys.slice(Math.min(a, b), Math.max(a, b) + 1)) {
              next.add(k);
            }
            return next;
          }
        }
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      setLastSelectedKey(key);
    },
    [lastSelectedKey, visibleItems]
  );

  const handleToggleAll = useCallback(() => {
    setSelectedKeys(prev => {
      const allSelected = visibleItems.length > 0 && visibleItems.every(i => prev.has(i.key));
      return allSelected ? new Set() : new Set(visibleItems.map(i => i.key));
    });
  }, [visibleItems]);

  const handleStatusChange = useCallback(
    async (targets: MediaNoteEntry[], status: MediaWatchStatus | "unarchive") => {
      if (targets.length === 0) return;
      const snapshot = targets.map(t => ({
        ref: { kind: t.kind, id: t.id },
        status: t.watchStatus,
      }));
      try {
        await mutations.batchUpdate({
          refs: snapshot.map(s => s.ref),
          watchStatus: status,
        });
        setSelectedKeys(new Set());
        const msg =
          status === "unarchive"
            ? mediaNoteT("library.status.batchUnarchived", { value1: targets.length })
            : mediaNoteT("library.status.batchChanged", {
                value1: targets.length,
                value2: watchStatusLabel(status, targets[0].kind),
              });
        toast.success(msg, {
          action: {
            label: mediaNoteT("library.undo"),
            onClick: () => {
              void Promise.all(
                snapshot.map(s => mutations.patchMeta(s.ref, { watchStatus: s.status }))
              );
            },
          },
        });
      } catch {
        toast.error(mediaNoteT("library.status.failed"));
      }
    },
    [mutations]
  );

  const handleStartRecording = useCallback(
    async (customTitle?: string, tags: string[] = []) => {
      const time = new Date().toLocaleString(locale, {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
      const title =
        customTitle?.trim() || mediaNoteT("library.recording.defaultTitle", { value1: time });
      const finalTags = tags.length > 0 ? tags : activeTag ? [activeTag] : [];
      try {
        const created = await mutations.createItem({
          kind: "audio",
          metaInfo: { type: "recording", resourcePath: "" },
          title,
          tags: finalTags,
        });
        if (!mutations.isCurrent()) return;
        if (activeDb) {
          useRecordingSession.getState().autoStart.add(recordingKey(activeDb, created.id));
        }
        await openPage("audio-note-detail", { id: created.id, title: created.title });
      } catch {
        toast.error(mediaNoteT("library.recording.startFailed"));
      }
    },
    [activeDb, activeTag, mutations, locale]
  );

  const archivedInScope = useMemo(() => {
    if (!activeTag) return statusCounts.archived;
    return items.filter(i => i.watchStatus === "archived" && matchesTagPrefix(i.tags, activeTag))
      .length;
  }, [activeTag, items, statusCounts.archived]);

  const liveInfoEntry = infoTarget
    ? (items.find(i => i.key === infoTarget.key) ?? infoTarget)
    : null;

  return (
    <div className="bg-surface flex h-full min-h-0 flex-col overflow-hidden">
      {/* 标题行：单一主 CTA */}
      <header className="flex shrink-0 items-center justify-between gap-3 px-6 pt-5 pb-3">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="text-ink-1 m-0 truncate text-lg font-semibold tracking-tight">
            {activeTag
              ? mediaNoteT("library.tags.pageTitle", { value1: activeTag })
              : mediaNoteT("library.page.title")}
          </h1>
          <span className="text-ink-3 text-xs tabular-nums">
            {mediaNoteT("library.page.total")}
            {visibleItems.length} {mediaNoteT("library.selection.items")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {queueStats.list.length > 0 && (
            <Popover
              placement="bottom-end"
              arrow={false}
              className="w-[270px]"
              trigger={
                <button
                  type="button"
                  className="border-line-1 bg-info-soft text-info inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium"
                >
                  <Sparkles className="size-3.5" />
                  <span>
                    {mediaNoteT("library.transcribe.queueRunning", { running: queueStats.running })}
                    {queueStats.waiting > 0
                      ? ` · ${mediaNoteT("library.transcribe.queueWaiting", { waiting: queueStats.waiting })}`
                      : ""}
                    {queueStats.failed > 0
                      ? ` · ${mediaNoteT("library.transcribe.queueFailed", { failed: queueStats.failed })}`
                      : ""}
                  </span>
                </button>
              }
            >
              <div className="p-2 text-xs">
                <div className="text-ink-3 px-1.5 pb-1.5 text-[11px] font-semibold">
                  {mediaNoteT("library.transcribe.queueTitle")}
                </div>
                <div className="max-h-[220px] space-y-1 overflow-y-auto">
                  {queueStats.list.map(task => (
                    <div
                      key={task.key}
                      className="rounded-tau-sm hover:bg-hover flex items-center justify-between gap-2 px-1.5 py-1"
                    >
                      <span className="text-ink-1 min-w-0 flex-1 truncate">{task.entry.title}</span>
                      {task.status === "failed" ? (
                        <button
                          type="button"
                          onClick={() => retryTranscribe(task.entry)}
                          className="text-accent-text shrink-0 cursor-pointer text-[11px] font-medium"
                        >
                          {mediaNoteT("library.transcribe.retry")}
                        </button>
                      ) : (
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="text-ink-3 text-[11px] tabular-nums">
                            {task.status === "running"
                              ? `${task.progress}%`
                              : mediaNoteT("library.transcribe.queued")}
                          </span>
                          <button
                            type="button"
                            onClick={() => cancelTranscribe(task.key)}
                            className="text-ink-3 hover:text-ink-1 cursor-pointer text-[11px]"
                          >
                            {mediaNoteT("library.transcribe.cancel")}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </Popover>
          )}
          <Button size="sm" onClick={() => void handleStartRecording()}>
            <Mic className="size-3.5" />
            {mediaNoteT("library.recording.immediate")}
          </Button>
          <Button size="sm" variant="primary" onClick={() => setAddOpen(true)}>
            <Plus className="size-3.5" />
            {mediaNoteT("library.add.media")}
          </Button>
        </div>
      </header>

      {/* 筛选栏 / 原地切换批量栏 */}
      <div className="border-line-1 flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b px-6 pb-3">
        {selectedEntries.length > 0 ? (
          <MediaBatchBar
            selectedEntries={selectedEntries}
            totalVisible={visibleItems.length}
            tree={tree}
            onClear={() => setSelectedKeys(new Set())}
            onSelectAll={handleToggleAll}
            onToggleTag={(tag, add) => {
              void mutations
                .batchUpdate({
                  refs: selectedEntries.map(e => ({ kind: e.kind, id: e.id })),
                  ...(add ? { addTags: [tag] } : { removeTags: [tag] }),
                })
                .then(() =>
                  toast.success(
                    mediaNoteT("library.tags.updated", {
                      value1: add
                        ? mediaNoteT("library.add.action")
                        : mediaNoteT("library.tags.remove"),
                      value2: tag,
                    })
                  )
                );
            }}
            onChangeStatus={st => void handleStatusChange(selectedEntries, st)}
            onTranscribe={() => setTranscribeTargets(selectedEntries)}
            onLinkProject={() => setLinkTargets(selectedEntries)}
            onDelete={() => setDeleteTargets(selectedEntries)}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="border-line-1 bg-surface rounded-tau-sm inline-flex border p-0.5">
                {KIND_TABS().map(tab => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setFilter(prev => ({ ...prev, kind: tab.key }))}
                    className={cn(
                      "h-6 cursor-pointer rounded-[6px] px-2.5 text-xs transition-colors",
                      filter.kind === tab.key
                        ? "bg-selected text-accent-text font-medium"
                        : "text-ink-2 hover:text-ink-1"
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {STATUS_CHIPS().map(chip => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setFilter(prev => ({ ...prev, status: chip.key }))}
                  className={cn(
                    "inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-full px-2.5 text-xs transition-colors",
                    filter.status === chip.key
                      ? "bg-accent-soft text-accent-text font-medium"
                      : "text-ink-2 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <span>{chip.label}</span>
                  <span className="text-[11px] tabular-nums opacity-75">
                    {statusCounts[chip.key]}
                  </span>
                </button>
              ))}

              <button
                type="button"
                onClick={() => setFilter(prev => ({ ...prev, onlyNoNotes: !prev.onlyNoNotes }))}
                className={cn(
                  "h-6.5 cursor-pointer rounded-full px-2.5 text-xs transition-colors",
                  filter.onlyNoNotes
                    ? "bg-accent-soft text-accent-text font-medium"
                    : "text-ink-2 hover:bg-hover hover:text-ink-1"
                )}
              >
                {mediaNoteT("library.filter.noNotes")}
              </button>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative flex items-center">
                <Search className="text-ink-3 pointer-events-none absolute left-2.5 size-3.5" />
                <Input
                  size="sm"
                  className="w-[188px] pl-7"
                  value={filter.query}
                  onChange={e => setFilter(prev => ({ ...prev, query: e.target.value }))}
                  placeholder={mediaNoteT("library.search.placeholder")}
                />
              </div>

              <Select<MediaSortBy>
                size="sm"
                aria-label={mediaNoteT("library.sort.aria")}
                value={filter.sort}
                options={SORT_OPTIONS()}
                onValueChange={sort => setFilter(prev => ({ ...prev, sort }))}
              />

              <div className="border-line-1 bg-surface rounded-tau-sm inline-flex border p-0.5">
                <button
                  type="button"
                  title={mediaNoteT("library.view.grid")}
                  aria-label={mediaNoteT("library.view.grid")}
                  onClick={() => setViewMode("grid")}
                  className={cn(
                    "grid size-6 cursor-pointer place-items-center rounded-[5px] transition-colors",
                    viewMode === "grid"
                      ? "bg-selected text-accent-text"
                      : "text-ink-2 hover:text-ink-1"
                  )}
                >
                  <LayoutGrid className="size-3.5" />
                </button>
                <button
                  type="button"
                  title={mediaNoteT("library.view.list")}
                  aria-label={mediaNoteT("library.view.list")}
                  onClick={() => setViewMode("list")}
                  className={cn(
                    "grid size-6 cursor-pointer place-items-center rounded-[5px] transition-colors",
                    viewMode === "list"
                      ? "bg-selected text-accent-text"
                      : "text-ink-2 hover:text-ink-1"
                  )}
                >
                  <List className="size-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* 主体内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {isLoading ? (
          <div className="flex h-48 items-center justify-center">
            <Loading />
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="border-line-2 bg-surface rounded-tau-lg mx-auto my-14 max-w-[380px] border border-dashed px-6 py-7 text-center">
            <div className="border-line-1 bg-surface text-ink-3 rounded-tau-md mx-auto mb-3 grid size-11 place-items-center border">
              <Clapperboard className="size-5" />
            </div>
            <h3 className="text-ink-1 m-0 mb-1.5 text-sm font-semibold">
              {filter.status !== "archived" && archivedInScope > 0
                ? mediaNoteT("library.empty.noActive")
                : items.length === 0
                  ? mediaNoteT("library.empty.library")
                  : mediaNoteT("library.empty.noMatch")}
            </h3>
            <p className="text-ink-2 m-0 mb-4 text-xs leading-relaxed">
              {filter.status !== "archived" && archivedInScope > 0
                ? mediaNoteT("library.empty.archived", { value1: archivedInScope })
                : mediaNoteT("library.empty.hint")}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {filter.status !== "archived" && archivedInScope > 0 ? (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setFilter(prev => ({ ...prev, status: "archived" }))}
                >
                  {mediaNoteT("library.empty.showArchived")}
                  {archivedInScope})
                </Button>
              ) : items.length > 0 ? (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    setFilter({
                      kind: "all",
                      status: "all",
                      onlyNoNotes: false,
                      query: "",
                      sort: "recent",
                    })
                  }
                >
                  {mediaNoteT("library.filter.reset")}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={items.length === 0 ? "primary" : "secondary"}
                onClick={() => setAddOpen(true)}
              >
                {mediaNoteT("library.add.media")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <ContinueStrip items={continueItems} onOpen={openEntryDetail} />
            {viewMode === "grid" ? (
              <MediaCardGrid
                items={visibleItems}
                selectedKeys={selectedKeys}
                transcribeTasks={transcribeTasks}
                disabledPluginKeys={disabledPluginKeys}
                onToggleSelect={handleToggleSelect}
                onOpen={openEntryDetail}
                onInfo={setInfoTarget}
                onTags={(entry, anchor) => setSingleTagTarget({ entry, anchor })}
                onLinkProject={entry => setLinkTargets([entry])}
                onStatus={(entry, st) => void handleStatusChange([entry], st)}
                onDelete={entry => setDeleteTargets([entry])}
                onCancelTranscribe={cancelTranscribe}
                onRetryTranscribe={retryTranscribe}
                onOpenPlugins={() => void openPage("plugins")}
              />
            ) : (
              <MediaListTable
                items={visibleItems}
                selectedKeys={selectedKeys}
                transcribeTasks={transcribeTasks}
                disabledPluginKeys={disabledPluginKeys}
                onToggleAll={handleToggleAll}
                onToggleSelect={handleToggleSelect}
                onOpen={openEntryDetail}
                onInfo={setInfoTarget}
                onTags={(entry, anchor) => setSingleTagTarget({ entry, anchor })}
                onLinkProject={entry => setLinkTargets([entry])}
                onStatus={(entry, st) => void handleStatusChange([entry], st)}
                onDelete={entry => setDeleteTargets([entry])}
                onRetryTranscribe={retryTranscribe}
                onCancelTranscribe={cancelTranscribe}
              />
            )}
          </>
        )}
      </div>

      {/* 弹窗与浮层 */}
      <MediaAddDialog
        open={addOpen}
        defaultTag={activeTag}
        onOpenChange={setAddOpen}
        onCreated={openEntryDetail}
        onStartRecording={handleStartRecording}
      />

      <MediaInfoDialog
        entry={liveInfoEntry}
        open={liveInfoEntry !== null}
        tree={tree}
        onOpenChange={open => !open && setInfoTarget(null)}
        onRequestDelete={entry => setDeleteTargets([entry])}
      />

      <MediaDeleteDialog
        entries={deleteTargets}
        open={deleteTargets.length > 0}
        onOpenChange={open => !open && setDeleteTargets([])}
        onDeleted={() => setSelectedKeys(new Set())}
      />

      <LinkToProjectDialog
        entries={linkTargets}
        projects={projects}
        open={linkTargets.length > 0}
        onOpenChange={open => !open && setLinkTargets([])}
        onLinked={() => setSelectedKeys(new Set())}
      />

      <MediaBatchTranscribeDialog
        entries={transcribeTargets}
        open={transcribeTargets.length > 0}
        onOpenChange={open => !open && setTranscribeTargets([])}
        onStarted={() => setSelectedKeys(new Set())}
      />

      {singleTagTarget && (
        <MediaTagPicker
          anchor={singleTagTarget.anchor}
          open
          placement="bottom-end"
          entries={[items.find(i => i.key === singleTagTarget.entry.key) ?? singleTagTarget.entry]}
          tree={tree}
          onOpenChange={open => !open && setSingleTagTarget(null)}
          onToggle={(tag, add) => {
            const { kind, id } = singleTagTarget.entry;
            void mutations.batchUpdate({
              refs: [{ kind, id }],
              ...(add ? { addTags: [tag] } : { removeTags: [tag] }),
            });
          }}
        />
      )}
    </div>
  );
}
