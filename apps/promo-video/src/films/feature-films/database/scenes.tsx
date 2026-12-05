/**
 * 数据库宣传版的画面：全片一个宽窗口（1760×990），在数据库列表、阅读与学习库（6 视图）、卡片详情与脉络、
 * 实时查询「读书知识汇总」（JavaScript 跨源查询）、卡片库与复盘文章之间切换；
 * 所有拖拽（拖文件、拉填充柄、拖看板、拖甘特图）全部使用 dragEase(ramp(frame, from, to)) 与光标像素级同步。
 */
import type { ReactNode } from "react";
import { AppWindow } from "../../../app-kit/AppWindow";
import {
  CalendarWeekView,
  ChartView,
  DbWorkspace,
  GalleryView,
  KanbanCard,
  KanbanView,
  QueryEditor,
  QueryStatus,
  QueryToggle,
  TableView,
  TimelineView,
  type DbCol,
  type DbRow,
  type TableGroup,
  type TableState,
  type ViewTab,
} from "../../../app-kit/pages/DatabasePromoPage";
import {
  BatchEditPopover,
  CardDetailWithContextPage,
  CardLibraryPage,
  ContentLinkPicker,
  DatabaseListPage,
  DbAssistDock,
  FileDragBadge,
  GlobalSearchModal,
  ImportNewDatabaseDialog,
  InlineColumnCreator,
  NewCardDialog,
  NewFormulaDialog,
  QueryBlock,
  RelationColumnDialog,
  RowDetailModal,
  SlashQueryMenu,
  type LibraryCard,
} from "../../../app-kit/parts/DatabasePanels";
import { WindowLayer } from "../../../app-kit/parts/WindowLayer";
import { ArticleHero } from "../../../app-kit/parts/ArticleHero";
import { CalloutTag } from "../../../kit/CalloutTag";
import { CALLOUT_COPY } from "./script";
import {
  AI_ASSIST,
  AI_FORMULA,
  ARTICLE_QUERY_CODE,
  BATCH_IDS,
  BATCH_TAG,
  BOOKS,
  CONTENT_LINKS,
  DB,
  FILL_VALUES,
  formatProgress,
  FRESH_CARD,
  GLOBAL_SEARCH,
  KANBAN_DRAG_ID,
  LINKED_CARD,
  LIVE_QUERY,
  QUERY_RECORDS,
  TIMELINE_DRAG,
  type BookStatus,
  type ShelfBook,
} from "../../../mock/database";
import { FEATURE_WINDOW } from "../../../mock/videonote";
import { dragEase } from "../../../kit/Cursor";
import { ease, mix, progress } from "../../../brand/motion";
import type { Scene, SceneTools } from "../shared/FeatureFrame";
import { mark, NEVER, ramp, typedText, type Replay } from "../shared/run.ts";
import type { Timeline } from "../shared/timeline.ts";

const EMPTY_REPLAY: Replay = { start: 0, end: 0, captions: [], keys: [], clicks: [], drags: [], stops: [], typings: [], marks: {}, sfx: [], spots: [] };
const window01 = (frame: number, on: number, off: number, fadeIn = 10, fadeOut = 10) => (on >= NEVER ? 0 : ramp(frame, on, on + fadeIn) * (1 - ramp(frame, off, off + fadeOut)));
const dragOf = (replay: Replay, hit: string) => replay.drags.find(d => d.hit === hit) ?? { hit, from: NEVER, to: NEVER };

const BASE_COLS: DbCol[] = [
  { key: "title", title: "书名", type: "text", width: 195 },
  { key: "themes", title: "主题", type: "multiSelect", width: 175 },
  { key: "status", title: "状态", type: "select", width: 92 },
  { key: "rating", title: "评分", type: "rating", width: 112 },
  { key: "pages", title: "页数", type: "number", width: 82 },
  { key: "read", title: "已读页数", type: "number", width: 92 },
  { key: "plan", title: "阅读计划", type: "dateRange", width: 132 },
];

const AUTHOR_COL: DbCol = { key: "author", title: "作者", type: "relation", width: 132 };
const PROGRESS_COL: DbCol = { key: "progress", title: AI_FORMULA.title, type: "formula", width: 136 };
const LINKS_COL: DbCol = { key: "links", title: "相关资料", type: "contentLink", width: 256 };

const ALL_TABS: ViewTab[] = [
  { key: "table", name: "表格", kind: "table" },
  { key: "kanban", name: "看板", kind: "kanban" },
  { key: "timeline", name: "时间轴", kind: "timeline" },
  { key: "gallery", name: "画廊", kind: "gallery" },
  { key: "calendar", name: "日历", kind: "calendar" },
  { key: "chart", name: "图表", kind: "chart" },
];

const LIBRARY: LibraryCard[] = [
  {
    title: "注意力残留",
    body: "注意力残留：从任务 A 切到任务 B，大脑里仍有一部分注意力停留在 A 上。把碎片回复集中到固定时段，留出连续两小时深度阅读。",
    tags: ["读书", "专注"],
    words: 380,
    date: "11月12日",
    linkCount: 1,
    pinned: true,
  },
  {
    title: "先改环境，再谈专注",
    body: "先改环境，再谈专注。不要指望靠意志力抵御手机通知，进入阅读前先清桌面、关消息提示，让默认路径就是打开书和笔记。",
    tags: ["读书", "效率"],
    words: 420,
    date: "3 天前",
  },
  {
    title: "单任务比多任务更快",
    body: "单任务比多任务更快。同时推进三本书的结果通常是三本都停在前两章，一次只锁一本主读和一本辅读，推进速度翻倍。",
    tags: ["读书"],
    words: 510,
    date: "11月18日",
  },
  {
    title: "写作是思考的外化",
    body: "写作是思考的外化。读完一章不写三句自己的话，两周后就只剩模糊印象，用卡片把观点写下来，知识才会真正接上网。",
    tags: ["读书", "写作"],
    words: 620,
    date: "11月5日",
  },
  {
    title: "通知的代价",
    body: "通知的代价：一次 30 秒的消息打断，往往需要 15 分钟才能重新回到心流状态。安静的时间段比零散的加班更稀缺。",
    tags: ["读书"],
    words: 340,
    date: "11月10日",
  },
  {
    title: "每周复盘的三个问题",
    body: "每周复盘的三个问题：这周读得最深的是哪一章？哪一段值得整理成卡片？下周先推进哪一本书？",
    tags: ["复盘"],
    words: 210,
    date: "11月3日",
  },
];

export function createScenes(timeline: Timeline): Record<string, Scene> {
  const replayOf = (id: string) => timeline.chapters.find(chapter => chapter.chapter.id === id)?.replay ?? EMPTY_REPLAY;
  const IM = replayOf("import");
  const VW = replayOf("views");
  const CN = replayOf("connect");
  const AS = replayOf("assist");
  const AL = replayOf("alive");
  const at = (replay: Replay) => (name: string) => mark(replay, name);
  const im = at(IM);
  const vw = at(VW);
  const cn = at(CN);
  const cx = cn;
  const as = at(AS);
  const al = at(AL);

  const dropDrag = dragOf(IM, "drop-file");
  const fillDrag = dragOf(IM, "fill");
  const kanbanDrag = dragOf(VW, "kanban");
  const timelineDrag = dragOf(VW, "timeline");

  type PageKind = "dblist" | "db" | "card-detail" | "query" | "cards" | "article";

  function pageAt(frame: number): PageKind {
    if (frame >= al("search:openRow") + 2) return "db";
    if (frame >= al("open:article") + 2) return "article";
    if (frame >= al("reopen:query") + 2) return "query";
    if (frame >= al("nav:cards") + 2) return "cards";
    if (frame >= as("open:query") + 2) return "query";
    if (frame >= cx("ctx:jump") + 2) return "db";
    if (frame >= cx("open:card") + 2) return "card-detail";
    if (frame >= im("imported") + 2) return "db";
    return "dblist";
  }

  function activeViewAt(frame: number): ViewTab["key"] {
    if (frame >= cn("col1:open") - 40) return "table";
    if (frame >= vw("view:chart")) return "chart";
    if (frame >= vw("view:calendar")) return "calendar";
    if (frame >= vw("view:gallery")) return "gallery";
    if (frame >= vw("view:timeline")) return "timeline";
    if (frame >= vw("view:kanban")) return "kanban";
    return "table";
  }

  function booksAt(frame: number): ShelfBook[] {
    const filled = frame >= fillDrag.to;
    const batched = frame >= im("batch:done");
    const kanbanMoved = frame >= kanbanDrag.to;
    const timelineMoved = frame >= timelineDrag.to;
    const linked = frame >= cx("links:save");
    const aiAdded = frame >= as("tool1:done");

    const base = BOOKS.map(b => {
      let read = b.read;
      if (filled && b.id in FILL_VALUES) read = FILL_VALUES[b.id];
      const themes = batched && (BATCH_IDS as readonly string[]).includes(b.id) ? [...b.themes, BATCH_TAG] : b.themes;
      const status: BookStatus = kanbanMoved && b.id === KANBAN_DRAG_ID ? "读完" : b.status;
      const plan = timelineMoved && b.id === TIMELINE_DRAG.id ? TIMELINE_DRAG.to : b.plan;
      const links = linked && b.id === "deep" ? CONTENT_LINKS : undefined;
      return { ...b, read, themes, status, plan, links };
    });

    if (!aiAdded) return base;
    // AI 新增的 2 本书插在最上方，配合高亮脉冲让观众一眼看清 AI 改动了哪两行
    return [...AI_ASSIST.addedBooks, ...base];
  }

  function buildTableRows(books: ShelfBook[], frame: number): DbRow[] {
    const highlighted = frame >= im("highlighted") && frame < vw("view:kanban");
    const aiAddedAt = as("tool1:done");
    const aiPulse = frame >= aiAddedAt && frame < as("open:query") + 2 ? (0.75 + 0.25 * Math.sin(((frame - aiAddedAt) / 14) * Math.PI)) * ramp(frame, aiAddedAt, aiAddedAt + 12) : 0;

    return books.map(b => {
      const isNewAi = b.id === "peak" || b.id === "slipbox";
      return {
        id: b.id,
        hasNote: Boolean(b.note),
        highlight: highlighted && b.status === "在读" && b.plan[1] <= 22 ? "red" : undefined,
        appear: isNewAi ? ramp(frame, aiAddedAt, aiAddedAt + 18) : 1,
        aiNew: isNewAi ? aiPulse : 0,
        aiBadge: isNewAi ? "AI 新增" : undefined,
        cells: {
          title: b.title,
          themes: b.themes,
          status: b.status,
          rating: b.rating,
          pages: b.pages,
          read: b.read,
          plan: b.plan,
          author: b.author,
          progress: formatProgress(b.read, b.pages),
          links: b.links,
        },
      };
    });
  }

  function buildGroups(rows: DbRow[]): TableGroup[] {
    const order: BookStatus[] = ["在读", "读完", "想读"];
    return order.map(status => {
      const groupRows = rows.filter(r => r.cells.status === status);
      const sumPages = groupRows.reduce((acc, r) => acc + Number(r.cells.pages || 0), 0);
      return {
        key: status,
        label: status,
        rows: groupRows,
        subtotals: { pages: ["求和", sumPages.toLocaleString("zh-CN")] },
      };
    });
  }

  function queryTable(frame: number, compact = false): TableState {
    const arrived = frame >= al("arrive");
    const freshGlow = arrived ? ramp(frame, al("arrive"), al("arrive") + 14) * (1 - ramp(frame, al("arrive") + 65, al("arrive") + 90)) : 0;
    const rows: DbRow[] = [
      ...(arrived
        ? [
            {
              id: "fresh",
              appear: ramp(frame, al("arrive"), al("arrive") + 18),
              aiNew: freshGlow,
              aiBadge: "自动同步",
              cells: {
                title: FRESH_CARD.title,
                kind: "卡片",
                tags: [FRESH_CARD.tag],
                words: FRESH_CARD.words,
                readMin: "1 分钟",
                updated: "刚刚",
              },
            },
          ]
        : []),
      ...QUERY_RECORDS.map((c, i) => ({
        id: `q${i}`,
        cells: {
          title: c.title,
          kind: c.sourceKind,
          tags: c.tags,
          words: c.words,
          readMin: c.readMin,
          updated: c.updated,
        },
      })),
    ];

    const cols: DbCol[] = compact
      ? [
          { key: "title", title: "内容", type: "text", width: 250 },
          { key: "kind", title: "来源", type: "select", width: 88 },
          { key: "tags", title: "标签", type: "multiSelect", width: 150 },
          { key: "words", title: "字数", type: "number", width: 86 },
          { key: "updated", title: "更新时间", type: "text", width: 96 },
        ]
      : [
          { key: "title", title: "内容", type: "text", width: 360 },
          { key: "kind", title: "来源", type: "select", width: 112 },
          { key: "tags", title: "标签", type: "multiSelect", width: 230 },
          { key: "words", title: "字数", type: "number", width: 120 },
          { key: "readMin", title: "预计阅读", type: "text", width: 120 },
          { key: "updated", title: "更新时间", type: "text", width: 140 },
        ];

    return { readOnly: true, cols, rows };
  }

  const render: Scene = (tools: SceneTools) => {
    const { frame } = tools;
    const page = pageAt(frame);
    const books = booksAt(frame);
    const view = activeViewAt(frame);
    const hit = tools.under();
    const pressed = hit && tools.pressing(hit) ? hit : undefined;

    // 表格列集合随剧情演进
    const hasAuthor = frame >= cn("rel:save");
    const hasFormula = frame >= cn("formula:save");
    const hasLinks = frame >= cx("links:open") - 40;
    const cols: DbCol[] = [...BASE_COLS, ...(hasAuthor ? [AUTHOR_COL] : []), ...(hasFormula ? [PROGRESS_COL] : []), ...(hasLinks ? [LINKS_COL] : [])];

    const colAppear: Record<string, number> = {
      ...(hasAuthor ? { author: ramp(frame, cn("rel:save"), cn("rel:save") + 16) } : {}),
      ...(hasFormula ? { progress: ramp(frame, cn("formula:save"), cn("formula:save") + 16) } : {}),
    };
    const colFill: Record<string, number> = hasFormula ? { progress: progress(frame, cn("formula:save") + 4, 28) * books.length } : {};

    // —— 第一幕交互态：填充柄（用 ramp(from, to) 与光标 100% 同步）& 逐行勾选三行
    const showSelectForFill = frame >= im("imported") + 6 && frame < im("check:1") - 38;
    const fillT = dragEase(ramp(frame, fillDrag.from, fillDrag.to));
    const showFillPreview = frame >= fillDrag.from && frame < fillDrag.to;

    const checkedIds: string[] = [];
    if (frame < im("batch:done") + 8) {
      if (frame >= im("check:1")) checkedIds.push("design");
      if (frame >= im("check:2")) checkedIds.push("pyramid");
      if (frame >= im("check:3")) checkedIds.push("read");
    }
    const showCheckboxes = frame >= im("check:1") - 36 && frame < im("batch:done") + 8;
    const batchBarT = window01(frame, im("check:1"), im("batch:done") + 4);
    const batchPopT = window01(frame, im("batch:open"), im("batch:done") + 2);

    const grouped = frame >= im("grouped") && frame < vw("view:kanban");
    const highlighted = frame >= im("highlighted") && frame < vw("view:kanban");

    // —— 看板 & 时间轴拖拽（用 ramp(from, to) 像素级锁死同步）
    const kanbanT = dragEase(ramp(frame, kanbanDrag.from, kanbanDrag.to));
    const kanbanDragging = frame >= kanbanDrag.from && frame < kanbanDrag.to;
    const timelineT = dragEase(ramp(frame, timelineDrag.from, timelineDrag.to));
    const timelineDragging = frame >= timelineDrag.from && frame < timelineDrag.to;
    const timelineShift = frame >= timelineDrag.from ? (frame >= timelineDrag.to ? 4 : timelineT * 4) : 0;

    // 图表下钻（点击 11月 最高柱条）
    const chartDrillT = ramp(frame, vw("chart:drill"), vw("chart:drill") + 16);

    // 内联建列浮层
    const inline1T = window01(frame, cn("col1:open"), cn("rel:open") + 2);
    const inline2T = window01(frame, cn("col2:open"), cn("formula:open") + 2);
    const inlineT = Math.max(inline1T, inline2T);
    const inlineTitle = inline2T > 0 ? AI_FORMULA.title : "作者";

    // 弹窗状态
    const importDlgT = window01(frame, dropDrag.to + 4, im("imported") + 2);
    const relDlgT = window01(frame, cn("rel:open"), cn("rel:save") + 2);
    const formulaDlgT = window01(frame, cn("formula:open"), cn("formula:save") + 2);
    const aiGenerating = frame >= cn("ai:gen") && frame < cn("ai:filled");
    const aiTokens = frame >= cn("ai:filled") ? Math.round(ramp(frame, cn("ai:filled"), cn("ai:filled") + 18) * AI_FORMULA.tokens.length) : 0;

    // 行详情弹窗（三次出现：跨表叠开作者 / 脉络跳回 / ⌘K 全局直搜命中）
    const detail1T = window01(frame, cn("detail:open"), cn("detail:close") + 2);
    const detail2T = window01(frame, cx("ctx:jump"), cx("ctx:close") + 2);
    const detail3T = ramp(frame, al("search:openRow") + 2, al("search:openRow") + 14);
    const detailT = Math.max(detail1T, detail2T, detail3T);
    const stackedAuthorT = detail1T > 0 ? ramp(frame, cn("detail:author"), cn("detail:author") + 14) : 0;
    const deepBook = books.find(b => b.id === "deep") ?? books[0];

    // 关联内容选择器 & 卡片脉络浮层
    const linksPickerT = window01(frame, cx("links:open"), cx("links:save") + 2);
    const contextOpenT = window01(frame, cx("ctx:open"), cx("ctx:jump") + 2);

    // 右侧 AI 对话停靠栏
    const assistOpenT = window01(frame, as("assist:open"), as("open:query") + 12, 14, 12);
    const assistDraft = typedText(AS, "assist", frame);
    const assistSent = ramp(frame, as("assist:send"), as("assist:send") + 12);
    const tool1 = frame >= as("assist:send") + 10 ? (frame >= as("tool1:done") ? 1 : 0.45) : 0;
    const tool2 = frame >= as("tool1:done") + 12 ? (frame >= as("tool2:done") ? 1 : 0.45) : 0;
    const assistReply = ramp(frame, as("tool2:done") + 8, as("tool2:done") + 20);

    // 新建卡片（无独立标题，纯正文输入）& 文章查询块
    const newCardT = window01(frame, al("card:new"), al("card:save") + 2);
    const cardBodyText = typedText(AL, "card-body", frame);
    const cardCaret = frame >= al("card:focus") && frame < al("tag:open");
    const tagPickerT = window01(frame, al("tag:open"), al("tag:pick") + 2);
    const slashMenuT = window01(frame, al("slash") + 4, al("insert:query") + 2);
    const queryBlockT = ramp(frame, al("insert:query"), al("insert:query") + 12);
    const queryBlockChips = window01(frame, al("insert:query"), al("pick:cards") + 4);
    const blockCodeShown = frame >= al("pick:cards") ? ramp(frame, al("pick:cards"), al("block:result") - 6) * ARTICLE_QUERY_CODE.length : 0;
    const blockTableAppear = ramp(frame, al("block:result"), al("block:result") + 16);

    // ⌘K 全局搜索浮层
    const searchT = window01(frame, al("search:open"), al("search:openRow") + 2);
    const searchQuery = typedText(AL, "search", frame);

    // —— 拖入文件浮标轨迹（ramp 精确对齐鼠标）
    const dropT = dragEase(ramp(frame, dropDrag.from, dropDrag.to));
    const dropActive = frame >= dropDrag.from && frame < dropDrag.to;
    const dropFrom = tools.hit("select-from:drop-file");
    const dropTo = tools.hit("select-to:drop-file");

    // —— 看板浮卡轨迹（宽度与位置 100% 绑定鼠标中心）
    const kanbanFrom = tools.hit("select-from:kanban");
    const kanbanTo = tools.hit("select-to:kanban");
    const draggedBook = books.find(b => b.id === KANBAN_DRAG_ID) ?? books[1];

    // 表格数据构建
    const tableRows = buildTableRows(books, frame);
    const totalPages = books.reduce((acc, b) => acc + b.pages, 0);
    const tableState: TableState = {
      cols,
      rows: tableRows,
      groups: grouped ? buildGroups(tableRows) : undefined,
      selected: showSelectForFill ? { row: "design", col: "read" } : undefined,
      selectedSpan: showSelectForFill && frame >= fillDrag.to ? 3 : 1,
      showFillOptions: showSelectForFill && frame >= fillDrag.to,
      fillTargetId: showSelectForFill ? "read" : undefined,
      fillPreview: showFillPreview ? { col: "read", targetIds: ["pyramid", "read"], values: FILL_VALUES, progress: fillT } : undefined,
      checkedIds,
      showCheckboxes,
      batchBar: batchBarT > 0 ? { t: batchBarT, popover: <BatchEditPopover t={batchPopT} pickedTag={BATCH_TAG} pressed={pressed} /> } : undefined,
      colCreator: inlineT > 0 ? <InlineColumnCreator t={inlineT} title={inlineTitle} hover={hit?.startsWith("inline-type:") ? hit.slice(12) : undefined} pressed={pressed} /> : undefined,
      dropdown: linksPickerT > 0 ? { row: "deep", col: "links", node: <ContentLinkPicker t={linksPickerT} selectedIds={CONTENT_LINKS.map(i => i.id)} pressed={pressed} /> } : undefined,
      footer: grouped || frame >= im("grouped") ? { pages: ["求和", totalPages.toLocaleString("zh-CN")] } : undefined,
      pressed,
      colAppear,
      fill: colFill,
    };

    const nav = page === "cards" || page === "card-detail" ? "cards" : page === "article" ? "articles" : "databases";
    const crumb =
      page === "db"
        ? `数据库 / ${DB.title}`
        : page === "query"
          ? `数据库 / ${DB.query}`
          : page === "card-detail"
            ? `卡片库 / ${LINKED_CARD.title}`
            : page === "article"
              ? `文章 / ${DB.article}`
              : undefined;

    let body: ReactNode;
    if (page === "dblist") {
      body = <DatabaseListPage items={[{ id: "authors", title: DB.authors, meta: "12 行 · 2 天前" }]} dropActive={dropActive} pressed={pressed} />;
    } else if (page === "db") {
      body = (
        <DbWorkspace title={DB.title} tabs={ALL_TABS} active={view} pressed={pressed} grouped={grouped} highlighted={highlighted}>
          {view === "table" && <TableView state={tableState} />}
          {view === "kanban" && <KanbanView books={books} drag={{ id: KANBAN_DRAG_ID, t: kanbanT, done: frame >= kanbanDrag.to }} />}
          {view === "timeline" && <TimelineView books={books} drag={{ id: TIMELINE_DRAG.id, shiftDays: timelineShift, dragging: timelineDragging }} />}
          {view === "gallery" && <GalleryView books={books} />}
          {view === "calendar" && <CalendarWeekView />}
          {view === "chart" && <ChartView books={books} drill={chartDrillT > 0 ? { key: "11月", t: chartDrillT } : undefined} pressed={pressed} />}
        </DbWorkspace>
      );
    } else if (page === "card-detail") {
      body = <CardDetailWithContextPage contextOpen={contextOpenT} pressed={pressed} />;
    } else if (page === "query") {
      const arrived = frame >= al("arrive");
      const refreshing = frame >= al("reopen:query") + 2 && frame < al("arrive") + 16;
      const freshProg = refreshing ? ease.out(ramp(frame, al("reopen:query") + 2, al("arrive") + 16)) : 0;
      const showCodePanel = frame < al("nav:cards");
      body = (
        <DbWorkspace
          title={DB.query}
          readOnly
          tabs={[
            { key: "table", name: "表格", kind: "table" },
            { key: "chart", name: "图表", kind: "chart" },
          ]}
          active="table"
          progress={freshProg}
          titleSlot={
            <>
              <QueryStatus text={refreshing && !arrived ? "正在更新" : `${arrived ? 6 : 5} 条 · 刚刚更新`} running={refreshing && !arrived} />
              <QueryToggle open={showCodePanel} />
            </>
          }
          panel={
            showCodePanel ? (
              <QueryEditor
                lang="JavaScript"
                params={LIVE_QUERY.params}
                lines={LIVE_QUERY.code}
                shown={LIVE_QUERY.code.length}
                prompt="AI 已通过沙箱试跑并保存跨源 JavaScript 实时查询（卡片 + 文章）"
              />
            ) : undefined
          }
        >
          <TableView state={queryTable(frame)} />
        </DbWorkspace>
      );
    } else if (page === "cards") {
      const saved = frame >= al("card:save");
      const cards: LibraryCard[] = saved
        ? [
            {
              title: FRESH_CARD.title,
              body: FRESH_CARD.body,
              tags: [FRESH_CARD.tag],
              words: FRESH_CARD.words,
              date: "刚刚",
              appear: ramp(frame, al("card:save"), al("card:save") + 16),
            },
            ...LIBRARY,
          ]
        : LIBRARY;
      body = <CardLibraryPage cards={cards} pressed={pressed} />;
    } else {
      const slashText = typedText(AL, "slash", frame);
      const inserted = frame >= al("insert:query");
      const picked = frame >= al("pick:cards");
      body = (
        <div className="mx-auto flex h-full min-h-0 w-full max-w-[1760px] min-w-0 flex-col px-4 pt-1 pb-4">
          <div className="bg-surface shadow-card rounded-tau-lg relative min-h-0 flex-1 overflow-hidden">
            <div className="mx-auto max-w-[860px] px-10 pt-8">
              <ArticleHero title={DB.article} titleCount={DB.article.length} words={1840} />
              <p className="text-ink-2 mt-4 text-[15px] leading-[1.85]">今年把读书记录、PDF 摘录和卡片都收进了数据库。下面这张实时查询表会随新写的读书卡片与文章自动更新：</p>
              {!inserted ? (
                <div className="relative mt-4 min-h-[32px] text-[15px]">
                  {frame >= al("slash") ? (
                    <span className="text-ink-1">
                      /{slashText}
                      <i className="bg-accent ml-px inline-block h-[1.1em] w-[1.5px] translate-y-[2px]" />
                    </span>
                  ) : (
                    <span className="text-ink-3">输入 / 插入块…</span>
                  )}
                  <SlashQueryMenu t={slashMenuT} pressed={pressed === "slash:query"} />
                </div>
              ) : (
                <QueryBlock
                  t={queryBlockT}
                  source={picked ? "卡片 · 读书" : undefined}
                  code={ARTICLE_QUERY_CODE}
                  codeShown={blockCodeShown}
                  tableAppear={blockTableAppear}
                  count={6}
                  chips={queryBlockChips}
                  pressed={pressed}
                  table={picked ? <TableView state={queryTable(frame, true)} /> : undefined}
                />
              )}
            </div>
          </div>
        </div>
      );
    }

    return (
      <>
        <AppWindow
          active={nav}
          crumb={crumb}
          size={FEATURE_WINDOW}
          pressedNav={tools.pressedNav}
          assistOpen={assistOpenT > 0.2}
          assist={<DbAssistDock open={assistOpenT} draft={assistDraft} sent={assistSent} tool1={tool1} tool2={tool2} reply={assistReply} pressed={pressed} />}
        >
          {body}
        </AppWindow>

        <WindowLayer>
          {/* 拖入 Excel 文件浮标：严格锚定鼠标左上尖端 */}
          {dropActive && dropFrom && dropTo && <FileDragBadge x={mix(dropFrom.x, dropTo.x, dropT) - 24} y={mix(dropFrom.y, dropTo.y, dropT) - 18} t={1} />}

          {/* 看板拖拽浮卡：宽度与中心严格绑定鼠标，平滑移动无跳变 */}
          {kanbanDragging && kanbanFrom && kanbanTo && (
            <div
              className="pointer-events-none absolute z-[500]"
              style={{
                left: mix(kanbanFrom.x, kanbanTo.x, kanbanT) - kanbanFrom.w / 2,
                top: mix(kanbanFrom.y, kanbanTo.y, kanbanT) - kanbanFrom.h / 2,
                transform: "rotate(-1.5deg)",
              }}
            >
              <KanbanCard book={draggedBook} ghost width={kanbanFrom.w} />
            </div>
          )}

          {/* 弹窗们 */}
          <ImportNewDatabaseDialog t={importDlgT} pressed={pressed} />
          <RelationColumnDialog t={relDlgT} pressed={pressed} />
          <NewFormulaDialog
            t={formulaDlgT}
            prompt={typedText(CN, "formula-ai", frame)}
            caret={frame >= cn("ai:focus") && frame < cn("ai:gen")}
            generating={aiGenerating}
            tokenCount={aiTokens}
            showPreview={frame >= cn("ai:filled") + 8}
            pressed={pressed}
          />
          <RowDetailModal t={detailT} book={deepBook} stackedAuthor={stackedAuthorT} highlightKeyword={detail3T > 0 ? GLOBAL_SEARCH.query : undefined} pressed={pressed} />
          <NewCardDialog
            t={newCardT}
            body={cardBodyText}
            caret={cardCaret}
            tags={frame >= al("tag:pick") ? [FRESH_CARD.tag] : []}
            picker={tagPickerT > 0 ? { t: tagPickerT, hover: hit?.startsWith("tag:") ? hit.slice(4) : undefined } : undefined}
            pressed={pressed}
          />
          <GlobalSearchModal t={searchT} query={searchQuery} showHits={searchQuery.length >= 2} pressed={pressed} />

          {/* 悬浮单行手绘大花字：无卡片底框，全片零真空、零遮挡、严格对齐当前画面焦点 */}
          <CalloutTag frame={frame} from={dropDrag.from - 6} to={dropDrag.to + 12} x={560} y={455} align="right" tone="blue" arrow="right" text={CALLOUT_COPY.drop} />
          <CalloutTag frame={frame} from={dropDrag.to + 12} to={im("imported") - 4} x={880} y={130} align="center" tone="green" arrow="down" text={CALLOUT_COPY.importDlg} />
          <CalloutTag frame={frame} from={fillDrag.from} to={fillDrag.to + 92} x={1090} y={360} align="left" tone="blue" arrow="left" text={CALLOUT_COPY.fill} />
          <CalloutTag frame={frame} from={im("check:1")} to={im("batch:open") - 6} x={415} y={370} align="left" tone="orange" arrow="left" text={CALLOUT_COPY.checkRows} />
          <CalloutTag frame={frame} from={im("batch:open") + 4} to={im("batch:done") + 78} x={1235} y={715} align="left" tone="orange" arrow="left" text={CALLOUT_COPY.batchApply} />
          <CalloutTag frame={frame} from={im("grouped") + 8} to={im("highlighted") + 125} x={1670} y={205} align="right" tone="orange" arrow="down-left" text={CALLOUT_COPY.groupHl} />

          <CalloutTag frame={frame} from={kanbanDrag.from} to={kanbanDrag.to + 92} x={1175} y={170} align="right" tone="blue" arrow="right" text={CALLOUT_COPY.kanban} />
          {/* 时间轴花字放在第 5–6 行下方干净空白区，向上精准指向移动任务条与金色菱形里程碑 */}
          <CalloutTag frame={frame} from={vw("view:timeline") + 16} to={timelineDrag.to + 92} x={1220} y={635} align="center" tone="green" arrow="up" text={CALLOUT_COPY.timeline} />
          <CalloutTag frame={frame} from={vw("view:gallery") + 12} to={vw("view:calendar") - 6} x={1670} y={96} align="right" tone="purple" arrow="down-left" text={CALLOUT_COPY.gallery} />
          <CalloutTag frame={frame} from={vw("view:calendar") + 12} to={vw("view:chart") - 6} x={1670} y={96} align="right" tone="blue" arrow="down-left" text={CALLOUT_COPY.calendar} />
          <CalloutTag frame={frame} from={vw("chart:drill") + 4} to={vw("chart:drill") + 135} x={1315} y={295} align="right" tone="blue" arrow="right" text={CALLOUT_COPY.chart} />

          {/* 第 3 章：关联、叠开作者引用、AI 写公式（问→预览→算满）、关联全库资料、脉络（全覆盖无真空） */}
          <CalloutTag frame={frame} from={cn("rel:open") + 6} to={cn("rel:save") + 28} x={880} y={195} align="center" tone="purple" arrow="down" text={CALLOUT_COPY.relCreate} />
          <CalloutTag frame={frame} from={cn("detail:author") + 6} to={cn("detail:close") - 4} x={880} y={108} align="center" tone="purple" arrow="down" text={CALLOUT_COPY.relation} />
          <CalloutTag frame={frame} from={cn("formula:open") + 6} to={cn("ai:filled") - 2} x={880} y={84} align="center" tone="orange" arrow="down" text={CALLOUT_COPY.formulaAsk} />
          <CalloutTag frame={frame} from={cn("ai:filled") + 4} to={cn("formula:save") - 4} x={880} y={84} align="center" tone="orange" arrow="down" text={CALLOUT_COPY.formulaPreview} />
          <CalloutTag frame={frame} from={cn("formula:save") + 6} to={cx("links:open") - 6} x={1230} y={565} align="center" tone="green" arrow="up" text={CALLOUT_COPY.formulaDone} />
          <CalloutTag frame={frame} from={cx("links:open") + 8} to={cx("open:card") - 10} x={1230} y={585} align="center" tone="green" arrow="up-right" text={CALLOUT_COPY.links} />
          {/* 脉络浮层在 x:635..1015，花字放在浮层右侧大片雪白空白处 x:1095，绝不遮挡脉络 */}
          <CalloutTag frame={frame} from={cx("ctx:open") + 6} to={cx("ctx:jump") - 4} x={1095} y={165} align="left" tone="blue" arrow="left" text={CALLOUT_COPY.context} />

          {/* 第 4 章：AI 一打开对话栏即刻出花字（绝不晚出），接着精准指左表高亮 2 行、右栏 JS 工具卡、以及打开后的 JS 跨源结果表 */}
          <CalloutTag frame={frame} from={as("assist:open") + 10} to={as("tool1:done") - 4} x={1260} y={695} align="right" tone="orange" arrow="right" text={CALLOUT_COPY.aiAsk} />
          <CalloutTag frame={frame} from={as("tool1:done") + 4} to={as("tool2:done") - 4} x={755} y={355} align="center" tone="orange" arrow="up" text={CALLOUT_COPY.aiWrite} />
          <CalloutTag frame={frame} from={as("tool2:done") + 4} to={as("open:query") - 4} x={1260} y={460} align="right" tone="purple" arrow="right" text={CALLOUT_COPY.aiBuildQuery} />
          <CalloutTag frame={frame} from={as("open:query") + 10} to={as("open:query") + 145} x={880} y={705} align="center" tone="purple" arrow="up" text={CALLOUT_COPY.aiQuery} />

          {/* 第 5 章：卡片库新建、自动同步顶行、文章 /查询、⌘K 全局直搜与行详情定位 */}
          <CalloutTag frame={frame} from={al("card:new") + 8} to={al("card:save") - 4} x={880} y={195} align="center" tone="green" arrow="down" text={CALLOUT_COPY.cardNew} />
          <CalloutTag frame={frame} from={al("arrive") + 4} to={al("arrive") + 125} x={760} y={495} align="center" tone="green" arrow="up" text={CALLOUT_COPY.syncNew} />
          <CalloutTag frame={frame} from={al("pick:cards") + 8} to={al("block:result") + 125} x={1690} y={515} align="right" tone="blue" arrow="left" text={CALLOUT_COPY.articleBlock} />
          <CalloutTag frame={frame} from={al("search:open") + 28} to={al("search:openRow") - 4} x={1690} y={245} align="right" tone="orange" arrow="left" text={CALLOUT_COPY.searchHit} />
          <CalloutTag frame={frame} from={al("search:openRow") + 10} to={al("search:openRow") + 125} x={880} y={110} align="center" tone="orange" arrow="down" text={CALLOUT_COPY.searchOpen} />
        </WindowLayer>
      </>
    );
  };

  /** 片头成品：直接展示已整理好、带作者关联、阅读进度条与资料胶囊的完整知识库 */
  const renderTeaser: Scene = () => {
    const teaserBooks = BOOKS.map(b => (b.id === "deep" ? { ...b, links: CONTENT_LINKS } : b));
    const teaserCols: DbCol[] = [...BASE_COLS, AUTHOR_COL, PROGRESS_COL, LINKS_COL];
    const teaserRows: DbRow[] = teaserBooks.map(b => ({
      id: b.id,
      hasNote: Boolean(b.note),
      highlight: b.status === "在读" && b.plan[1] <= 22 ? "red" : undefined,
      cells: {
        title: b.title,
        themes: b.themes,
        status: b.status,
        rating: b.rating,
        pages: b.pages,
        read: b.read,
        plan: b.plan,
        author: b.author,
        progress: formatProgress(b.read, b.pages),
        links: b.links,
      },
    }));
    const sumPages = teaserBooks.reduce((acc, b) => acc + b.pages, 0);
    return (
      <AppWindow active="databases" crumb={`数据库 / ${DB.title}`} size={FEATURE_WINDOW}>
        <DbWorkspace title={DB.title} tabs={ALL_TABS} active="table" highlighted>
          <TableView state={{ cols: teaserCols, rows: teaserRows, footer: { pages: ["求和", sumPages.toLocaleString("zh-CN")] } }} />
        </DbWorkspace>
      </AppWindow>
    );
  };

  return {
    teaser: renderTeaser,
    import: render,
    views: render,
    connect: render,
    assist: render,
    alive: render,
  };
}
