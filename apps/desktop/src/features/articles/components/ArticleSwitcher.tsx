/**
 * 文章速切器（Switcher：列表能力收敛为单一入口）。
 * 经 usePageBreadcrumb 挂在标题栏面包屑位（「文章 / [速切器]」）。
 * 浮层 = Popover 承载（Esc/外点走浮层 LIFO 仲裁）：搜索 + 置顶组 + 按月分组，
 * 触底加载更多；条目 hover ⋯ 承接 置顶/导出（MD·图片·EPUB·PDF）/窗口打开/删除。
 */

import { useArticlesI18n } from "../i18n";
import { useMemo, useState } from "react";
import {
  ChevronDown,
  Download,
  FileText,
  MonitorUp,
  MoreHorizontal,
  Pin,
  Search,
  Star,
  Trash2,
} from "lucide-react";
import type { ArticlePageItem, IArticle } from "@/types";
import { isElectron } from "@/electron";
import { findOneArticle, openArticleInNewWindow } from "@/commands/article";
import useSettingStore from "@/stores/useSettingStore";
import { ContentDocumentImageExportModal } from "@/components/ContentExportModal/ContentDocumentImageExportModal";
import EpubExportModal from "@/components/EpubExportModal";
import { PdfExportModal } from "@/components/PdfExportModal";
import { IconButton, Menu, Popover, cn } from "@tau/ui";

import { ARTICLE_PAGE_SIZE, bucketByMonths, useArticleFeed, useArticleMutations } from "../queries";
import { formatSwitcherDate } from "../format";
import { ArticleMonthLabel } from "./ArticleMonthLabel";
import { exportContentAsWord, exportContentAsMarkdown } from "@/services/content-transfer";
import { useVideoDeleteImpact } from "@/features/video-note-share/components/VideoDeleteImpact";

type ExportState =
  | { kind: "image"; article: Pick<IArticle, "id" | "contentId" | "title"> }
  | { kind: "epub" | "pdf"; article: IArticle };

interface ArticleSwitcherProps {
  currentId: number;
  currentTitle: string;
  onOpenArticle: (id: number) => void;
  /** 删除的是当前打开的文章：调用方需后退 */
  onDeleteCurrent: () => void;
}

export function ArticleSwitcher({
  currentId,
  currentTitle,
  onOpenArticle,
  onDeleteCurrent,
}: ArticleSwitcherProps) {
  const { t, locale } = useArticlesI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pendingDelete, setPendingDelete] = useState<ArticlePageItem | null>(null);
  const videoDelete = useVideoDeleteImpact(
    pendingDelete?.contentId ? { kind: "content", id: pendingDelete.contentId } : null
  );
  const [exportState, setExportState] = useState<ExportState | null>(null);

  const feed = useArticleFeed({
    tag: "",
    keyword: "",
    sort: "updated",
    pageSize: ARTICLE_PAGE_SIZE.grid,
  });
  const { toggleTop, remove } = useArticleMutations();
  const databaseName = useSettingStore(state => state.setting.database.active);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return feed.items;
    return feed.items.filter(item => item.title.toLowerCase().includes(q));
  }, [feed.items, query]);

  const tops = useMemo(() => filtered.filter(item => item.isTop), [filtered]);
  const months = useMemo(() => bucketByMonths(filtered.filter(item => !item.isTop)), [filtered]);

  const handleExportFile = async (item: ArticlePageItem, save: typeof exportContentAsMarkdown) => {
    const full = await findOneArticle(item.id);
    if (full) {
      await save({
        title: full.title || `文章-${full.id}`,
        content: full.content,
        contentId: full.contentId,
      });
    }
  };

  const openExportModal = async (item: ArticlePageItem, kind: ExportState["kind"]) => {
    if (kind === "image" && item.contentId) {
      setExportState({
        kind,
        article: { id: item.id, contentId: item.contentId, title: item.title },
      });
      return;
    }
    const article = await findOneArticle(item.id);
    if (article) setExportState({ article, kind });
  };

  const handleDelete = async (item: ArticlePageItem) => {
    await remove(item.id);
    setPendingDelete(null);
    if (item.id === currentId) onDeleteCurrent();
  };

  const renderRow = (item: ArticlePageItem) => (
    <div
      key={item.id}
      /* hover 与行内 ⋯ 菜单展开时铺底色（菜单打开后鼠标移出，行仍保持选中态） */
      className="group/row rounded-tau-sm hover:bg-hover has-[[aria-expanded=true]]:bg-hover relative flex h-8 items-center px-2 transition-colors duration-100"
    >
      <button
        type="button"
        onClick={() => {
          setOpen(false);
          if (item.id !== currentId) onOpenArticle(item.id);
        }}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px] leading-snug group-hover/row:pr-5 group-has-[[aria-expanded=true]]/row:pr-5",
          item.id === currentId
            ? "text-accent-text font-medium"
            : "text-ink-2 group-hover/row:text-ink-1"
        )}
      >
        {item.isTop && (
          <Pin className="fill-accent text-accent size-[11px] shrink-0" strokeWidth={1.75} />
        )}
        <span className="truncate">{item.title || t("fallback", { id: item.id })}</span>
        <span className="text-ink-3 ml-auto shrink-0 text-[10.5px] tabular-nums group-hover/row:hidden group-has-[[aria-expanded=true]]/row:hidden">
          {formatSwitcherDate(item.updateTime, locale)}
        </span>
      </button>
      <Menu
        align="end"
        trigger={
          <IconButton
            title={t("switch.actions")}
            className="absolute top-1/2 right-1 size-5 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 aria-expanded:opacity-100"
          >
            <MoreHorizontal className="size-[14px]" strokeWidth={1.75} />
          </IconButton>
        }
      >
        <Menu.Item
          icon={<Star className="size-[15px]" strokeWidth={1.75} />}
          onSelect={() => void toggleTop(item.id, !item.isTop)}
        >
          {t(item.isTop ? "action.unpin" : "action.pin")}
        </Menu.Item>
        <Menu.Submenu
          label={t("action.export")}
          icon={<Download className="size-[15px]" strokeWidth={1.75} />}
        >
          <Menu.Item onSelect={() => void handleExportFile(item, exportContentAsMarkdown)}>
            {t("export.markdown")}
          </Menu.Item>
          <Menu.Item onSelect={() => void handleExportFile(item, exportContentAsWord)}>
            {t("export.word")}
          </Menu.Item>
          <Menu.Item onSelect={() => void openExportModal(item, "image")}>
            {t("export.image")}
          </Menu.Item>
          <Menu.Item onSelect={() => void openExportModal(item, "epub")}>EPUB</Menu.Item>
          <Menu.Item onSelect={() => void openExportModal(item, "pdf")}>PDF</Menu.Item>
        </Menu.Submenu>
        {isElectron && databaseName && (
          <Menu.Item
            icon={<MonitorUp className="size-[15px]" strokeWidth={1.75} />}
            onSelect={() => void openArticleInNewWindow(databaseName, item.id)}
          >
            {t("action.window")}
          </Menu.Item>
        )}
        <Menu.Separator />
        <Menu.Item
          danger
          icon={<Trash2 className="size-[15px]" strokeWidth={1.75} />}
          onSelect={() => setPendingDelete(item)}
        >
          {t("action.delete")}
        </Menu.Item>
      </Menu>
    </div>
  );

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        placement="bottom-start"
        arrow={false}
        className="w-[400px]"
        trigger={
          <button
            type="button"
            title={t("switch.title")}
            className="rounded-tau-sm text-ink-2 hover:bg-hover hover:text-ink-1 flex max-w-[280px] min-w-0 items-center gap-1.5 px-1.5 py-0.5 text-[11.5px] transition-colors"
          >
            <FileText className="size-[13px] shrink-0" strokeWidth={1.75} />
            <span className="truncate">{currentTitle || t("untitled")}</span>
            <ChevronDown
              className={cn(
                "ease-tau-out size-3 shrink-0 transition-transform duration-150",
                open && "rotate-180"
              )}
              strokeWidth={1.75}
            />
          </button>
        }
      >
        <div className="flex items-center gap-2 px-3.5 pt-3 pb-2">
          <Search className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
          <input
            data-autofocus
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={t("search.placeholder")}
            aria-label={t("search")}
            className="text-tau-meta text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent outline-none"
          />
        </div>
        <Popover.Body>
          <div
            className={cn(
              "-mr-4 flex max-h-[380px] flex-col overflow-y-auto border-r-[10px] border-r-transparent pr-1.5",
              /* 轨道上下内缩：滑块行程与首个月份标题文字顶 / 末条目文字底对齐 */
              "[&::-webkit-scrollbar-track]:mb-2 [&::-webkit-scrollbar-track]:mt-3"
            )}
            onScroll={event => {
              const el = event.currentTarget;
              if (
                feed.hasMore &&
                !feed.loadingMore &&
                el.scrollHeight - el.scrollTop - el.clientHeight < 80
              ) {
                feed.loadMore();
              }
            }}
          >
            {tops.length > 0 && (
              <div className="text-ink-3 px-3.5 pt-2 pb-1 text-[11px]">{t("action.pin")}</div>
            )}
            {tops.map(renderRow)}
            {months.map(month => (
              <div key={month.key}>
                <div className="text-ink-3 px-3.5 pt-2 pb-1 text-[11px]">
                  <ArticleMonthLabel
                    year={month.year}
                    month={month.month}
                    yearClassName="ml-1 text-[10px] tabular-nums"
                  />
                </div>
                {month.items.map(renderRow)}
              </div>
            ))}
            {filtered.length === 0 && (
              <div className="text-tau-meta text-ink-3 px-3.5 py-8 text-center">
                {t(feed.loading ? "loading" : "switch.empty")}
              </div>
            )}
            {feed.loadingMore && (
              <div className="text-tau-sm text-ink-3 px-3.5 py-2 text-center">{t("loading")}</div>
            )}
          </div>
        </Popover.Body>

        {pendingDelete && (
          <Popover.Footer>
            <span className="text-tau-sm text-ink-2">
              {t("delete.question", { title: pendingDelete.title || `#${pendingDelete.id}` })}
              {videoDelete.description}
            </span>
            <button
              type="button"
              onClick={() => setPendingDelete(null)}
              className="text-tau-sm rounded-tau-sm text-ink-3 hover:bg-hover hover:text-ink-1 px-2 py-1"
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              onClick={() => void handleDelete(pendingDelete)}
              disabled={!videoDelete.ready}
              className="text-tau-sm rounded-tau-sm bg-danger text-ink-inverse px-2.5 py-1 font-medium hover:opacity-90"
            >
              {t("delete.confirm")}
            </button>
          </Popover.Footer>
        )}
      </Popover>

      {exportState?.kind === "image" && (
        <ContentDocumentImageExportModal
          open
          onClose={() => setExportState(null)}
          source={{
            contentId: exportState.article.contentId,
            sourceType: "article",
            sourceId: exportState.article.id,
          }}
          title={exportState.article.id === currentId ? currentTitle : exportState.article.title}
        />
      )}
      {exportState && exportState.kind !== "image" && (
        <>
          <EpubExportModal
            open={exportState.kind === "epub"}
            onClose={() => setExportState(null)}
            content={exportState.article.content}
            title={exportState.article.title || `文章 #${exportState.article.id}`}
          />
          <PdfExportModal
            visible={exportState.kind === "pdf"}
            onClose={() => setExportState(null)}
            content={exportState.article.content}
            title={exportState.article.title || `文章 #${exportState.article.id}`}
          />
        </>
      )}
    </>
  );
}
