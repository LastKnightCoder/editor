import "../../src/commands/contracts/install";
import "../../src/tailwind.css";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nRuntimeProvider } from "@tau/i18n/react";
import type { QueryDefinition } from "@tau/shared/query-database";
import { startQuery } from "@tau/shared/query-database/client";
import { QueryDatabasePanel } from "../../src/features/shared/query-database/QueryDatabasePanel";
import { initialQueryPresentation } from "../../src/features/shared/query-database/presentation";
import { createQueryReader } from "../../src/features/shared/query-database/read";
import { createCard } from "../../src/commands/card";
import { createArticle } from "../../src/commands/article";
import { createDiaryEntry } from "../../src/commands/diary";
import { createProject, addRootProjectItem } from "../../src/commands/project";
import { readQueryDetail } from "../../src/commands/query-database";
import { EProjectItemType } from "../../src/types/project";
import { queryClient } from "../../src/queryClient";
import { desktopI18n } from "../../src/app/i18n/runtime";
import { rememberDatabaseConnection } from "../../src/services/command-context";
import useSettingStore from "../../src/stores/useSettingStore";
import useDynamicExtensionsStore from "../../src/stores/useDynamicExtensionsStore";
import type { DatabaseConnection } from "../../src/types/database-connection";
import { Editor, Transforms, type Descendant } from "slate";
import { ReactEditor } from "slate-react";
import { getActiveEditingTarget } from "../../src/services/content-editing/active-editor-session";
import type { FixtureInspection } from "./fixture-types";

const bridge = window.electron;
const context = { now: Date.now(), today: "2026-11-29", timeZone: "Asia/Shanghai", params: {} };
const results: {
  name: string;
  ok: boolean;
  ms: number;
  detail?: string;
  metrics?: Record<string, number>;
}[] = [];
let caseFilter: string | undefined;
const paragraph = (text: string): Descendant => ({
  type: "paragraph",
  children: [{ type: "formatted", text }],
});
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
async function until(checker: () => boolean | Promise<boolean>, message: string, timeout = 20000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    if (await checker()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(message);
}
async function scenario(name: string, run: () => Promise<void | Record<string, number>>) {
  if (caseFilter && !name.includes(caseFilter)) return;
  const start = performance.now();
  try {
    const metrics = await run();
    results.push({
      name,
      ok: true,
      ms: Math.round(performance.now() - start),
      ...(metrics ? { metrics } : {}),
    });
  } catch (error) {
    results.push({
      name,
      ok: false,
      ms: Math.round(performance.now() - start),
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  console.log("QUERY_CASE:" + JSON.stringify(results.at(-1)));
}
async function connect(name: string) {
  const connection = await bridge.invoke<DatabaseConnection>("create-or-connect-database", name);
  rememberDatabaseConnection(connection);
  useSettingStore.setState(state => ({
    inited: true,
    setting: { ...state.setting, database: { ...state.setting.database, active: name } },
  }));
}
function run(definition: QueryDefinition) {
  const name = useSettingStore.getState().setting.database.active;
  return startQuery({
    definition,
    context: { ...context, params: definition.params ?? {} },
    read: createQueryReader(name, undefined, new AbortController().signal),
  }).result;
}
const dsl = (code: string, params?: QueryDefinition["params"]): QueryDefinition => ({
  version: 1,
  language: "dsl",
  code,
  ...(params ? { params } : {}),
});

async function verifyQueryDataStress() {
  const unexpected: string[] = [];
  window.addEventListener("unhandledrejection", event => unexpected.push(String(event.reason)));
  window.addEventListener("error", event => unexpected.push(event.message));
  await connect("data.db");
  ({ caseFilter } = await bridge.invoke<{ caseFilter?: string }>("query-detail:config"));
  await useDynamicExtensionsStore.getState().initExtensions();
  const host = document.createElement("div");
  host.style.cssText = "height:900px;width:1200px;display:flex";
  document.body.append(host);
  const root = createRoot(host, { onUncaughtError: error => unexpected.push(String(error)) });
  let panelKey = 0;
  const render = (
    definition: QueryDefinition,
    variant: "page" | "block" = "page",
    viewType = "table"
  ) => {
    const presentation = initialQueryPresentation();
    presentation.views[0].type = viewType;
    presentation.views[0].config.viewOptions = {
      kanban: { groupColumnId: "q:分类" },
      calendar: { dateColumnId: "q:日期" },
    };
    flushSync(() =>
      root.render(
        <I18nRuntimeProvider runtime={desktopI18n}>
          <QueryClientProvider client={queryClient}>
            <DndProvider backend={HTML5Backend}>
              <QueryDatabasePanel
                key={++panelKey}
                definition={definition}
                presentation={presentation}
                variant={variant}
              />
            </DndProvider>
          </QueryClientProvider>
        </I18nRuntimeProvider>
      )
    );
  };
  const openFirst = async (count = 1) => {
    try {
      await until(
        () => Boolean(host.querySelector('button[aria-label="行详情"]')),
        "未出现查询行详情入口",
        8000
      );
    } catch {
      throw new Error(
        `查询详情入口缺失 ${JSON.stringify({ hidden: document.hidden, elements: host.querySelectorAll("*").length, errors: unexpected })}`
      );
    }
    (host.querySelector('button[aria-label="行详情"]') as HTMLButtonElement).click();
    await until(
      () =>
        document.querySelectorAll('[role="dialog"][data-state="open"] [data-slate-editor="true"]')
          .length === count,
      "详情正文编辑器未就绪"
    );
  };
  const close = async () => {
    const button = document.querySelector(
      '[role="dialog"][data-state="open"] button[aria-label="关闭"]'
    ) as HTMLButtonElement | null;
    check(
      button,
      `关闭入口缺失 ${JSON.stringify([...document.querySelectorAll('[role="dialog"][data-state="open"] button')].map(item => item.getAttribute("aria-label")))}`
    );
    button.click();
    try {
      await until(
        () => !document.querySelector('[role="dialog"][data-state="open"]'),
        "详情没有关闭",
        8000
      );
    } catch {
      throw new Error(
        `详情没有关闭 ${JSON.stringify({ errors: unexpected, dialogs: [...document.querySelectorAll('[role="dialog"][data-state="open"]')].map(item => ({ state: item.getAttribute("data-state"), title: item.getAttribute("aria-label"), buttons: [...item.querySelectorAll("button")].map(button => button.getAttribute("aria-label")) })) })}`
      );
    }
  };
  const edit = async (text: string, index = 0, position: "start" | "end" = "end") => {
    const editor = document.querySelectorAll<HTMLElement>(
      '[role="dialog"][data-state="open"] [data-slate-editor="true"]'
    )[index];
    check(editor, "正文编辑器不存在");
    editor.focus();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const active = getActiveEditingTarget();
    if (active && ReactEditor.toDOMNode(active.editor, active.editor) === editor) {
      Transforms.select(
        active.editor,
        position === "start" ? Editor.start(active.editor, []) : Editor.end(active.editor, [])
      );
      ReactEditor.focus(active.editor);
    } else {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(position === "start");
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await bridge.invoke("query-detail:type", text);
    await until(
      () => Boolean(editor.textContent?.includes(text)),
      `原生输入未进入当前正文 ${JSON.stringify({ connected: editor.isConnected, focused: document.activeElement === editor, editable: editor.contentEditable })}`
    );
  };
  const inspect = (id: number) =>
    bridge.invoke<{
      text: string;
      row: { ref_count: number; create_time: number };
      blocks: number;
    }>("query-detail:inspect", id);
  const persisted = (id: number, text: string) =>
    until(async () => (await inspect(id)).text.includes(text), "正文输入没有持久化");

  await scenario("baseline:real-library-detail-resolution", async () => {
    let resolved = 0;
    for (const source of ["cards", "articles", "documents", "diary"]) {
      const result = await run(dsl(`TABLE title FROM ${source} LIMIT 25`));
      check(result.rows.length > 0, "真实资料库来源为空");
      for (const row of result.rows) {
        check(row.detail, "真实来源丢失详情身份");
        await readQueryDetail(row.detail);
        resolved++;
      }
    }
    return { resolved };
  });
  const card = await createCard({
    content: [paragraph("卡片正文基准")],
    tags: ["__query_detail__"],
    isTop: false,
    count: 0,
  });
  const article = await createArticle({
    title: "详情文章",
    author: "",
    tags: [],
    content: [paragraph("文章正文基准")],
    links: [],
    bannerBg: "",
    isTop: false,
    isDelete: false,
    count: 0,
  });
  const project = await createProject({
    title: "详情项目",
    children: [],
    desc: [],
    archived: false,
    pinned: false,
  });
  const [, item] = await addRootProjectItem(project.id, {
    title: "详情文档",
    projectItemType: EProjectItemType.Document,
    refType: "",
    refId: 0,
    children: [],
    count: 0,
    whiteboardContentId: 0,
    content: [paragraph("项目正文基准")],
  });
  check(item, "项目文档创建失败");
  const diary = await createDiaryEntry({
    type: "daily",
    date: "2099-11-29",
    weather: null,
    mood: null,
    tags: [],
    segments: [[paragraph("日记第一段")], [paragraph("日记第二段")]],
  });
  const sourceCases = [
    { source: "cards", id: `card:${card.id}`, contentId: card.contentId, text: "卡片正文基准" },
    {
      source: "articles",
      id: `article:${article.id}`,
      contentId: article.contentId,
      text: "文章正文基准",
    },
    {
      source: "documents",
      id: `document:${item.id}`,
      contentId: item.contentId,
      text: "项目正文基准",
    },
  ];
  for (const sample of sourceCases)
    await scenario(`editor:${sample.source}:open-edit-reopen`, async () => {
      const definition = dsl(
        `TABLE title,wordCount FROM ${sample.source} WHERE id=${JSON.stringify(sample.id)}`
      );
      const before = await inspect(sample.contentId);
      render(definition);
      await openFirst();
      check(
        document
          .querySelector('[role="dialog"][data-state="open"] [data-slate-editor]')
          ?.textContent?.includes(sample.text),
        "详情缺少真实正文"
      );
      const addition = `｜${sample.source}自动保存🙂`;
      await edit(addition);
      await persisted(sample.contentId, addition);
      await close();
      await openFirst();
      check(
        document
          .querySelector('[role="dialog"][data-state="open"] [data-slate-editor]')
          ?.textContent?.includes(addition),
        "重开没有读取已保存正文"
      );
      const after = await inspect(sample.contentId);
      check(
        after.row.create_time === before.row.create_time &&
          after.row.ref_count === before.row.ref_count,
        "编辑改变了正文身份或持有关系"
      );
      await close();
    });
  await scenario("editor:diary:independent-segments", async () => {
    render(dsl(`TABLE title,wordCount FROM diary WHERE id="diary:${diary.id}"`));
    await openFirst(2);
    const addition = "｜仅修改第二段";
    await edit(addition, 1);
    await persisted(diary.segments[1].contentId, addition);
    check(!(await inspect(diary.segments[0].contentId)).text.includes(addition), "日记段间串写");
    await close();
  });
  for (const type of ["gallery", "kanban", "calendar"])
    await scenario(`view:${type}:opens-source-editor`, async () => {
      const title = "视图详情源";
      render(
        dsl(
          `TABLE "${title}" AS 标题, "组A" AS 分类 TYPE select, now() AS 日期 TYPE date FROM cards WHERE id="card:${card.id}"`
        ),
        "page",
        type
      );
      const titleElement = () =>
        [...host.querySelectorAll<HTMLElement>("*")].find(
          element => element.children.length === 0 && element.textContent === title
        );
      await until(() => Boolean(titleElement()), "视图中没有出现来源条目");
      titleElement()?.click();
      await until(
        () =>
          Boolean(
            document.querySelector('[role="dialog"][data-state="open"] [data-slate-editor="true"]')
          ),
        "视图未打开正文详情"
      );
      const addition = `｜${type}视图编辑`;
      await edit(addition);
      await persisted(card.contentId, addition);
      await close();
    });
  await scenario("editor:query-block-and-legacy-script", async () => {
    render(
      {
        version: 1,
        language: "javascript",
        code: `const cards=await data.cards.collect();const card=cards.find(c=>c.id==="card:${card.id}");return {columns:[{key:"title",title:"标题",type:"text"},{key:"source",title:"来源",type:"entity"}],rows:[{id:card.id,values:{title:card.title,source:card.source}}]};`,
      },
      "block"
    );
    await openFirst();
    await edit("｜正文块旧脚本");
    await persisted(card.contentId, "｜正文块旧脚本");
    await close();
  });
  await scenario("editor:explicit-content-handle", async () => {
    const before = await inspect(card.contentId);
    render({
      version: 1,
      language: "javascript",
      code: `return {columns:[{key:"title",title:"正文",type:"text"}],rows:[{id:"raw-content",values:{title:"正文句柄"},detail:{kind:"content",ref:{contentId:${card.contentId},createdAt:${before.row.create_time}}}}]};`,
    });
    await openFirst();
    await edit("｜正文句柄编辑");
    await persisted(card.contentId, "｜正文句柄编辑");
    await close();
    check(
      (await inspect(card.contentId)).row.ref_count === before.row.ref_count,
      "句柄编辑改变了持有关系"
    );
  });
  await scenario("runtime:script-explicit-target-and-user-field", async () => {
    const table = await bridge.invoke<{ id: number }>("query-detail:table", card.contentId);
    const result = await run({
      version: 1,
      language: "javascript",
      params: { tableId: table.id },
      code: `const rows=await data.tables.collect(ctx.params);return {columns:[{key:"detail",title:"说明",type:"text"}],rows:rows.map(r=>({id:r.id,values:{detail:r.detail},detail:ctx.detail(r)}))};`,
    });
    check(result.rows[0].values.detail === "原有 detail 列", "来源元数据覆盖了原字段");
    check(
      result.rows[0].detail?.kind === "entity" && result.rows[0].detail.ref.kind === "table-row",
      "脚本详情没有穿过 Worker"
    );
    render(dsl('TABLE title,field("detail") AS 说明 FROM tables', { tableId: table.id }));
    await openFirst();
    await edit("｜普通表来源");
    await persisted(card.contentId, "｜普通表来源");
    await close();
  });
  await scenario("refresh:row-leaves-results-keeps-editor", async () => {
    const fresh = await createCard({
      content: [paragraph("短正文")],
      tags: [],
      isTop: false,
      count: 0,
    });
    render(dsl(`TABLE title,wordCount FROM cards WHERE id="card:${fresh.id}" AND wordCount<10`));
    await openFirst();
    const editor = document.querySelector('[role="dialog"][data-state="open"] [data-slate-editor]');
    await edit("一次输入足够长让字数超出筛选条件并保留当前编辑器");
    await persisted(fresh.contentId, "超出筛选条件");
    await until(
      () =>
        Boolean(
          document
            .querySelector('[role="dialog"][data-state="open"] [role="status"]')
            ?.textContent?.includes("已离开")
        ),
      "查询未重新执行或详情被关闭"
    );
    check(
      document.querySelector('[role="dialog"][data-state="open"] [data-slate-editor]') === editor,
      "刷新重挂了正文编辑器"
    );
    await edit("｜离开结果后继续输入");
    await persisted(fresh.contentId, "｜离开结果后继续输入");
    await close();
  });
  await scenario("editor:next-previous-keeps-source-writes-separated", async () => {
    const first = await createCard({
      content: [paragraph("切换第一正文")],
      tags: [],
      isTop: false,
      count: 0,
    });
    const second = await createCard({
      content: [paragraph("切换第二正文")],
      tags: [],
      isTop: false,
      count: 0,
    });
    render(
      dsl(
        `TABLE title FROM cards WHERE id="card:${first.id}" OR id="card:${second.id}" SORT createdAt ASC`
      )
    );
    await openFirst();
    await edit("｜第一份输入");
    (
      document.querySelector(
        '[role="dialog"][data-state="open"] button[aria-label="下一条"]'
      ) as HTMLButtonElement
    ).click();
    await until(
      () =>
        Boolean(
          document
            .querySelector('[role="dialog"][data-state="open"] [data-slate-editor]')
            ?.textContent?.includes("切换第二正文")
        ),
      "下一条未切换到第二份正文"
    );
    await edit("｜第二份输入");
    await close();
    await persisted(first.contentId, "｜第一份输入");
    await persisted(second.contentId, "｜第二份输入");
    check(
      !(await inspect(first.contentId)).text.includes("｜第二份输入") &&
        !(await inspect(second.contentId)).text.includes("｜第一份输入"),
      "切换行后正文串写"
    );
  });
  await scenario("stress:rapid-open-edit-close", async () => {
    const definition = dsl(`TABLE title FROM cards WHERE id="card:${card.id}"`);
    render(definition);
    const rounds = 25;
    for (let index = 0; index < rounds; index++) {
      await openFirst();
      await edit(`｜循环${index}`);
      await close();
    }
    await persisted(card.contentId, `｜循环${rounds - 1}`);
    const saved = await inspect(card.contentId);
    for (let index = 0; index < rounds; index++)
      check(saved.text.includes(`｜循环${index}`), "快速关闭丢失输入");
    return { rounds };
  });
  await scenario("stress:long-content-preserves-all-blocks", async () => {
    const blocks = 500;
    const long = await createCard({
      content: Array.from({ length: blocks }, (_, index) => paragraph(`长文段${index}中文🙂`)),
      tags: [],
      isTop: false,
      count: 0,
    });
    render(dsl(`TABLE title FROM cards WHERE id="card:${long.id}"`));
    await openFirst();
    await edit("｜长文编辑输入", 0, "start");
    await persisted(long.contentId, "｜长文编辑输入");
    await close();
    const saved = await inspect(long.contentId);
    check(
      saved.blocks === blocks &&
        saved.text.includes("长文段0") &&
        saved.text.includes(`长文段${blocks - 1}`),
      "长文编辑丢失块"
    );
    return { blocks };
  });
  await scenario("isolation:switch-library-stops-old-editor", async () => {
    render(dsl(`TABLE title FROM cards WHERE id="card:${card.id}"`));
    await openFirst();
    await bridge.invoke("query-stress:create-other");
    await connect("other.db");
    await until(
      () => !document.querySelector('[role="dialog"][data-state="open"]'),
      "切库后旧详情仍可交互"
    );
    await connect("data.db");
  });
  await scenario("failure:deleted-source-disables-editor", async () => {
    render(dsl(`TABLE title FROM articles WHERE id="article:${article.id}"`));
    await openFirst();
    await bridge.invoke("delete-article", article.id);
    await until(
      () =>
        Boolean(document.querySelector('[role="dialog"][data-state="open"] [role="alert"]')) &&
        !document.querySelector(
          '[role="dialog"][data-state="open"] [data-slate-editor][contenteditable="true"]'
        ),
      "删除来源未停止编辑并展示错误"
    );
    await close();
  });
  root.unmount();
  await until(() => !document.querySelector("iframe"), "查询运行环境未释放");
  const inspection = await bridge.invoke<FixtureInspection>("query-stress:inspect");
  return {
    results,
    failed: results.filter(result => !result.ok).length + unexpected.length,
    unexpected,
    integrity: inspection.quickCheck,
    foreignKeys: inspection.foreignKeys,
  };
}

Object.assign(window, { verifyQueryDataStress });
