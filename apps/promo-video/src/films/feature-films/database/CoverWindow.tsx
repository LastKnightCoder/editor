/**
 * B 站封面用的数据库窗口：提供成品表格（含关联、进度条、资料胶囊与高亮）与交互图表下钻两扇窗口，
 * 直接复用成片组件与真实主题 token。
 */
import { AppWindow } from "../../../app-kit/AppWindow";
import { ChartView, DbWorkspace, TableView, type DbCol, type DbRow, type ViewTab } from "../../../app-kit/pages/DatabasePromoPage";
import { BOOKS, CONTENT_LINKS, DB, formatProgress } from "../../../mock/database";
import { FEATURE_WINDOW } from "../../../mock/videonote";

const TABS: ViewTab[] = [
  { key: "table", name: "表格", kind: "table" },
  { key: "kanban", name: "看板", kind: "kanban" },
  { key: "timeline", name: "时间轴", kind: "timeline" },
  { key: "gallery", name: "画廊", kind: "gallery" },
  { key: "calendar", name: "日历", kind: "calendar" },
  { key: "chart", name: "图表", kind: "chart" },
];

const COLS: DbCol[] = [
  { key: "title", title: "书名", type: "text", width: 190 },
  { key: "themes", title: "主题", type: "multiSelect", width: 170 },
  { key: "status", title: "状态", type: "select", width: 92 },
  { key: "rating", title: "评分", type: "rating", width: 112 },
  { key: "pages", title: "页数", type: "number", width: 82 },
  { key: "author", title: "作者", type: "relation", width: 132 },
  { key: "progress", title: "阅读进度", type: "formula", width: 136 },
  { key: "links", title: "相关资料", type: "contentLink", width: 256 },
];

const COVER_BOOKS = BOOKS.map(b => (b.id === "deep" ? { ...b, links: CONTENT_LINKS } : b));

const ROWS: DbRow[] = COVER_BOOKS.map(b => ({
  id: b.id,
  hasNote: Boolean(b.note),
  highlight: b.status === "在读" && b.plan[1] <= 22 ? "red" : undefined,
  cells: {
    title: b.title,
    themes: b.themes,
    status: b.status,
    rating: b.rating,
    pages: b.pages,
    author: b.author,
    progress: formatProgress(b.read, b.pages),
    links: b.links,
  },
}));

const SUM_PAGES = COVER_BOOKS.reduce((acc, b) => acc + b.pages, 0).toLocaleString("zh-CN");

export function DatabaseCoverWindow({ kind }: { kind: "table" | "chart" }) {
  return (
    <AppWindow active="databases" crumb={`数据库 / ${DB.title}`} size={FEATURE_WINDOW}>
      <DbWorkspace title={DB.title} tabs={TABS} active={kind} highlighted={kind === "table"}>
        {kind === "chart" ? <ChartView books={COVER_BOOKS} drill={{ key: "11月", t: 1 }} /> : <TableView state={{ cols: COLS, rows: ROWS, footer: { pages: ["求和", SUM_PAGES] } }} />}
      </DbWorkspace>
    </AppWindow>
  );
}
