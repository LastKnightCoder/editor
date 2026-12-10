import type { BatchDeleteFailure } from "../../../../shared/batch-deletion";
/**
 * PDF 列表：一整张纸——页头（标题 / 标签路径 · 统计 · 搜索 · 添加）→ 阅读状态 chips
 * → 来源 / 排序下拉 + 封面⇄列表 → 多选工具条 →「最近打开」续读行 → 全部文件。
 * 侧栏标签树经页面参数 id 收窄；整页可拖入 PDF 或文件夹导入（继承当前标签，文件夹映射层级标签）。
 * 点文件进入 pdf-detail；本地文件缺缩略图时在后台补生成。
 */

import { pdfText, pdfValue, usePdfI18n } from "../i18n";
import { ebookText, useEbookI18n } from "@/features/ebooks/i18n";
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
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { hasRemoteUploadTarget } from "@/services/resource-upload";
import type { PdfReadingStatus } from "@/types";
import {
  PDF_SORTS,
  PDF_SOURCES,
  PDF_STATUS_FILTERS,
  entryFormat,
  entrySelectionKey,
  isEbookEntry,
  matchFormat,
  matchQuery,
  matchSource,
  matchStatus,
  matchTag,
  recentEntries,
  sortEntries,
  tagLeaf,
  type BookFormat,
  type BookFormatFilter,
  type PdfEntry,
  type PdfSort,
  type PdfSource,
  type PdfStatusFilter,
} from "../model";
import { copyBibtex } from "../bibtex";
import {
  isPdfFile,
  usePdfActions,
  usePdfLibrary,
  usePdfTagTree,
  type PdfImportItem,
} from "../queries";
import { isEbookFile, isTxtFile } from "@/features/ebooks/model";
import { useEbookActions, useEbookLibrary } from "@/features/ebooks/queries";
import { EbookInfoDialog } from "@/features/ebooks/components/EbookInfoDialog";
import {
  TxtSplitDialog,
  type TxtSplitSourceFile,
} from "@/features/ebooks/components/TxtSplitDialog";
import { useTxtSplitPrefs } from "@/features/ebooks/txtSplitPrefs";
import { DEFAULT_TXT_PARSE_OPTIONS } from "@tau/epub-engine";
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
  useEbookI18n();
  const { t: tList } = useListI18n();

  const { navigator } = usePage();
  const params = usePageParams<{ id?: string }>();
  const tag = params.id || null;
  const activeDb = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(activeDb);
  const { entries: pdfEntries, loading: pdfLoading } = usePdfLibrary();
  const { entries: ebookEntries, loading: ebookLoading } = useEbookLibrary();
  const { tree } = usePdfTagTree();
  const pdfActions = usePdfActions();
  const ebookActions = useEbookActions();
  const { layout, sort, uploadOnImport, setLayout, setSort, setUploadOnImport } = usePdfPrefs();
  const canUpload = useSettingStore(state => hasRemoteUploadTarget(state.setting.imageBed));
  const shouldUpload = canUpload && uploadOnImport;

  const [formatFilter, setFormatFilter] = useState<BookFormatFilter>("all");
  const [status, setStatus] = useState<PdfStatusFilter>("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [source, setSource] = useState<PdfSource>("all");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<"local" | "remote" | null>(null);
  const [folderImport, setFolderImport] = useState<ScannedPdf[] | null>(null);
  const [pendingTxtImport, setPendingTxtImport] = useState<{
    items: PdfImportItem[];
    sources: TxtSplitSourceFile[];
  } | null>(null);
  const txtReadRequest = useRef(0);
  useEffect(() => {
    txtReadRequest.current += 1;
    setPendingTxtImport(null);
    setFolderImport(null);
    return () => {
      txtReadRequest.current += 1;
    };
  }, [activeDb, connectionId]);
  const closeTxtImport = () => {
    txtReadRequest.current += 1;
    setPendingTxtImport(null);
  };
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

  const all = useMemo(
    () => [...(pdfEntries ?? []), ...(ebookEntries ?? [])],
    [pdfEntries, ebookEntries]
  );
  const availableFormats = useMemo<BookFormat[]>(() => {
    const extras = new Set<BookFormat>();
    for (const item of all) {
      const fmt = entryFormat(item);
      if (fmt !== "pdf" && fmt !== "epub") extras.add(fmt);
    }
    return ["pdf", "epub", ...extras];
  }, [all]);
  /** 标签 + 格式 + 来源 + 搜索，不含状态：状态 chips 的计数基于它 */
  const scoped = useMemo(
    () =>
      all.filter(
        e =>
          matchTag(e, tag) &&
          matchFormat(e, formatFilter) &&
          matchSource(e, source) &&
          matchQuery(e, query)
      ),
    [all, tag, formatFilter, source, query]
  );
  const visible = useMemo(
    () =>
      sortEntries(
        scoped.filter(e => matchStatus(e, status, Boolean(tag) && includeArchived)),
        sort
      ),
    [scoped, status, tag, includeArchived, sort]
  );
  const visibleKeys = useMemo(() => visible.map(entrySelectionKey), [visible]);
  const selectedEntriesRef = useRef<PdfEntry[]>([]);
  const requestDelete = (targets: PdfEntry[], source: "item-menu" | "batch-bar" | "keyboard") => {
    if (targets.length === 0) return;
    console.info("[pdf-delete] request", {
      databaseName: activeDb,
      source,
      count: targets.length,
      targetIds: targets.slice(0, 20).map(entrySelectionKey),
    });
    setPendingDelete(targets);
  };
  const selection = useBatchSelection<string>(visibleKeys, {
    scopeKey: activeDb,
    shortcutsEnabled: !editing && !pendingDelete && !adding && !folderImport && !pendingTxtImport,
    onRequestDelete: () => {
      requestDelete(selectedEntriesRef.current, "keyboard");
    },
  });
  const selectedEntries = useMemo(
    () => visible.filter(e => selection.selected.has(entrySelectionKey(e))),
    [visible, selection.selected]
  );
  selectedEntriesRef.current = selectedEntries;
  const recent = useMemo(() => recentEntries(all.filter(e => e.status !== "archived")), [all]);
  const readingCount = useMemo(() => all.filter(e => e.status === "reading").length, [all]);
  const unsortedCount = useMemo(() => all.filter(e => matchStatus(e, "unsorted")).length, [all]);

  // 本地 PDF 缺缩略图：后台串行补生成（EPUB 封面在导入时由主进程直接解析）
  useEffect(() => {
    for (const e of all) {
      if (!isEbookEntry(e) && e.isLocal && !e.fileMissing && !e.thumbnailUrl)
        enqueueThumbnail(e.id, e.raw.filePath);
    }
  }, [all]);

  const inheritTags = tag ? [tag] : [];
  const importUnifiedItems = (items: PdfImportItem[]) => {
    const request = ++txtReadRequest.current;
    setPendingTxtImport(null);
    const pdfItems = items.filter(({ file }) => isPdfFile(file));
    const ebookItems = items.filter(({ file }) => isEbookFile(file));
    if (pdfItems.length === 0 && ebookItems.length === 0) {
      toast.warning(ebookText("validation.supportedOnly"));
      return;
    }
    const unconfiguredTxts = ebookItems.filter(
      item => isTxtFile(item.file) && !item.parseOptions?.txt
    );
    const readyEbooks = ebookItems.filter(
      item => !isTxtFile(item.file) || Boolean(item.parseOptions?.txt)
    );

    if (pdfItems.length > 0) void pdfActions.importFiles(pdfItems, shouldUpload);
    if (readyEbooks.length > 0) void ebookActions.importFiles(readyEbooks, shouldUpload);

    if (unconfiguredTxts.length > 0) {
      const skipDialog = useTxtSplitPrefs.getState().skipSingleTxtDialog;
      if (skipDialog && unconfiguredTxts.length === 1) {
        void ebookActions.importFiles(
          [
            {
              ...unconfiguredTxts[0],
              parseOptions: { txt: DEFAULT_TXT_PARSE_OPTIONS },
            },
          ],
          shouldUpload
        );
        return;
      }
      void (async () => {
        try {
          const sources: TxtSplitSourceFile[] = [];
          for (let i = 0; i < unconfiguredTxts.length; i += 1) {
            const f = unconfiguredTxts[i].file;
            const bytes = new Uint8Array(await f.arrayBuffer());
            if (request !== txtReadRequest.current) return;
            sources.push({
              id: String(i),
              fileName: f.name,
              bytes,
              initialOptions: DEFAULT_TXT_PARSE_OPTIONS,
            });
          }
          if (request === txtReadRequest.current)
            setPendingTxtImport({ items: unconfiguredTxts, sources });
        } catch (error) {
          if (request !== txtReadRequest.current) return;
          console.error("[ebooks] 读取 TXT 预览失败", error);
          toast.error(pdfText("feedback.addFailed"));
        }
      })();
    }
  };
  const importFiles = (files: File[]) =>
    importUnifiedItems(files.map(file => ({ file, tags: inheritTags })));
  const importScanned = (scanned: ScannedPdf[]) => {
    if (!scanned.length) {
      toast.warning(ebookText("validation.supportedOnly"));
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

  const splitTargets = (targets: PdfEntry[]) => ({
    pdfIds: targets.filter(e => !isEbookEntry(e)).map(e => e.id),
    ebookIds: targets.filter(e => isEbookEntry(e)).map(e => e.id),
  });

  const setStatusFor = (targets: PdfEntry[], next: PdfReadingStatus | "unarchive") =>
    runBatch(async () => {
      const before = targets.map(e => ({ id: e.id, ebook: isEbookEntry(e), status: e.status }));
      const { pdfIds, ebookIds } = splitTargets(targets);
      await Promise.all([
        pdfIds.length ? pdfActions.batchUpdate({ ids: pdfIds, readingStatus: next }) : null,
        ebookIds.length ? ebookActions.batchUpdate({ ids: ebookIds, readingStatus: next }) : null,
      ]);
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
              for (const st of new Set(before.map(b => b.status))) {
                const pIds = before.filter(b => !b.ebook && b.status === st).map(b => b.id);
                const eIds = before.filter(b => b.ebook && b.status === st).map(b => b.id);
                await Promise.all([
                  pIds.length ? pdfActions.batchUpdate({ ids: pIds, readingStatus: st }) : null,
                  eIds.length ? ebookActions.batchUpdate({ ids: eIds, readingStatus: st }) : null,
                ]);
              }
            }),
        },
      });
    });

  const toggleTagFor = (targets: PdfEntry[], tagPath: string, add: boolean) =>
    runBatch(async () => {
      const { pdfIds, ebookIds } = splitTargets(targets);
      const patch = add ? { addTags: [tagPath] } : { removeTags: [tagPath] };
      await Promise.all([
        pdfIds.length ? pdfActions.batchUpdate({ ids: pdfIds, ...patch }) : null,
        ebookIds.length ? ebookActions.batchUpdate({ ids: ebookIds, ...patch }) : null,
      ]);
    });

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
      for (const entry of todo) {
        if (isEbookEntry(entry)) await ebookActions.buildIndex(entry);
        else await pdfActions.buildIndex(entry);
      }
    })();
  };

  const itemActions: PdfItemActions = {
    onOpen: e =>
      isEbookEntry(e)
        ? navigator.push("ebook-detail", { bookId: e.id })
        : navigator.push("pdf-detail", { pdfId: e.id }),
    onInfo: setEditing,
    onUpload: canUpload
      ? e => void (isEbookEntry(e) ? ebookActions.uploadToCloud(e) : pdfActions.uploadToCloud(e))
      : undefined,
    onCopyLink: e => void copyLink(e.raw.remoteUrl),
    onReveal: e => void (isEbookEntry(e) ? ebookActions.reveal(e) : pdfActions.reveal(e)),
    onBuildIndex: e => {
      toast.info(
        isEbookEntry(e)
          ? ebookText("feedback.indexStarted", { title: e.title })
          : pdfText("feedback.indexStarted", { title: pdfValue(e.title) })
      );
      void (isEbookEntry(e) ? ebookActions.buildIndex(e) : pdfActions.buildIndex(e));
    },
    onRelocate: e => void (isEbookEntry(e) ? ebookActions.relocate(e) : pdfActions.relocate(e)),
    onDelete: e => requestDelete([e], "item-menu"),
    onSetStatus: (e, next) => void setStatusFor([e], next),
    onToggleTag: (e, tagPath, add) => void toggleTagFor([e], tagPath, add),
    onCopyBibtex: e => void copyBibtex([e]),
  };
  const selectionProps: PdfSelection = {
    selecting: selection.selecting,
    selected: selection.selected,
    onToggle: (entry, event) => selection.toggle(entrySelectionKey(entry), event.shiftKey),
    onEnterWith: entry => selection.enterWith(entrySelectionKey(entry)),
    onToggleAll: selection.toggleAll,
  };

  if (pdfLoading && ebookLoading) return <Loading />;

  const filtering =
    Boolean(tag) ||
    formatFilter !== "all" ||
    status !== "all" ||
    source !== "all" ||
    query.trim().length > 0;
  const sortLabel = pdfText(`sort.${sort}`);
  const statusCount = (s: PdfStatusFilter) => scoped.filter(e => matchStatus(e, s)).length;
  const archivedInTag =
    tag && status === "all" && !includeArchived
      ? scoped.filter(e => e.status === "archived").length
      : 0;
  const allVisibleSelected =
    visible.length > 0 && visible.every(entry => selection.selected.has(entrySelectionKey(entry)));
  const clearFilters = () => {
    setQuery("");
    setFormatFilter("all");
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
          const request = ++txtReadRequest.current;
          void scanDataTransfer(e.dataTransfer)
            .then(scanned => {
              if (request === txtReadRequest.current) importScanned(scanned);
            })
            .catch(error => {
              if (request !== txtReadRequest.current) return;
              console.error("[ebooks] 扫描导入文件失败", error);
              toast.error(pdfText("feedback.addFailed"));
            });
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
                    {ebookText("library.title")} /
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
                ebookText("library.title")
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
                  {ebookText("library.add")}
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
                <span className="bg-line-1 mx-1 h-4 w-px shrink-0" aria-hidden />
                <FilterPill
                  active={formatFilter === "all"}
                  onClick={() => setFormatFilter("all")}
                  label={ebookText("library.formatAll")}
                />
                {availableFormats.map(fmt => (
                  <FilterPill
                    key={fmt}
                    active={formatFilter === fmt}
                    onClick={() => setFormatFilter(fmt)}
                    label={
                      fmt === "pdf"
                        ? ebookText("library.formatPdf")
                        : fmt === "epub"
                          ? ebookText("library.formatEpub")
                          : fmt.toUpperCase()
                    }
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
                onCopyBibtex={() => void copyBibtex(selectedEntries.filter(e => !isEbookEntry(e)))}
                onDelete={() => requestDelete(selectedEntries, "batch-bar")}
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
                            key={entrySelectionKey(entry)}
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
                        : ebookText("library.emptyFiltered")}
                    </p>
                    <p className="text-tau-sm text-ink-3">
                      {status === "unsorted" && !query.trim()
                        ? ebookText("library.emptyUnsortedHint")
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
                          key={entrySelectionKey(entry)}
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
              <span className="text-[15px] font-semibold">{ebookText("library.dropTitle")}</span>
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
        onAddRemote={(url, fileName) =>
          /\.(epub|mobi|azw3|txt)$/i.test(fileName)
            ? ebookActions.addRemote(url, fileName, inheritTags)
            : pdfActions.addRemote(url, fileName, inheritTags)
        }
      />
      <FolderImportDialog
        files={folderImport}
        inherit={tag}
        onClose={() => setFolderImport(null)}
        onImport={items => {
          setFolderImport(null);
          importUnifiedItems(items);
        }}
      />
      <PdfInfoDialog
        entry={editing && !isEbookEntry(editing) ? editing : null}
        tree={tree}
        onClose={() => setEditing(null)}
      />
      <EbookInfoDialog
        entry={editing && isEbookEntry(editing) ? editing : null}
        tree={tree}
        onClose={() => setEditing(null)}
      />
      <BatchDeleteDialog
        open={pendingDelete !== null && pendingDelete.length > 0}
        onOpenChange={open => {
          if (!open) {
            console.info("[pdf-delete] confirmation.closed", {
              databaseName: activeDb,
              count: pendingDelete?.length ?? 0,
            });
            setPendingDelete(null);
          }
        }}
        title={
          pendingDelete && pendingDelete.length > 1
            ? ebookText("library.deleteBatchTitle", { count: pendingDelete.length })
            : ebookText("library.deleteTitle")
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
            dangerPoints.push(ebookText("library.deleteBatchImpact", { count: targets.length }));
          }
          dangerPoints.push(
            totalAnnotations > 0
              ? ebookText("library.deleteImpactCount", { count: totalAnnotations })
              : ebookText("library.deleteImpact")
          );
          const safePoints: string[] = [];
          if (hasLocal) safePoints.push(pdfText("file.keepLocalCopy"));
          if (hasRemote) safePoints.push(pdfText("file.keepRemote"));
          console.info("[pdf-delete] confirmation.ready", {
            databaseName: activeDb,
            count: targets.length,
            annotationCount: totalAnnotations,
            localCount: targets.filter(entry => entry.isLocal).length,
            missingCount: targets.filter(entry => entry.fileMissing).length,
          });
          return {
            dangerPoints,
            safeTitle: pdfText("batch.safeTitle"),
            safePoints,
            isDanger: true,
          };
        }}
        onExecute={async (onProgress, retryIds) => {
          const startedAt = Date.now();
          const targets = (pendingDelete ?? []).filter(entry =>
            retryIds ? retryIds.includes(entrySelectionKey(entry)) : true
          );
          console.info("[pdf-delete] execute.start", {
            databaseName: activeDb,
            count: targets.length,
            retry: retryIds !== undefined,
            targetIds: targets.slice(0, 20).map(entrySelectionKey),
          });
          let succeededCount = 0;
          const failed: BatchDeleteFailure[] = [];
          let done = 0;
          for (const entry of targets) {
            try {
              if (isEbookEntry(entry)) await ebookActions.remove(entry);
              else await pdfActions.remove(entry);
              succeededCount += 1;
            } catch (error) {
              console.error(
                "[pdf-delete] item.failed",
                { databaseName: activeDb, targetId: entrySelectionKey(entry) },
                error
              );
              failed.push({
                id: entrySelectionKey(entry),
                title: entry.title,
                reason: error instanceof Error ? error.message : pdfText("feedback.deleteFailed"),
              });
            }
            done += 1;
            onProgress(done, targets.length);
          }
          if (failed.length > 0) {
            selection.replaceSelected(
              failed.map(item => String(item.id)),
              true
            );
          } else if (selection.selecting) {
            selection.clear();
          }
          console.info("[pdf-delete] execute.done", {
            databaseName: activeDb,
            succeededCount,
            failedCount: failed.length,
            failedIds: failed.slice(0, 20).map(item => item.id),
            elapsedMs: Date.now() - startedAt,
          });
          return { succeededCount, failed };
        }}
        onCompleted={succeededCount => {
          setPendingDelete(null);
          if (succeededCount > 1) {
            toast.success(pdfText("batch.deleted", { count: pdfValue(succeededCount) }));
          }
        }}
      />
      <TxtSplitDialog
        open={Boolean(pendingTxtImport)}
        mode="import"
        sources={pendingTxtImport?.sources ?? []}
        onClose={closeTxtImport}
        onConfirm={({ optionsById }) => {
          if (!pendingTxtImport) return;
          const configured: PdfImportItem[] = pendingTxtImport.items.map((item, idx) => ({
            ...item,
            parseOptions: {
              txt: optionsById[String(idx)] ?? DEFAULT_TXT_PARSE_OPTIONS,
            },
          }));
          closeTxtImport();
          void ebookActions.importFiles(configured, shouldUpload);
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
      <p className="text-tau-sm text-ink-3 mt-1.5">{ebookText("library.emptyDropHint")}</p>
    </div>
  );
}
