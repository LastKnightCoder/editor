import { useEffect, useState } from "react";
import { ArrowDownUp, ArrowUpRight, Check, CheckSquare, Highlighter, Search } from "lucide-react";
import type { LibrarySort, WebPageSummary } from "@tau/shared/browser-companion";
import { Button, cn, FilterPill, Input, Menu, Select, toast } from "@tau/ui";
import { hostOf, summarize, type LocalNotePage } from "../local";
import {
  useBatchImportNotebook,
  useLibraryPages,
  useNotebooks,
  type PagesFilter,
} from "../queries";
import { Badge, ColorBar, EmptyState, LoadMore, SiteMark } from "./parts";
import { formatTime, pageLabel, timeGroup } from "../helpers";
import { useLibraryI18n } from "../i18n";

const SORTS: LibrarySort[] = ["recent", "oldest", "most", "title"];
const MAX_BATCH_SELECT = 20;
const NEW_NOTEBOOK_VALUE = "__new__";

function PageRow({
  page,
  active,
  multiSelect,
  checked,
  notes,
  onSelect,
}: {
  page: WebPageSummary;
  active: boolean;
  multiSelect: boolean;
  checked: boolean;
  notes: LocalNotePage | undefined;
  onSelect: () => void;
}) {
  const context = useLibraryI18n();
  const { t, locale } = context;
  return (
    <button
      type="button"
      aria-current={multiSelect ? undefined : active}
      aria-pressed={multiSelect ? checked : undefined}
      onClick={onSelect}
      className={cn(
        "flex w-full gap-2.5 text-left transition-colors",
        multiSelect
          ? cn(
              "rounded-tau-md border px-2.5 py-2.5",
              checked
                ? "border-accent/35 bg-accent-soft/75"
                : "border-line-1/75 bg-surface/65 hover:bg-hover"
            )
          : cn("rounded-tau-sm px-2 py-2.5", active ? "bg-surface shadow-card" : "hover:bg-hover")
      )}
    >
      {multiSelect ? (
        <span
          aria-hidden
          className={cn(
            "mt-0.5 grid size-4 flex-none place-items-center rounded-[4px] border transition-colors",
            checked ? "border-accent bg-accent text-ink-inverse" : "border-line-1 bg-surface"
          )}
        >
          {checked && <Check size={11} strokeWidth={2.5} />}
        </span>
      ) : (
        <SiteMark host={page.host} className="mt-0.5" />
      )}
      <span className="min-w-0 flex-1">
        <span className="text-tau-body text-ink-1 line-clamp-2 font-semibold">
          {pageLabel(page)}
        </span>
        <span className="text-tau-sm text-ink-3 mt-1 flex items-center gap-2">
          {page.count > 0 && <ColorBar colors={page.colors} count={page.count} />}
          {page.count > 0 && (
            <span>
              {t("items", { count: page.count, amount: page.count.toLocaleString(locale) })}
            </span>
          )}
          {page.archives && page.archives.length > 0 && (
            <Badge tone="ok">{t(`archive.${page.archives[0].target}`)}</Badge>
          )}
          {notes && notes.draft !== null && <Badge tone="warn">{t("draft")}</Badge>}
          {notes && notes.saved.length > 0 && (
            <Badge tone="ok">
              {t("cards", {
                count: notes.saved.length,
                amount: notes.saved.length.toLocaleString(locale),
              })}
            </Badge>
          )}
          <span className="ml-auto flex-none">{formatTime(page.lastTime, context)}</span>
        </span>
        {page.renamed && <span className="text-tau-tiny text-ink-3">{t("renamed")}</span>}
      </span>
    </button>
  );
}

export function PageList({
  filter,
  query,
  online,
  canClip = online,
  canBatchNotebook = online,
  selected,
  notes,
  onQuery,
  onFilter,
  onSelect,
}: {
  /** 关键词由调用方防抖后放进 filter.query，这里是输入框的即时文字 */
  filter: PagesFilter;
  query: string;
  online: boolean;
  canClip?: boolean;
  canBatchNotebook?: boolean;
  selected: string | null;
  notes: Map<string, LocalNotePage>;
  onQuery: (query: string) => void;
  onFilter: (filter: PagesFilter) => void;
  onSelect: (page: WebPageSummary) => void;
}) {
  const { t } = useLibraryI18n();
  const pages = useLibraryPages(filter, online);
  const items = pages.data?.pages.flatMap(page => page.items) ?? [];
  const grouped = filter.sort === "recent" || filter.sort === "oldest";
  const filtering = !!(filter.query || filter.noted || filter.archived || filter.host);
  // 只有本机笔记、没有标注的页面不在 Tau 的列表里：列表加载完后接在末尾
  const listed = new Set(items.map(page => page.url));
  const keyword = filter.query?.toLowerCase();
  const noteOnly =
    pages.isPending || pages.hasNextPage || filter.noted || filter.archived
      ? []
      : [...notes.values()]
          .filter(page => !listed.has(page.url))
          .filter(page => !filter.host || hostOf(page.url) === filter.host)
          .filter(
            page =>
              !keyword ||
              `${page.title}\n${page.url}\n${page.draft ?? ""}`.toLowerCase().includes(keyword)
          )
          .map(page => summarize(page.url, page.title, [], page.updatedAt ?? 0));

  const [multiSelect, setMultiSelect] = useState(false);
  const [picked, setPicked] = useState<Map<string, WebPageSummary>>(() => new Map());
  const notebooksQuery = useNotebooks(canBatchNotebook && multiSelect);
  const batchImport = useBatchImportNotebook();
  const [targetNotebook, setTargetNotebook] = useState<string | null>(null);
  const [newNotebookTitle, setNewNotebookTitle] = useState("");

  useEffect(() => {
    if (targetNotebook !== null || !notebooksQuery.data) return;
    const first = notebooksQuery.data.notebooks[0];
    setTargetNotebook(first ? String(first.id) : NEW_NOTEBOOK_VALUE);
  }, [notebooksQuery.data, targetNotebook]);

  useEffect(() => {
    if (!canBatchNotebook && multiSelect) {
      setMultiSelect(false);
      setPicked(new Map());
      setTargetNotebook(null);
    }
  }, [canBatchNotebook, multiSelect]);

  const togglePicked = (page: WebPageSummary) => {
    setPicked(current => {
      const next = new Map(current);
      if (next.has(page.url)) {
        next.delete(page.url);
        return next;
      }
      if (next.size >= MAX_BATCH_SELECT) {
        toast.info(t("batch.limit", { max: MAX_BATCH_SELECT }));
        return current;
      }
      next.set(page.url, page);
      return next;
    });
  };

  const exitMultiSelect = () => {
    setMultiSelect(false);
    setPicked(new Map());
    setNewNotebookTitle("");
    setTargetNotebook(null);
  };

  const selectAllVisible = () => {
    const next = new Map<string, WebPageSummary>();
    for (const page of [...items, ...noteOnly].slice(0, MAX_BATCH_SELECT)) {
      next.set(page.url, page);
    }
    setPicked(next);
  };

  const submitBatch = async () => {
    if (picked.size === 0 || batchImport.isPending || !targetNotebook || !notebooksQuery.data)
      return;
    const isNew = targetNotebook === NEW_NOTEBOOK_VALUE;
    const title = newNotebookTitle.trim();
    if (isNew && !title) {
      toast.error(t("batch.titleRequired"));
      return;
    }
    try {
      await batchImport.mutateAsync({
        connectionId: notebooksQuery.data?.connectionId,
        ...(isNew ? { newNotebookTitle: title } : { notebookId: Number(targetNotebook) }),
        pages: [...picked.values()].map(page => ({
          url: page.url,
          title: pageLabel(page),
        })),
        openInTau: true,
      });
      exitMultiSelect();
    } catch {
      // mutation onError 已弹 toast
    }
  };

  return (
    <div className="border-line-1 flex min-h-0 w-[340px] flex-none flex-col border-r">
      <div className="flex flex-col gap-2 px-3.5 pt-3.5 pb-2">
        <Input
          lead={Search}
          clearable
          size="sm"
          placeholder={t("pages.search")}
          value={query}
          onChange={event => onQuery(event.target.value)}
        />
        <div className="flex items-center gap-1.5">
          <FilterPill
            active={!filter.noted && !filter.archived}
            label={t("all")}
            onClick={() => onFilter({ ...filter, noted: undefined, archived: undefined })}
          />
          <FilterPill
            active={!!filter.noted}
            label={t("noted")}
            onClick={() => onFilter({ ...filter, noted: filter.noted ? undefined : true })}
          />
          {canClip && (
            <FilterPill
              active={!!filter.archived}
              label={t("archived")}
              onClick={() => onFilter({ ...filter, archived: filter.archived ? undefined : true })}
            />
          )}
          <span className="flex-1" />
          {canBatchNotebook && (
            <button
              type="button"
              aria-pressed={multiSelect}
              onClick={() => (multiSelect ? exitMultiSelect() : setMultiSelect(true))}
              className={cn(
                "text-tau-sm rounded-tau-sm inline-flex h-6 items-center gap-1 px-2 transition-colors",
                multiSelect
                  ? "bg-accent-soft text-accent-text font-medium"
                  : "text-ink-2 hover:bg-hover"
              )}
            >
              <CheckSquare size={13} strokeWidth={1.8} />
              <span>{multiSelect ? t("batch.cancel") : t("batch.toggle")}</span>
            </button>
          )}
          {!multiSelect && (
            <Menu
              align="end"
              trigger={
                <button
                  type="button"
                  className="text-tau-sm text-ink-2 hover:bg-hover rounded-tau-sm inline-flex h-6 items-center gap-1 px-2"
                >
                  <ArrowDownUp size={13} strokeWidth={1.8} />
                  {t(`sort.${filter.sort}`)}
                </button>
              }
            >
              <Menu.RadioGroup
                value={filter.sort}
                onValueChange={sort => onFilter({ ...filter, sort: sort as LibrarySort })}
              >
                {SORTS.map(sort => (
                  <Menu.RadioItem key={sort} value={sort}>
                    {t(`sort.${sort}`)}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu>
          )}
        </div>
        {multiSelect && (
          <div className="text-tau-sm text-ink-3 flex items-center justify-between pt-0.5">
            <span>{t("batch.selected", { count: picked.size })}</span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                className="text-accent-text hover:underline"
                onClick={selectAllVisible}
              >
                {t("batch.selectAll")}
              </button>
              {picked.size > 0 && (
                <button
                  type="button"
                  className="text-ink-2 hover:text-ink-1"
                  onClick={() => setPicked(new Map())}
                >
                  {t("batch.clear")}
                </button>
              )}
            </div>
          </div>
        )}
        {filter.host && (
          <p className="text-tau-sm text-ink-3">
            {t("pages.host", { host: filter.host })}
            <button
              type="button"
              className="text-accent-text ml-2"
              onClick={() => onFilter({ ...filter, host: undefined })}
            >
              {t("pages.allSites")}
            </button>
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
        {pages.isPending ? null : items.length === 0 && noteOnly.length === 0 ? (
          <EmptyState icon={<Highlighter size={22} strokeWidth={1.6} />}>
            {filtering ? t("pages.noResults") : online ? t("pages.empty") : t("pages.noCache")}
          </EmptyState>
        ) : (
          <div className={multiSelect ? "space-y-2" : "space-y-0.5"}>
            {items.map((page, index) => {
              const group = grouped ? timeGroup(page.lastTime) : null;
              const showGroup =
                group && (index === 0 || timeGroup(items[index - 1].lastTime) !== group);
              return (
                <div key={page.url} className={multiSelect ? "space-y-2" : undefined}>
                  {showGroup && (
                    <p className="text-tau-sm text-ink-3 px-1.5 pt-2 pb-0.5">
                      {t(`group.${group}`)}
                    </p>
                  )}
                  <PageRow
                    page={page}
                    active={page.url === selected}
                    multiSelect={multiSelect}
                    checked={picked.has(page.url)}
                    notes={notes.get(page.url)}
                    onSelect={() => (multiSelect ? togglePicked(page) : onSelect(page))}
                  />
                </div>
              );
            })}
          </div>
        )}
        {noteOnly.length > 0 && (
          <div className={cn("mt-2", multiSelect ? "space-y-2" : "space-y-0.5")}>
            <p className="text-tau-sm text-ink-3 px-1.5 pt-1 pb-0.5">{t("pages.onlyNotes")}</p>
            {noteOnly.map(page => (
              <PageRow
                key={page.url}
                page={page}
                active={page.url === selected}
                multiSelect={multiSelect}
                checked={picked.has(page.url)}
                notes={notes.get(page.url)}
                onSelect={() => (multiSelect ? togglePicked(page) : onSelect(page))}
              />
            ))}
          </div>
        )}
        <LoadMore
          hasMore={!!pages.hasNextPage}
          loading={pages.isFetchingNextPage}
          onClick={() => void pages.fetchNextPage()}
        />
      </div>
      {multiSelect && picked.size > 0 && (
        <div className="border-line-1 bg-surface space-y-2 border-t p-3">
          <div className="text-tau-sm text-ink-2 font-medium">
            {t("batch.barTitle", { count: picked.size })}
          </div>
          <Select
            aria-label={t("batch.notebookLabel")}
            size="sm"
            value={targetNotebook}
            onValueChange={setTargetNotebook}
            options={[
              ...(notebooksQuery.data?.notebooks ?? []).map(notebook => ({
                value: String(notebook.id),
                label: notebook.title,
              })),
              { value: NEW_NOTEBOOK_VALUE, label: t("batch.newNotebook") },
            ]}
          />
          {targetNotebook === NEW_NOTEBOOK_VALUE && (
            <Input
              size="sm"
              placeholder={t("batch.titlePlaceholder")}
              value={newNotebookTitle}
              onChange={event => setNewNotebookTitle(event.target.value)}
            />
          )}
          <Button
            variant="primary"
            size="sm"
            icon={ArrowUpRight}
            className="w-full"
            disabled={batchImport.isPending || !targetNotebook || !notebooksQuery.data}
            onClick={() => void submitBatch()}
          >
            {batchImport.isPending ? t("batch.importing") : t("batch.confirm")}
          </Button>
        </div>
      )}
    </div>
  );
}
