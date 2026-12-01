/**
 * 数据库宣传版的画面：一个窗口在数据库页、数据库列表、卡片库、文章之间切换；书单的行列、视图、实时查询的结果都按各章回放里记下的时刻（全片帧号）算，换章时画面不跳。
 */
import type { ReactNode } from "react";
import { AppWindow } from "../../../app-kit/AppWindow";
import {
  CalendarView,
  DbWorkspace,
  GalleryView,
  KanbanCard,
  KanbanView,
  QueryEditor,
  QueryStatus,
  QueryToggle,
  SelectDropdown,
  TableView,
  type DbCol,
  type DbRow,
  type TableState,
  type ViewTab,
} from "../../../app-kit/pages/DatabasePromoPage";
import {
  AggregateMenu,
  ArticleListPage,
  CardLibraryPage,
  ColumnDialog,
  DatabaseListPage,
  FormulaBuilder,
  LiveQueryDialog,
  NewCardDialog,
  QueryBlock,
  SlashQueryMenu,
  ViewTypeDialog,
  type FormulaState,
} from "../../../app-kit/parts/DatabasePanels";
import { WindowLayer } from "../../../app-kit/parts/WindowLayer";
import { ArticleHero } from "../../../app-kit/parts/ArticleHero";
import { COVER_GRADIENTS } from "../../../app-kit/cover";
import { BOOKS, DB, FORMULAS, FRESH_CARD, LIVE_QUERY, MONTH, NEW_BOOK, QUERY_CARDS, type ShelfBook } from "../../../mock/database";
import { FEATURE_WINDOW } from "../../../mock/videonote";
import { dragEase } from "../../../kit/Cursor";
import { ease, mix, progress } from "../../../brand/motion";
import type { Scene, SceneTools } from "../shared/FeatureFrame";
import { mark, NEVER, ramp, typedText, type Replay } from "../shared/run.ts";
import type { Timeline } from "../shared/timeline.ts";

const EMPTY_REPLAY: Replay = { start: 0, end: 0, captions: [], keys: [], clicks: [], drags: [], stops: [], typings: [], marks: {}, sfx: [], spots: [] };
const window01 = (frame: number, on: number, off: number, fadeIn = 12, fadeOut = 12) => (on >= NEVER ? 0 : ramp(frame, on, on + fadeIn) * (1 - ramp(frame, off, off + fadeOut)));
const dragOf = (replay: Replay, hit: string) => replay.drags.find(d => d.hit === hit) ?? { hit, from: NEVER, to: NEVER };

const BASE_COLS: DbCol[] = [
  { key: "title", title: "书名", type: "text", width: 200 },
  { key: "author", title: "作者", type: "text", width: 170 },
  { key: "status", title: "状态", type: "select", width: 110 },
  { key: "rating", title: "评分", type: "rating", width: 130 },
  { key: "pages", title: "页数", type: "number", width: 90 },
  { key: "read", title: "已读页数", type: "number", width: 100 },
  { key: "finished", title: "读完日期", type: "date", width: 130 },
];
const PROGRESS_COL: DbCol = { key: "progress", title: FORMULAS.progress.title, type: "formula", width: 110 };
const SIZE_COL: DbCol = { key: "size", title: FORMULAS.size.title, type: "formula", width: 100 };

const sizeOf = (pages: number) => (pages > FORMULAS.size.threshold ? FORMULAS.size.yes : FORMULAS.size.no);
const ARTICLES = [
  { title: DB.article, meta: "文章 · 更新于 今天", cover: COVER_GRADIENTS[6] },
  { title: "深度工作读书笔记", meta: "文章 · 更新于 9月28日", cover: COVER_GRADIENTS[2] },
  { title: "专注不是意志力问题", meta: "文章 · 更新于 10月20日", cover: COVER_GRADIENTS[9] },
  { title: "写给读书会的开场白", meta: "文章 · 更新于 11月3日", cover: COVER_GRADIENTS[4] },
];
const LIBRARY = [
  ...QUERY_CARDS.map(c => ({ title: c.title, body: "", tags: c.tags })),
  { title: "周末书单", body: "还没写完，先不发", tags: ["随笔"] },
  { title: "每周复盘的三个问题", body: "这周最专注的是哪一段？被什么打断了？下周先改哪一处？", tags: ["复盘"] },
].map(c => ({ ...c, body: c.body || "从任务 A 切到 B，一部分注意力还留在 A 上。切得越频繁，留下的越多。" }));

export function createScenes(timeline: Timeline): Record<string, Scene> {
  const replayOf = (id: string) => timeline.chapters.find(chapter => chapter.chapter.id === id)?.replay ?? EMPTY_REPLAY;
  const EN = replayOf("entry");
  const VW = replayOf("views");
  const FO = replayOf("formula");
  const AI = replayOf("ai");
  const QU = replayOf("query");
  const FR = replayOf("fresh");
  const at = (replay: Replay) => (name: string) => mark(replay, name);
  const en = at(EN);
  const vw = at(VW);
  const fo = at(FO);
  const ai = at(AI);
  const qu = at(QU);
  const fr = at(FR);

  const kanbanDrag = dragOf(VW, "kanban");
  const arrive = fr("arrive");

  /** 此刻在哪一页 */
  function pageAt(frame: number): "db" | "dblist" | "query" | "cards" | "articles" | "article" {
    if (frame >= fr("open:article") + 2) return "article";
    if (frame >= fr("nav:articles") + 2) return "articles";
    if (frame >= fr("open:query") + 2) return "query";
    if (frame >= fr("nav:db2") + 2) return "dblist";
    if (frame >= fr("nav:cards") + 2) return "cards";
    if (frame >= qu("live:gen") + 10) return "query";
    if (frame >= qu("nav:db") + 2) return "dblist";
    return "db";
  }

  function booksAt(frame: number): ShelfBook[] {
    const moved = frame >= kanbanDrag.to;
    const books = BOOKS.map(b => (moved && b.id === "flow" ? { ...b, status: "读完" as const } : b));
    if (frame < en("row:add") + 2) return books;
    const typedTitle = frame < en("tab:author") ? typedText(EN, "title", frame) : NEW_BOOK.title;
    const typedAuthor = frame < en("tab:author") ? "" : frame < en("tab:status") ? typedText(EN, "author", frame) : NEW_BOOK.author;
    const fresh: ShelfBook = {
      ...NEW_BOOK,
      title: typedTitle,
      author: typedAuthor,
      status: frame >= en("status") ? NEW_BOOK.status : ("" as ShelfBook["status"]),
      rating: frame >= en("rating") ? NEW_BOOK.rating : 0,
      pages: frame >= en("pages:focus") ? Number(typedText(EN, "pages", frame) || 0) : 0,
    };
    return [...books, fresh];
  }

  function rowsOf(books: ShelfBook[]): DbRow[] {
    return books.map(b => ({
      id: b.id,
      cells: {
        title: b.title,
        author: b.author,
        status: b.status || undefined,
        rating: b.rating,
        pages: b.pages || undefined,
        read: b.id === NEW_BOOK.id ? (b.pages ? b.read : undefined) : b.read,
        finished: b.finished,
        progress: b.pages ? b.read / b.pages : undefined,
        size: b.pages ? sizeOf(b.pages) : undefined,
      },
    }));
  }

  function tabsAt(frame: number) {
    const tabs: ViewTab[] = [{ key: "table", name: "表格", kind: "table" }];
    if (frame >= en("view:kanban") + 2) tabs.push({ key: "kanban", name: "看板", kind: "kanban" });
    if (frame >= vw("view:gallery") + 2) tabs.push({ key: "gallery", name: "画廊", kind: "gallery" });
    if (frame >= vw("view:calendar") + 2) tabs.push({ key: "calendar", name: "日历", kind: "calendar" });
    const switches: [number, string][] = [
      [en("view:kanban") + 2, "kanban"],
      [vw("view:gallery") + 2, "gallery"],
      [vw("view:calendar") + 2, "calendar"],
      [vw("view:table") + 2, "table"],
    ];
    const active = switches.findLast(([t]) => frame >= t)?.[1] ?? "table";
    return { tabs, active };
  }
  /** 书单表格此刻的状态：列（公式列保存后加上）、行、正在编辑的格子、表尾 */
  function tableAt(tools: SceneTools): TableState {
    const { frame, pressing, under } = tools;
    const cols = [...BASE_COLS];
    const colAppear: Record<string, number> = {};
    if (frame >= fo("col:save") + 2) {
      cols.push(PROGRESS_COL);
      colAppear.progress = progress(frame, fo("col:save") + 2, 18, ease.out);
    }
    if (frame >= ai("col2:save") + 2) {
      cols.push(SIZE_COL);
      colAppear.size = progress(frame, ai("col2:save") + 2, 18, ease.out);
    }
    const books = booksAt(frame);
    const rows = rowsOf(books);
    const newRow = rows.find(r => r.id === NEW_BOOK.id);
    if (newRow) newRow.appear = ramp(frame, en("row:add") + 2, en("row:add") + 12);
    let editing: TableState["editing"];
    let selected: TableState["selected"];
    let dropdown: TableState["dropdown"];
    if (newRow) {
      if (frame < en("tab:author")) editing = { row: NEW_BOOK.id, col: "title", caret: true };
      else if (frame < en("tab:status")) editing = { row: NEW_BOOK.id, col: "author", caret: true };
      else if (frame < en("status") + 4) {
        editing = { row: NEW_BOOK.id, col: "status" };
        const hover = under()?.startsWith("option:") ? under()?.slice(7) : undefined;
        dropdown = { row: NEW_BOOK.id, col: "status", node: <SelectDropdown options={["想读", "在读", "读完"]} hover={hover} /> };
      } else if (frame < en("pages:focus")) selected = { row: NEW_BOOK.id, col: "rating" };
      else if (frame < en("pages:done")) editing = { row: NEW_BOOK.id, col: "pages", caret: true };
      else if (frame < en("view:kanban:open")) selected = { row: NEW_BOOK.id, col: "pages" };
    }
    const sumOpen = window01(frame, ai("sum:open") + 2, ai("sum") + 4, 10, 8);
    const footer: TableState["footer"] = {};
    if (frame >= ai("sum")) footer.pages = ["求和", String(books.reduce((n, b) => n + b.pages, 0))];
    return {
      cols,
      rows,
      editing,
      selected,
      dropdown,
      footer,
      colAppear,
      starHits: frame >= en("tab:status") && frame < en("rating") + 10 ? NEW_BOOK.id : undefined,
      pressed: ["add-row", "col-add", "agg:pages"].find(h => pressing(h)),
      footerMenu:
        sumOpen > 0
          ? { col: "pages", node: <AggregateMenu t={sumOpen} hover={under()?.startsWith("agg:") ? under()?.slice(4) : undefined} current={frame >= ai("sum") ? "求和" : undefined} /> }
          : undefined,
    };
  }

  /** 添加新视图的弹窗：三次（看板、画廊、日历），各自的选项与字段 */
  function viewDialog(tools: SceneTools): ReactNode {
    const { frame, pressing, under } = tools;
    const runs = [
      {
        replay: EN,
        open: en("view:kanban:open"),
        done: en("view:kanban"),
        pick: en("pick:kanban"),
        kind: "kanban",
        field: { label: "分组列", placeholder: "选择用于看板分组的单选列", options: ["状态"], click: en("field:kanban"), value: en("field:status"), name: "状态" },
      },
      { replay: VW, open: vw("view:gallery:open"), done: vw("view:gallery"), pick: vw("pick:gallery"), kind: "gallery" },
      {
        replay: VW,
        open: vw("view:calendar:open"),
        done: vw("view:calendar"),
        pick: vw("pick:calendar"),
        kind: "calendar",
        field: { label: "日期列", placeholder: "选择用于日历的日期列", options: ["读完日期"], click: vw("field:calendar"), value: vw("field:date"), name: "读完日期" },
      },
    ];
    const run = runs.find(r => frame >= r.open && frame < r.done + 16);
    if (!run) return null;
    const t = window01(frame, run.open + 2, run.done + 2, 12, 12);
    const hover = under()?.startsWith("field:") ? under()?.slice(6) : undefined;
    return (
      <ViewTypeDialog
        t={t}
        picked={frame >= run.pick ? run.kind : undefined}
        field={
          run.field && {
            label: run.field.label,
            placeholder: run.field.placeholder,
            value: frame >= run.field.value ? run.field.name : undefined,
            open: window01(frame, run.field.click + 2, run.field.value + 2, 8, 8),
            options: run.field.options,
            hover,
          }
        }
        pressed={pressing("view-create") ? "view-create" : undefined}
      />
    );
  }

  /** 新建列的弹窗：两次（阅读进度：点选计算；篇幅：一句话让 AI 写） */
  function columnDialog(tools: SceneTools): ReactNode {
    const { frame, pressing, under, typing } = tools;
    const first = frame >= fo("col:open") && frame < fo("col:save") + 16;
    const second = frame >= ai("col2:open") && frame < ai("col2:save") + 16;
    if (!first && !second) return null;
    const m = first ? fo : ai;
    const replay = first ? FO : AI;
    const k = (a: string, b: string) => m(first ? a : b);
    const t = window01(frame, k("col:open", "col2:open") + 2, k("col:save", "col2:save") + 2, 12, 12);
    const title = typedText(replay, first ? "col-title" : "col-title2", frame);
    const typeOpen = window01(frame, k("col:type", "col2:type") + 2, k("type:formula", "type2:formula") + 2, 8, 8);
    const picked = frame >= k("type:formula", "type2:formula");
    // 选中后先停一下让人看清选了「公式」，弹窗再变宽、出构造器
    const isFormula = frame >= k("type:formula", "type2:formula") + 14;
    const hoverAt = k("hover:formula", "hover2:formula");
    const scrollFrom = k("col:type", "col2:type") + 14;
    const typeScroll = 96 * progress(frame, scrollFrom, Math.max(1, hoverAt - 30 - scrollFrom), ease.inOut);
    const hover = under()?.startsWith("type:") ? under()?.slice(5) : undefined;
    let formula: FormulaState | undefined;
    if (isFormula && first) {
      const read = frame >= fo("pick:read");
      const div = frame >= fo("op");
      const pages = frame >= fo("pick:pages");
      const u = under();
      formula = {
        ai: { text: "", caret: false, generating: false },
        hoverIntent: u === "intent:calc" ? "calc" : undefined,
        mode: frame >= fo("intent") ? "calc" : undefined,
        calc: {
          terms: [read ? "已读页数" : undefined, pages ? "页数" : undefined],
          op: div ? "÷" : undefined,
          menus: {
            term0: window01(frame, fo("term0") + 2, fo("pick:read") + 2, 8, 8),
            add: window01(frame, fo("add") + 2, fo("op") + 2, 8, 8),
            term1: window01(frame, fo("term1") + 2, fo("pick:pages") + 2, 8, 8),
          },
          hover: u?.startsWith("pick:") ? u.slice(5) : u?.startsWith("op:") ? u.slice(3) : undefined,
        },
        sentence: read ? (pages ? FORMULAS.progress.sentence : "结果 = 已读页数") : undefined,
        preview: pages ? { head: ["书名", "已读页数", "页数", FORMULAS.progress.title], rows: BOOKS.slice(0, 5).map(b => [b.title, b.read, b.pages, (b.read / b.pages).toFixed(2)]) } : undefined,
      };
    }
    if (isFormula && second) {
      const filled = frame >= ai("ai:filled");
      formula = {
        ai: { text: typedText(AI, "ai", frame), caret: frame >= ai("ai:focus") && frame < ai("ai:gen"), generating: frame >= ai("ai:gen") && !filled, pressed: pressing("ai-generate") },
        mode: filled ? "if" : undefined,
        cond: filled
          ? { col: "页数", cmp: "大于", value: String(FORMULAS.size.threshold), show: FORMULAS.size.yes, otherwise: FORMULAS.size.no, t: ramp(frame, ai("ai:filled"), ai("ai:filled") + 30) }
          : undefined,
        sentence: filled && frame >= ai("ai:filled") + 24 ? FORMULAS.size.sentence : undefined,
        preview: filled && frame >= ai("ai:filled") + 24 ? { head: ["书名", "页数", FORMULAS.size.title], rows: BOOKS.slice(0, 5).map(b => [b.title, b.pages, sizeOf(b.pages)]) } : undefined,
      };
    }
    return (
      <ColumnDialog
        t={t}
        title={title || "列名"}
        caret={typing(first ? "col-title" : "col-title2") || (frame >= k("col:title", "col2:title") && frame < k("col:type", "col2:type"))}
        type={picked ? "公式" : "文本"}
        typeScroll={typeScroll}
        typeOpen={typeOpen}
        hover={hover}
        formula={formula && <FormulaBuilder state={formula} />}
        pressed={pressing("col-save") ? "col-save" : undefined}
      />
    );
  }
  // —— 实时查询「读书卡片」的结果

  const QUERY_COLS: DbCol[] = [
    { key: "source", title: "内容", type: "text", width: 280 },
    { key: "tags", title: "标签", type: "text", width: 200 },
    { key: "updated", title: "更新时间", type: "text", width: 150 },
  ];
  function queryRows(frame: number): DbRow[] {
    const rows: DbRow[] = QUERY_CARDS.map((c, i) => ({ id: `q${i}`, cells: { source: c.title, tags: c.tags.join("、"), updated: c.updated } }));
    if (frame >= arrive) rows.unshift({ id: "fresh", cells: { source: FRESH_CARD.title, tags: FRESH_CARD.tag, updated: "刚刚" }, appear: ramp(frame, arrive, arrive + 16) });
    return rows;
  }

  function queryPage(frame: number): ReactNode {
    const gen = qu("live:gen");
    const code = qu("live:code");
    const result = qu("live:result");
    const reopened = frame >= fr("open:query");
    const writing = !reopened && frame >= gen && frame < result;
    const shownLines = reopened ? LIVE_QUERY.code.length : frame < code ? 0 : Math.min(LIVE_QUERY.code.length, ((frame - code) / (result - code)) * LIVE_QUERY.code.length);
    const hasRows = reopened || frame >= result;
    const updating = reopened && frame < arrive;
    const rows = hasRows ? queryRows(frame) : [];
    const status = !hasRows ? "正在查询…" : updating ? "正在更新" : `${rows.length} 条 · 刚刚更新`;
    return (
      <DbWorkspace
        title={DB.query}
        titleSlot={
          <>
            <QueryStatus text={status} running={!hasRows || updating} />
            <QueryToggle open={!reopened} />
          </>
        }
        tabs={[{ key: "table", name: "表格", kind: "table" }]}
        active="table"
        readOnly
        panel={!reopened ? <QueryEditor lines={LIVE_QUERY.code} shown={shownLines} writing={writing} done={frame >= result} prompt={LIVE_QUERY.prompt} /> : undefined}
        progress={updating ? ramp(frame, fr("open:query"), arrive) || 0.01 : undefined}
      >
        {hasRows && <TableView state={{ cols: QUERY_COLS, rows, readOnly: true }} />}
      </DbWorkspace>
    );
  }

  /** 正文里选「卡片」来源时的默认列：卡片、标签、字数、更新时间 */
  const BLOCK_COLS: DbCol[] = [
    { key: "source", title: "卡片", type: "text", width: 260 },
    { key: "tags", title: "标签", type: "text", width: 160 },
    { key: "words", title: "字数", type: "number", width: 90 },
    { key: "updated", title: "更新时间", type: "text", width: 130 },
  ];
  const WORDS = [86, 412, 368, 240, 296, 530, 180];

  // —— 文章「这一年读了什么」：段落 + 空行打 `/` + 插入的查询块

  function articlePage(tools: SceneTools): ReactNode {
    const { frame, pressing } = tools;
    const slash = fr("slash");
    const inserted = fr("insert");
    const picked = fr("pick:cards");
    const cardRows: DbRow[] = [
      { id: "fresh", cells: { source: FRESH_CARD.title, tags: FRESH_CARD.tag, updated: "刚刚" } },
      ...QUERY_CARDS.map((c, i) => ({ id: `q${i}`, cells: { source: c.title, tags: c.tags.join("、"), updated: c.updated } })),
      { id: "x1", cells: { source: "每周复盘的三个问题", tags: "复盘", updated: "11月24日" } },
    ];
    return (
      <div className="mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
        <div className="bg-surface shadow-card rounded-tau-lg flex min-h-0 flex-1 flex-col overflow-hidden">
          <ArticleHero title={DB.article} titleCount={[...DB.article].length} words={1280} />
          <div className="grid grid-cols-[1fr_minmax(0,720px)_1fr] items-start px-[26px] pt-8 pb-10">
            <article className="text-ink-1 col-start-2 min-w-0 text-[16px] leading-[1.8]">
              <p className="mb-4">今年读完的书不多，但做的卡片不少。下面放一张卡片的查询表，新写的卡片会自己出现在里面。</p>
              {frame < inserted + 4 ? (
                <div className="relative">
                  <span className="text-ink-1">{frame >= slash ? `/${typedText(FR, "slash", frame)}` : ""}</span>
                  {frame >= fr("open:article") + 10 && <i className="bg-ink-1 ml-px inline-block h-[1.1em] w-[1.5px] translate-y-[3px]" />}
                  <SlashQueryMenu t={window01(frame, slash + 22, inserted + 2, 10, 6)} pressed={pressing("slash:query")} />
                </div>
              ) : (
                <QueryBlock
                  t={ramp(frame, inserted + 2, inserted + 14)}
                  source={frame >= picked + 2 ? "卡片" : undefined}
                  count={cardRows.length + 120}
                  chips={frame >= picked + 2 && frame < picked + 30 ? 1 : 0}
                  pressed={pressing("source:卡片") ? "source:卡片" : undefined}
                  table={
                    <TableView
                      state={{
                        cols: BLOCK_COLS,
                        rows: cardRows.map((r, i) => ({ ...r, cells: { ...r.cells, words: WORDS[i % WORDS.length] }, appear: ramp(frame, picked + 6 + i * 3, picked + 18 + i * 3) })),
                        readOnly: true,
                      }}
                    />
                  }
                />
              )}
            </article>
          </div>
        </div>
      </div>
    );
  }

  const scene: Scene = tools => {
    const { frame, pressing, hit, under, typing } = tools;
    const page = pageAt(frame);
    const nav = page === "cards" ? "cards" : page === "articles" || page === "article" ? "articles" : "databases";
    let body: ReactNode;
    let crumb: ReactNode = undefined;
    const overlays: ReactNode[] = [];

    if (page === "db") {
      crumb = `数据库 / ${DB.title}`;
      const { tabs, active } = tabsAt(frame);
      const books = booksAt(frame);
      let view: ReactNode;
      if (active === "kanban") {
        const t = dragEase(ramp(frame, kanbanDrag.from, kanbanDrag.to));
        view = <KanbanView books={books} drag={{ id: "flow", t: frame >= kanbanDrag.from ? t || 0.01 : 0, done: frame >= kanbanDrag.to }} />;
        if (frame >= kanbanDrag.from && frame < kanbanDrag.to) {
          const from = hit("select-from:kanban");
          const to = hit("select-to:kanban");
          const flow = books.find(b => b.id === "flow");
          if (from && to && flow) {
            overlays.push(
              <div key="ghost" className="pointer-events-none absolute z-[400]" style={{ left: mix(from.x, to.x, t) - 138, top: mix(from.y, to.y, t) - 50 }}>
                <KanbanCard book={flow} ghost />
              </div>
            );
          }
        }
      } else if (active === "gallery") view = <GalleryView books={books} />;
      else if (active === "calendar") view = <CalendarView month={MONTH} events={books.flatMap(b => (b.finished ? [{ day: b.finished, title: b.title }] : []))} />;
      else view = <TableView state={tableAt(tools)} />;
      body = (
        <DbWorkspace title={DB.title} tabs={tabs} active={active} pressed={pressing("view-add") ? "view-add" : undefined}>
          {view}
        </DbWorkspace>
      );
      overlays.push(<WindowLayer key="view">{viewDialog(tools)}</WindowLayer>, <WindowLayer key="col">{columnDialog(tools)}</WindowLayer>);
    } else if (page === "dblist") {
      const second = frame >= fr("nav:db2");
      const items = [{ id: "shelf", title: DB.title, meta: "7 行" }, ...(second ? [{ id: "query", title: DB.query, meta: "实时查询", live: true }] : [])];
      const menuT = window01(frame, qu("db:new") + 2, qu("live:open") + 2, 10, 8);
      body = <DatabaseListPage items={items} menu={{ t: menuT, hover: under() === "db-new:live" ? "live" : undefined }} pressed={["db-new", "db:query"].find(h => pressing(h))} />;
      const dialogT = window01(frame, qu("live:open") + 2, qu("live:gen") + 2, 12, 10);
      if (dialogT > 0)
        overlays.push(
          <WindowLayer key="live">
            <LiveQueryDialog
              t={dialogT}
              text={typedText(QU, "live", frame)}
              caret={frame >= qu("live:focus") && frame < qu("live:gen")}
              pressed={pressing("live-generate") ? "live-generate" : undefined}
            />
          </WindowLayer>
        );
    } else if (page === "query") {
      crumb = `数据库 / ${DB.query}`;
      body = queryPage(frame);
    } else if (page === "cards") {
      const saved = fr("card:save");
      const cards = frame >= saved + 4 ? [{ title: FRESH_CARD.title, body: FRESH_CARD.body, tags: [FRESH_CARD.tag], appear: ramp(frame, saved + 4, saved + 20) }, ...LIBRARY] : LIBRARY;
      body = <CardLibraryPage cards={cards} pressed={pressing("card-new") ? "card-new" : undefined} />;
      const dialogT = window01(frame, fr("card:new") + 2, saved + 2, 12, 10);
      if (dialogT > 0) {
        overlays.push(
          <WindowLayer key="card">
            <NewCardDialog
              t={dialogT}
              text={typedText(FR, "card", frame)}
              caret={typing("card") || (frame >= fr("card:focus") && frame < fr("tag:open"))}
              tags={frame >= fr("tag") ? [FRESH_CARD.tag] : []}
              picker={{ t: window01(frame, fr("tag:open") + 2, fr("tag") + 2, 8, 8), hover: under()?.startsWith("tag:") ? under()?.slice(4) : undefined }}
              pressed={pressing("card-save") ? "card-save" : undefined}
            />
          </WindowLayer>
        );
      }
    } else if (page === "articles") {
      body = <ArticleListPage items={ARTICLES} pressed={pressing("article:0") ? "article:0" : undefined} />;
    } else {
      body = articlePage(tools);
    }

    return (
      <>
        <AppWindow active={nav} crumb={crumb} size={FEATURE_WINDOW} pressedNav={tools.pressedNav}>
          {body}
        </AppWindow>
        {overlays}
      </>
    );
  };

  return Object.fromEntries(timeline.chapters.map(c => [c.chapter.id, scene]));
}
