import type { BatchDeleteFailure } from "../../../../shared/batch-deletion";
/**
 * PDF 列表：一整张纸——页头（标题 / 标签路径 · 统计 · 搜索 · 添加）→ 阅读状态 chips
 * → 来源 / 排序下拉 + 封面⇄列表 → 多选工具条 →「最近打开」续读行 → 全部文件。
 * 侧栏标签树经页面参数 id 收窄；整页可拖入 PDF 或文件夹导入（继承当前标签，文件夹映射层级标签）。
 * 点文件进入 pdf-detail；本地文件缺缩略图时在后台补生成。
 */

import { pdfText, pdfValue, usePdfI18n } from "../i18n";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  ArrowDownUp,
  ChevronDown,
  FileDown,
  FileText,
  FileUp,
  Info,
  LayoutGrid,
  Link2,
  List,
  ListChecks,
  Plus,
  Search,
  SearchX,
} from "lucide-react";
import { Button, Checkbox, FilterPill, IconButton, Input, Loading, Menu, cn, toast } from "@tau/ui";
import { FadeScroll } from "@tau/ui";
import { usePage, usePageParams } from "@/page/PageProvider";
import { BatchDeleteDialog } from "@/features/shared/list/BatchControls";
import { useListI18n } from "@/features/shared/list/i18n";
import { useBatchSelection } from "@/features/shared/list/useBatchSelection";
import useSettingStore from "@/stores/useSettingStore";
import { hasRemoteUploadTarget } from "@/services/resource-upload";
import type { PdfReadingStatus } from "@/types";
import {
  PDF_SORTS,
  PDF_SOURCES,
  PDF_STATUS_FILTERS,
  matchQuery,
  matchSource,
  matchStatus,
  matchTag,
  recentEntries,
  sortEntries,
  tagLeaf,
  type PdfEntry,
  type PdfSort,
  type PdfSource,
  type PdfStatusFilter,
} from "../model";
import { copyBibtex } from "../bibtex";
import { usePdfActions, usePdfLibrary, usePdfTagTree } from "../queries";
import { usePdfPrefs } from "../prefs";
import { enqueueThumbnail } from "../thumbnails";
import { scanDataTransfer, scanDirectoryInput, type ScannedPdf } from "../import-scan";
import {
  CoverTile,
  PdfList,
  RecentCard,
  type PdfItemActions,
  type PdfSelection,
} from "../components/PdfItems";
import { AddPdfDialog } from "../components/AddPdfDialog";
import { PdfInfoDialog } from "../components/PdfInfoDialog";
import { BatchActionBar } from "../components/BatchActionBar";
import { FolderImportDialog } from "../components/FolderImportDialog";

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

export function PdfsView() {
  usePdfI18n();
  const { t: tList } = useListI18n();

  const { navigator } = usePage();
  const params = usePageParams<{ id?: string }>();
  const tag = params.id || null;
  const activeDb = useSettingStore(state => state.setting.database.active);
  const { entries, loading } = usePdfLibrary();
  const { tree } = usePdfTagTree();
  const actions = usePdfActions();
  const { layout, sort, uploadOnImport, setLayout, setSort, setUploadOnImport } = usePdfPrefs();
  const canUpload = useSettingStore(state => hasRemoteUploadTarget(state.setting.imageBed));
  const shouldUpload = canUpload && uploadOnImport;

  const [status, setStatus] = useState<PdfStatusFilter>("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [source, setSource] = useState<PdfSource>("all");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<"local" | "remote" | null>(null);
  const [folderImport, setFolderImport] = useState<ScannedPdf[] | null>(null);
  const [editing, setEditing] = useState<PdfEntry | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PdfEntry[] | null>(null);
  const [dragging, setDragging] = useState(false);
  // dragenter/leave 在子元素间穿梭时成对触发，计数到 0 才算真正离开
  const dragDepth = useRef(0);

  // 换标签：状态回到「全部」、不带归档
  useEffect(() => {
    setStatus("all");
    setIncludeArchived(false);
  }, [tag]);

  const all = useMemo(() => entries ?? [], [entries]);
  /** 标签 + 来源 + 搜索，不含状态：状态 chips 的计数基于它 */
  const scoped = useMemo(
    () => all.filter(e => matchTag(e, tag) && matchSource(e, source) && matchQuery(e, query)),
    [all, tag, source, query]
  );
  const visible = useMemo(
    () =>
      sortEntries(
        scoped.filter(e => matchStatus(e, status, Boolean(tag) && includeArchived)),
        sort
      ),
    [scoped, status, tag, includeArchived, sort]
  );
  const visibleIds = useMemo(() => visible.map(e => e.id), [visible]);
  const selectedEntriesRef = useRef<PdfEntry[]>([]);
  const selection = useBatchSelection(visibleIds, {
    scopeKey: activeDb,
    shortcutsEnabled: !editing && !pendingDelete && !adding && !folderImport,
    onRequestDelete: () => {
      if (selectedEntriesRef.current.length > 0) setPendingDelete(selectedEntriesRef.current);
    },
  });
  const selectedEntries = useMemo(
    () => visible.filter(e => selection.selected.has(e.id)),
    [visible, selection.selected]
  );
  selectedEntriesRef.current = selectedEntries;
  const recent = useMemo(() => recentEntries(all.filter(e => e.status !== "archived")), [all]);
  const readingCount = useMemo(() => all.filter(e => e.status === "reading").length, [all]);
  const unsortedCount = useMemo(() => all.filter(e => matchStatus(e, "unsorted")).length, [all]);

  // 本地文件缺缩略图：后台串行补生成（远程文件要下载，等打开时再生成）
  useEffect(() => {
    for (const e of all) {
      if (e.isLocal && !e.fileMissing && !e.thumbnailUrl) enqueueThumbnail(e.id, e.raw.filePath);
    }
  }, [all]);

  const inheritTags = tag ? [tag] : [];
  const importFiles = (files: File[]) =>
    void actions.importFiles(
      files.map(file => ({ file, tags: inheritTags })),
      shouldUpload
    );
  const importScanned = (scanned: ScannedPdf[]) => {
    if (!scanned.length) {
      toast.warning(pdfText("validation.pdfOnly"));
      return;
    }
    // 有子目录结构就走预览（可选标签映射方式），否则按普通文件导入
    if (scanned.some(item => item.dirs.length > 0)) setFolderImport(scanned);
    else importFiles(scanned.map(item => item.file));
  };

  const runBatch = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      console.error("[pdfs] 批量操作失败", error);
      toast.error(pdfText("batch.failed"));
    }
  };

  const setStatusFor = (targets: PdfEntry[], next: PdfReadingStatus | "unarchive") =>
    runBatch(async () => {
      const before = targets.map(e => ({ id: e.id, status: e.status }));
      await actions.batchUpdate({ ids: targets.map(e => e.id), readingStatus: next });
      const count = pdfValue(targets.length);
      const message =
        next === "unarchive"
          ? pdfText("batch.unarchived", { count })
          : next === "archived"
            ? pdfText("batch.archived", { count })
            : pdfText("batch.statusDone", { count, status: pdfText(`status.${next}`) });
      toast.success(message, {
        action: {
          label: pdfText("action.undo"),
          onClick: () =>
            void runBatch(async () => {
              for (const status of new Set(before.map(b => b.status)))
                await actions.batchUpdate({
                  ids: before.filter(b => b.status === status).map(b => b.id),
                  readingStatus: status,
                });
            }),
        },
      });
    });

  const toggleTagFor = (targets: PdfEntry[], tagPath: string, add: boolean) =>
    runBatch(() =>
      actions.batchUpdate({
        ids: targets.map(e => e.id),
        ...(add ? { addTags: [tagPath] } : { removeTags: [tagPath] }),
      })
    );

  const buildIndexFor = (targets: PdfEntry[]) => {
    const todo = targets.filter(
      e => (e.index === "none" || e.index === "failed") && !e.fileMissing
    );
    const skipped = targets.length - todo.length;
    if (!todo.length) {
      toast.info(pdfText("batch.indexNothing"));
      return;
    }
    toast.info(
      skipped
        ? pdfText("batch.indexSkipped", {
            count: pdfValue(todo.length),
            skipped: pdfValue(skipped),
          })
        : pdfText("batch.indexQueued", { count: pdfValue(todo.length) })
    );
    // 串行入队：同时建多份会抢占向量模型
    void (async () => {
      for (const entry of todo) await actions.buildIndex(entry);
    })();
  };

  const itemActions: PdfItemActions = {
    onOpen: e => navigator.push("pdf-detail", { pdfId: e.id }),
    onInfo: setEditing,
    onUpload: canUpload ? e => void actions.uploadToCloud(e) : undefined,
    onCopyLink: e => void copyLink(e.raw.remoteUrl),
    onReveal: e => void actions.reveal(e),
    onBuildIndex: e => {
      toast.info(pdfText("feedback.indexStarted", { title: pdfValue(e.title) }));
      void actions.buildIndex(e);
    },
    onRelocate: e => void actions.relocate(e),
    onDelete: e => setPendingDelete([e]),
    onSetStatus: (e, next) => void setStatusFor([e], next),
    onToggleTag: (e, tagPath, add) => void toggleTagFor([e], tagPath, add),
    onCopyBibtex: e => void copyBibtex([e]),
  };
  const selectionProps: PdfSelection = {
    selecting: selection.selecting,
    selected: selection.selected,
    onToggle: (entry, event) => selection.toggle(entry.id, event.shiftKey),
    onEnterWith: entry => selection.enterWith(entry.id),
    onToggleAll: selection.toggleAll,
  };

  if (loading) return <Loading />;

  const filtering = Boolean(tag) || status !== "all" || source !== "all" || query.trim().length > 0;
  const sortLabel = pdfText(`sort.${sort}`);
  const statusCount = (s: PdfStatusFilter) => scoped.filter(e => matchStatus(e, s)).length;
  const archivedInTag =
    tag && status === "all" && !includeArchived
      ? scoped.filter(e => e.status === "archived").length
      : 0;
  const allVisibleSelected =
    visible.length > 0 && visible.every(entry => selection.selected.has(entry.id));
  const clearFilters = () => {
    setQuery("");
    setSource("all");
    setStatus("all");
    if (tag) navigator.push("pdfs", { id: "" });
  };

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
      <div
        className="bg-surface shadow-card rounded-tau-lg relative flex min-h-0 flex-1 flex-col overflow-hidden"
        onDragEnter={e => {
          if (!hasFiles(e)) return;
          dragDepth.current += 1;
          setDragging(true);
        }}
        onDragOver={e => {
          if (hasFiles(e)) e.preventDefault();
        }}
        onDragLeave={e => {
          if (!hasFiles(e)) return;
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        }}
        onDrop={e => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          // DataTransfer 只在事件同步阶段可读：先同步取 entry，再异步展开文件夹
          void scanDataTransfer(e.dataTransfer).then(importScanned);
        }}
      >
        <div className="flex flex-none flex-col px-8 pt-5">
          <div className="flex h-10 flex-none items-center gap-3">
            <h1 className="text-tau-title-lg flex min-w-0 shrink items-baseline gap-1.5 font-semibold tracking-[-0.01em]">
              {tag ? (
                <>
                  <button
                    type="button"
                    className="text-ink-3 hover:text-ink-1 shrink-0"
                    onClick={() => navigator.push("pdfs", { id: "" })}
                  >
                    PDF /
                  </button>
                  {tag
                    .split("/")
                    .slice(0, -1)
                    .map((segment, index) => (
                      <span key={index} className="text-ink-3 shrink-0">
                        {segment} /
                      </span>
                    ))}
                  <span className="truncate">{tagLeaf(tag)}</span>
                </>
              ) : (
                "PDF"
              )}
            </h1>
            <span className="text-tau-meta text-ink-2 w-0 flex-1 truncate whitespace-nowrap tabular-nums">
              {all.length > 0 && (
                <>
                  <b className="text-ink-1 font-semibold">{all.length}</b>{" "}
                  {pdfText("summary.fileUnit", { count: all.length })}
                  {readingCount > 0 && (
                    <>
                      <span className="text-ink-3 mx-1.5">·</span>
                      <b className="text-ink-1 font-semibold">{readingCount}</b>{" "}
                      {pdfText("summary.reading")}
                    </>
                  )}
                  {unsortedCount > 0 && (
                    <>
                      <span className="text-ink-3 mx-1.5">·</span>
                      <b className="text-ink-1 font-semibold">{unsortedCount}</b>{" "}
                      {pdfText("summary.unsorted")}
                    </>
                  )}
                </>
              )}
            </span>
            {all.length > 0 && (
              <>
                <Input
                  size="sm"
                  lead={Search}
                  clearable
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Escape" && query) {
                      e.stopPropagation();
                      setQuery("");
                    }
                  }}
                  placeholder={pdfText("search.placeholder")}
                  className="w-0"
                  wrapperClassName="w-auto max-w-[260px] flex-[0_1_260px]"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  icon={ListChecks}
                  onClick={selection.toggleMode}
                  className={cn(
                    "shrink-0 whitespace-nowrap",
                    selection.selecting && "bg-selected text-accent-text hover:bg-selected"
                  )}
                >
                  {tList("batch.toggle")}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={Plus}
                  className="shrink-0"
                  onClick={() => setAdding("local")}
                >
                  {pdfText("file.addPdf")}
                </Button>
              </>
            )}
          </div>

          {all.length > 0 && (
            <>
              <div className="mt-2 flex min-h-10 flex-none flex-wrap items-center gap-1.5 py-1">
                {PDF_STATUS_FILTERS.map(s => (
                  <FilterPill
                    key={s.value}
                    active={status === s.value}
                    onClick={() => setStatus(s.value)}
                    label={pdfText(`status.${s.value}`)}
                    count={statusCount(s.value)}
                  />
                ))}
              </div>
              <div className="flex h-9 flex-none items-center gap-1">
                <Menu
                  trigger={
                    <Button variant="ghost" size="sm" className="shrink-0">
                      {pdfText(`source.${source}`)}
                      <ChevronDown className="text-ink-3 size-3.5" strokeWidth={1.75} />
                    </Button>
                  }
                >
                  <Menu.RadioGroup value={source} onValueChange={v => setSource(v as PdfSource)}>
                    {PDF_SOURCES.map(s => (
                      <Menu.RadioItem key={s.value} value={s.value}>
                        {pdfText(`source.${s.value}`)}
                      </Menu.RadioItem>
                    ))}
                  </Menu.RadioGroup>
                </Menu>
                <Menu
                  trigger={
                    <Button variant="ghost" size="sm" icon={ArrowDownUp} className="shrink-0">
                      {sortLabel}
                      <ChevronDown className="text-ink-3 size-3.5" strokeWidth={1.75} />
                    </Button>
                  }
                >
                  <Menu.RadioGroup value={sort} onValueChange={v => setSort(v as PdfSort)}>
                    {PDF_SORTS.map(s => (
                      <Menu.RadioItem key={s.value} value={s.value}>
                        {pdfText(`sort.${s.value}`)}
                      </Menu.RadioItem>
                    ))}
                  </Menu.RadioGroup>
                </Menu>
                {tag && status === "all" && (
                  <span className="px-2">
                    <Checkbox
                      checked={includeArchived}
                      onChange={e => setIncludeArchived(e.target.checked)}
                      label={
                        <span className="text-tau-meta text-ink-2">
                          {pdfText("status.includeArchived")}
                        </span>
                      }
                    />
                  </span>
                )}
                <span className="flex-1" />
                <div role="group" aria-label={pdfText("layout.label")} className="flex gap-0.5">
                  <IconButton
                    aria-pressed={layout === "cover"}
                    title={pdfText("layout.coverTitle")}
                    onClick={() => setLayout("cover")}
                    className={cn(layout === "cover" && "bg-selected text-ink-1")}
                  >
                    <LayoutGrid className="size-[15px]" strokeWidth={1.75} />
                  </IconButton>
                  <IconButton
                    aria-pressed={layout === "list"}
                    title={pdfText("layout.list")}
                    onClick={() => setLayout("list")}
                    className={cn(layout === "list" && "bg-selected text-ink-1")}
                  >
                    <List className="size-[15px]" strokeWidth={1.75} />
                  </IconButton>
                </div>
              </div>
              <BatchActionBar
                open={selection.selecting}
                entries={selectedEntries}
                totalVisible={visible.length}
                allSelected={allVisibleSelected}
                tree={tree}
                onToggleAll={selection.toggleAll}
                onToggleTag={(tagPath, add) => void toggleTagFor(selectedEntries, tagPath, add)}
                onSetStatus={next => void setStatusFor(selectedEntries, next)}
                onBuildIndex={() => buildIndexFor(selectedEntries)}
                onCopyBibtex={() => void copyBibtex(selectedEntries)}
                onDelete={() => setPendingDelete(selectedEntries)}
                onCancel={selection.clear}
              />
            </>
          )}
        </div>

        <FadeScroll className="mb-4 min-h-0 flex-1 pt-3 pr-[26px] pb-4 pl-8">
          {all.length === 0 ? (
            <EmptyLibrary
              onPickFiles={() => setAdding("local")}
              onAddLink={() => setAdding("remote")}
            />
          ) : (
            <>
              {archivedInTag > 0 && visible.length === 0 && (
                <div className="border-line-1 mb-4 flex items-center gap-3 rounded-[12px] border px-4 py-3">
                  <Info className="text-ink-3 size-4 shrink-0" strokeWidth={1.75} />
                  <span className="text-tau-meta text-ink-2 flex-1">
                    {pdfText("archivedHint", {
                      tag: tagLeaf(tag ?? ""),
                      count: pdfValue(archivedInTag),
                    })}
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => setIncludeArchived(true)}>
                    {pdfText("status.includeArchived")}
                  </Button>
                </div>
              )}
              {!filtering && layout === "cover" && recent.length > 0 && (
                <div
                  className="ease-tau-out grid transition-[grid-template-rows] duration-200"
                  style={{ gridTemplateRows: selection.selecting ? "0fr" : "1fr" }}
                  aria-hidden={selection.selecting}
                  inert={selection.selecting}
                >
                  <div className="min-h-0 overflow-hidden">
                    <section className="mb-6">
                      <SectionTitle title={pdfText("sort.opened")} hint={pdfText("recent.hint")} />
                      <div className="-mx-3.5 grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-1">
                        {recent.map(entry => (
                          <RecentCard
                            key={entry.id}
                            entry={entry}
                            onOpen={() => itemActions.onOpen(entry)}
                          />
                        ))}
                      </div>
                    </section>
                  </div>
                </div>
              )}
              {visible.length === 0 ? (
                archivedInTag > 0 ? null : (
                  <div className="flex flex-col items-center gap-2 py-16 text-center">
                    <SearchX className="text-ink-3 size-6" strokeWidth={1.5} />
                    <p className="text-tau-meta text-ink-2">
                      {status === "unsorted" && !query.trim()
                        ? pdfText("empty.unsorted")
                        : pdfText("empty.filtered")}
                    </p>
                    <p className="text-tau-sm text-ink-3">
                      {status === "unsorted" && !query.trim()
                        ? pdfText("empty.unsortedHint")
                        : pdfText("empty.filteredHintMeta")}
                    </p>
                    {filtering && (
                      <Button variant="secondary" size="sm" className="mt-1" onClick={clearFilters}>
                        {pdfText("filter.clear")}
                      </Button>
                    )}
                  </div>
                )
              ) : (
                <section>
                  <SectionTitle
                    title={
                      query.trim()
                        ? pdfText("filter.query", { query: pdfValue(query.trim()) })
                        : pdfText("section.all")
                    }
                    hint={pdfText("list.summary", {
                      count: pdfValue(visible.length),
                      sort: pdfValue(sortLabel),
                    })}
                  />
                  {layout === "list" ? (
                    <PdfList
                      entries={visible}
                      sort={sort}
                      onSort={setSort}
                      actions={itemActions}
                      selection={selectionProps}
                      tree={tree}
                    />
                  ) : (
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-[22px] gap-y-6">
                      {visible.map(entry => (
                        <CoverTile
                          key={entry.id}
                          entry={entry}
                          actions={itemActions}
                          selection={selectionProps}
                          tree={tree}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </FadeScroll>

        {dragging && (
          <div className="border-accent bg-accent-soft/90 text-accent-text rounded-tau-lg pointer-events-none absolute inset-2.5 z-10 grid place-items-center border-2 border-dashed text-center">
            <div className="flex flex-col items-center gap-1.5">
              <FileDown className="size-7" strokeWidth={1.5} />
              <span className="text-[15px] font-semibold">{pdfText("upload.dropTitle")}</span>
              <span className="text-tau-meta text-ink-2">
                {tag
                  ? pdfText("import.inheritHint", { tag })
                  : shouldUpload
                    ? pdfText("upload.cloudHint")
                    : pdfText("upload.localHint")}
              </span>
            </div>
          </div>
        )}
      </div>

      <AddPdfDialog
        open={adding !== null}
        initialTab={adding ?? "local"}
        canUpload={canUpload}
        uploadOnImport={shouldUpload}
        onUploadOnImportChange={setUploadOnImport}
        onClose={() => setAdding(null)}
        onFiles={importFiles}
        onFolder={files => importScanned(scanDirectoryInput(files))}
        inheritTag={tag}
        onAddRemote={(url, fileName) => actions.addRemote(url, fileName, inheritTags)}
      />
      <FolderImportDialog
        files={folderImport}
        inherit={tag}
        onClose={() => setFolderImport(null)}
        onImport={items => {
          setFolderImport(null);
          void actions.importFiles(items, shouldUpload);
        }}
      />
      <PdfInfoDialog entry={editing} tree={tree} onClose={() => setEditing(null)} />
      <BatchDeleteDialog
        open={pendingDelete !== null && pendingDelete.length > 0}
        onOpenChange={open => {
          if (!open) setPendingDelete(null);
        }}
        title={
          pendingDelete && pendingDelete.length > 1
            ? pdfText("batch.deleteTitle", { count: pdfValue(pendingDelete.length) })
            : pdfText("file.deleteTitle")
        }
        context={tag ? tag : undefined}
        previewTitles={(pendingDelete ?? []).map(entry => entry.title)}
        totalCount={pendingDelete?.length ?? 0}
        loadImpact={async () => {
          const targets = pendingDelete ?? [];
          const totalAnnotations = targets.reduce((sum, e) => sum + e.annotationCount, 0);
          const hasLocal = targets.some(e => e.isLocal);
          const hasRemote = targets.some(e => !e.isLocal);
          const dangerPoints: string[] = [];
          if (targets.length > 1) {
            dangerPoints.push(
              pdfText("batch.deleteImpactItems", { count: pdfValue(targets.length) })
            );
          }
          dangerPoints.push(
            pdfText(totalAnnotations > 0 ? "file.deleteImpactCount" : "file.deleteImpact", {
              count: pdfValue(totalAnnotations),
            })
          );
          const safePoints: string[] = [];
          if (hasLocal) safePoints.push(pdfText("file.keepLocalCopy"));
          if (hasRemote) safePoints.push(pdfText("file.keepRemote"));
          return {
            dangerPoints,
            safeTitle: pdfText("batch.safeTitle"),
            safePoints,
            isDanger: true,
          };
        }}
        onExecute={async (onProgress, retryIds) => {
          const targets = (pendingDelete ?? []).filter(entry =>
            retryIds ? retryIds.includes(entry.id) : true
          );
          let succeededCount = 0;
          const failed: BatchDeleteFailure[] = [];
          let done = 0;
          for (const entry of targets) {
            try {
              await actions.remove(entry);
              succeededCount += 1;
            } catch (error) {
              console.error("[pdfs] 删除失败", error);
              failed.push({
                id: entry.id,
                title: entry.title,
                reason: error instanceof Error ? error.message : pdfText("feedback.deleteFailed"),
              });
            }
            done += 1;
            onProgress(done, targets.length);
          }
          if (failed.length > 0) {
            selection.replaceSelected(
              failed.map(item => Number(item.id)),
              true
            );
          } else if (selection.selecting) {
            selection.clear();
          }
          return { succeededCount, failed };
        }}
        onCompleted={succeededCount => {
          setPendingDelete(null);
          if (succeededCount > 1) {
            toast.success(pdfText("batch.deleted", { count: pdfValue(succeededCount) }));
          }
        }}
      />
    </div>
  );
}

async function copyLink(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(pdfText("feedback.linkCopied"));
  } catch {
    toast.error(pdfText("feedback.copyFailed"));
  }
}

function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  usePdfI18n();

  return (
    <h2 className="mb-3 flex items-baseline gap-2 px-0.5 text-[13.5px] font-semibold">
      {title}
      {hint && <small className="text-tau-sm text-ink-3 font-normal tabular-nums">{hint}</small>}
    </h2>
  );
}

function EmptyLibrary({ onPickFiles, onAddLink }: { onPickFiles(): void; onAddLink(): void }) {
  usePdfI18n();

  return (
    <div className="flex h-full min-h-[360px] flex-col items-center justify-center gap-2 px-5 text-center">
      <span className="bg-accent-soft text-accent-text mb-1.5 grid size-[52px] place-items-center rounded-[16px]">
        <FileText className="size-6" strokeWidth={1.5} />
      </span>
      <p className="text-ink-1 text-[15px] font-semibold">{pdfText("empty.title")}</p>
      <p className="text-tau-meta text-ink-2 max-w-[40ch]">{pdfText("empty.description")}</p>
      <div className="mt-2.5 flex gap-2">
        <Button variant="primary" size="sm" icon={FileUp} onClick={onPickFiles}>
          {pdfText("file.choose")}
        </Button>
        <Button variant="secondary" size="sm" icon={Link2} onClick={onAddLink}>
          {pdfText("file.addLink")}
        </Button>
      </div>
      <p className="text-tau-sm text-ink-3 mt-1.5">{pdfText("empty.dropHint")}</p>
    </div>
  );
}
