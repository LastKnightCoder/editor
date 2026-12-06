import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import Database from "better-sqlite3";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { fallbackCommandContext } from "@tau/rpc";
import "@/commands/contracts/install";
import useDynamicExtensionsStore from "@/stores/useDynamicExtensionsStore";
import { EProjectItemType, type ProjectLinkSourceType } from "@/types/project";
import { must } from "../../../../src-electron/main/test-support";
import { ToolRegistry } from "@/tools/toolRegistry";
import { rememberDatabaseConnection } from "@/services/command-context";
import { MCP_PROVIDERS } from "../index";
import CardTable from "../../../../src-electron/main/modules/tables/card";
import ArticleTable from "../../../../src-electron/main/modules/tables/article";
import ProjectTable from "../../../../src-electron/main/modules/tables/project";
import { executeDatabaseCommand } from "../../../../src-electron/main/modules/database-command";

vi.mock("electron");
vi.mock("../../../../src-electron/main/modules/video-note-index-queue");

const { ipc } = vi.hoisted(() => {
  const ipc = vi.fn();
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: { invoke: ipc, on: vi.fn(), off: vi.fn() },
  });
  return { ipc };
});

beforeAll(() => useDynamicExtensionsStore.getState().initExtensions(), 60000);

const databaseName = "tools.db";
let directory: string;
let db: Database.Database;
let registry: ToolRegistry;
let calls: number;
const commandContext = {
  ...fallbackCommandContext,
  broadcastAll: vi.fn(),
  broadcastOthers: vi.fn(),
};
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "tau-document-tools-"));
  db = new Database(join(directory, databaseName));
  db.pragma("journal_mode = WAL");
  db.exec(schema);
  commandContext.broadcastAll.mockClear();
  commandContext.broadcastOthers.mockClear();
  rememberDatabaseConnection({ databaseName, connectionId: "fixture" });
  const handlers = {
    ...CardTable.getListenEvents(),
    ...ArticleTable.getListenEvents(),
    ...ProjectTable.getListenEvents(),
  };
  ipc.mockImplementation(async (event: keyof typeof handlers, request: unknown, scope: unknown) => {
    expect(scope).toMatchObject({
      toolDatabaseName: databaseName,
      toolDatabaseConnection: "fixture",
    });
    return Reflect.apply(executeDatabaseCommand, undefined, [
      db,
      handlers[event],
      db,
      request,
      commandContext,
    ]);
  });
  vi.spyOn(console, "debug").mockImplementation(() => undefined);
  registry = new ToolRegistry();
  for (const provider of MCP_PROVIDERS.filter(provider =>
    ["article-tools", "card-tools", "project-document-tools"].includes(provider.id)
  ))
    registry.registerTools(provider.id, provider.tools(), provider.defaultEnabled);
  calls = 0;
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function run(name: string, args: object) {
  const result = await registry.executeToolCall(
    { type: "function", id: String(++calls), function: { name, arguments: JSON.stringify(args) } },
    { databaseName }
  );
  if (!result || result.isParameterError) throw new Error(result?.content ?? "缺少工具结果");
  // 真实 IPC 会让出事件循环，压力夹具也不能用纯微任务链阻塞测试进程通信。
  if (process.env.TAU_DOCUMENT_TOOL_STRESS === "1" && calls % 64 === 0) await yieldTurn();
  return JSON.parse(result.content);
}

const project = (title: string) =>
  ProjectTable.createProject(db, { title, desc: [], children: [], pinned: false, archived: false })
    .id;
const create = (projectId: number, parentId = 0) =>
  run("create_project_document", { projectId, parentId, title: "文档", markdown: "真实正文" });
const move = (
  documentId: number,
  projectId: number,
  parentId: number,
  targetProjectId: number,
  targetParentId: number,
  index?: number
) => {
  const children = (
    targetParentId
      ? must(ProjectTable.getProjectItem(db, targetParentId)).children
      : ProjectTable.getProject(db, targetProjectId).children
  ).filter(id => id !== documentId);
  const anchor = index === undefined ? undefined : children[index];
  return run("move_project_document", {
    documentId,
    documentTitle: must(ProjectTable.getProjectItem(db, documentId)).title,
    projectId,
    parentId,
    targetProjectId,
    targetDocumentId: anchor ?? targetParentId,
    placement: anchor === undefined ? "inside" : "before",
    ...(anchor === undefined ? {} : { targetParentId }),
  });
};
const remove = (documentId: number, projectId: number, parentId: number) =>
  run("delete_project_document", { documentId, projectId, parentId });

const link = (
  sourceType: ProjectLinkSourceType,
  sourceId: number,
  projectId: number,
  parentId = 0
) => run("link_to_project", { sourceType, sourceId, projectId, parentId });

function storedState() {
  return ["articles", "project", "project_item", "content_documents", "contents", "operation"].map(
    table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
  );
}

it("从文章或任一关联文档改名时，全部挂载同步且正文、标签和独立副本保留", async () => {
  const a = project("资料"),
    b = project("写作");
  const parent = await create(a);
  const article = await run("create_article", {
    title: "原标题",
    markdown: "保留这段正文",
    tags: ["资料"],
  });
  const root = await link("article", article.articleId, a);
  const child = await link("article", article.articleId, a, parent.documentId);
  await link("document", root.documentId, b);
  const independent = await create(b);
  const originalArticle = ArticleTable.getArticleById(db, article.articleId);
  const originalIndependent = ProjectTable.getProjectItem(db, independent.documentId);
  const originalDocuments = [root, child].map(ref =>
    must(ProjectTable.getProjectItem(db, ref.documentId))
  );
  const contentBefore = db.prepare("SELECT * FROM contents ORDER BY id").all();
  const documentsBefore = db.prepare("SELECT * FROM content_documents ORDER BY content_id").all();

  for (const [name, args, title] of [
    ["update_article_title", { articleId: article.articleId }, "文章侧改名"],
    ["update_project_document_title", { documentId: child.documentId }, "项目侧改名"],
  ] as const) {
    expect(await run(name, { ...args, title })).toMatchObject({
      contentId: article.contentId,
      title,
    });
    expect(ArticleTable.getArticleById(db, article.articleId)).toMatchObject({
      title,
      tags: originalArticle.tags,
      contentId: originalArticle.contentId,
      isTop: originalArticle.isTop,
    });
    for (const original of originalDocuments) {
      expect(ProjectTable.getProjectItem(db, original.id)).toMatchObject({
        title,
        contentId: original.contentId,
        tags: original.tags,
        parents: original.parents,
        projects: original.projects,
        children: original.children,
      });
    }
    for (const projectId of [a, b])
      expect(
        ProjectTable.getProjectTree(db, projectId).find(item => item.id === root.documentId)?.title
      ).toBe(title);
    expect(ProjectTable.getProjectItem(db, independent.documentId)).toEqual(originalIndependent);
    expect(db.prepare("SELECT * FROM contents ORDER BY id").all()).toEqual(contentBefore);
    expect(db.prepare("SELECT * FROM content_documents ORDER BY content_id").all()).toEqual(
      documentsBefore
    );
    const saved = storedState();
    await run(name, { ...args, title });
    expect(storedState()).toEqual(saved);
  }
});

it.each(["article", "project_document"] as const)(
  "经 %s 工具改名时关联记录写入失败则全部回滚，重试后统一生效",
  async kind => {
    const projectId = project("事务");
    const parent = await create(projectId);
    const article = await run("create_article", { title: "原文章", markdown: "原正文" });
    const root = await link("article", article.articleId, projectId);
    const child = await link("article", article.articleId, projectId, parent.documentId);
    const args =
      kind === "article" ? { articleId: article.articleId } : { documentId: root.documentId };
    const before = storedState();
    commandContext.broadcastAll.mockClear();
    commandContext.broadcastOthers.mockClear();
    db.exec(`CREATE TEMP TRIGGER fail_title BEFORE UPDATE OF title ON project_item
      WHEN NEW.id=${child.documentId} BEGIN SELECT RAISE(ABORT, '关联标题写入中断'); END`);
    await expect(run(`update_${kind}_title`, { ...args, title: "新标题" })).rejects.toThrow(
      "关联标题写入中断"
    );
    expect(storedState()).toEqual(before);
    expect(commandContext.broadcastAll).not.toHaveBeenCalled();
    expect(commandContext.broadcastOthers).not.toHaveBeenCalled();
    db.exec("DROP TRIGGER fail_title");
    await run(`update_${kind}_title`, { ...args, title: "新标题" });
    expect(ArticleTable.getArticleById(db, article.articleId).title).toBe("新标题");
    for (const ref of [root, child])
      expect(ProjectTable.getProjectItem(db, ref.documentId)?.title).toBe("新标题");
    expect(commandContext.broadcastAll.mock.calls).toContainEqual([
      "article:updated",
      { databaseName, articleId: article.articleId },
    ]);
  }
);

it("经工具新建的 Markdown 正文可读，删除实体只释放自己的正文持有", async () => {
  const projectId = project("持有者");
  for (const kind of ["card", "article"]) {
    const key = kind + "Id";
    const entity = await run("create_" + kind, {
      markdown: "**正文保留**",
      tags: [" 标签 "],
      ...(kind === "article" ? { title: "标题" } : {}),
    });
    const [, ref] = ProjectTable.addRootProjectItem(db, projectId, {
      title: "共用",
      content: [],
      count: 0,
      children: [],
      refType: kind,
      refId: entity[key],
      projectItemType: EProjectItemType.Document,
      whiteboardContentId: 0,
    });
    expect(ref?.contentId).toBe(entity.contentId);
    const before = storedState();
    expect(
      await run("link_to_project", { sourceType: kind, sourceId: entity[key], projectId })
    ).toMatchObject({
      changed: false,
      documentId: must(ref).id,
      contentId: entity.contentId,
    });
    expect(storedState()).toEqual(before);
    await run("delete_" + kind, { [key]: entity[key] });
    expect(
      db.prepare("SELECT content,ref_count FROM content_snapshots WHERE id=?").get(entity.contentId)
    ).toMatchObject({ content: expect.stringContaining("正文保留"), ref_count: 1 });
    await remove(must(ref).id, projectId, 0);
    expect(
      db.prepare("SELECT id FROM content_snapshots WHERE id=?").get(entity.contentId)
    ).toBeUndefined();
  }
}, 60000);

it("跨项目移动时保留其他挂载，失败后原目录、正文和操作流水可继续使用", async () => {
  const a = project("甲"),
    b = project("乙"),
    c = project("丙");
  const parent = (await create(a)).documentId;
  ProjectTable.addRefRootProjectItem(db, b, parent);
  const child = await create(a, parent);
  const leaf = await create(b, child.documentId);
  ProjectTable.addRefRootProjectItem(db, b, leaf.documentId);
  const target = (await create(c)).documentId;
  const before = storedState();
  db.exec(`CREATE TEMP TRIGGER fail_target BEFORE UPDATE OF children ON project_item WHEN NEW.id=${target}
    BEGIN SELECT RAISE(ABORT, '目标写入中断'); END`);
  await expect(move(child.documentId, a, parent, c, target)).rejects.toThrow("目标写入中断");
  expect(storedState()).toEqual(before);
  db.exec("DROP TRIGGER fail_target");
  await move(child.documentId, a, parent, c, target);
  expect(ProjectTable.getProjectItem(db, child.documentId)).toMatchObject({
    contentId: child.contentId,
    parents: [target],
    projects: [c],
  });
  expect(ProjectTable.getProjectItem(db, leaf.documentId)?.projects.sort()).toEqual([b, c].sort());
  const after = storedState();
  await expect(move(child.documentId, b, parent, c, 0)).rejects.toThrow();
  await expect(move(target, c, 0, b, leaf.documentId)).rejects.toThrow();
  await expect(remove(child.documentId, b, target)).rejects.toThrow();
  expect(storedState()).toEqual(after);
  await remove(child.documentId, c, target);
  expect(ProjectTable.getProjectItem(db, leaf.documentId)).toMatchObject({
    contentId: leaf.contentId,
    parents: [],
    projects: [b],
  });
  expect((await remove(leaf.documentId, b, 0)).stillMounted).toBe(false);
});

it("从两个项目访问同一父目录可重排，独立根挂载在移除父子边后保留", async () => {
  const a = project("甲");
  const b = project("乙");
  const shared = (await create(a)).documentId;
  ProjectTable.addRefRootProjectItem(db, b, shared);
  const child = await create(a, shared);
  const sibling = await create(b, shared);
  ProjectTable.addRefRootProjectItem(db, b, child.documentId);

  expect(await move(child.documentId, a, shared, b, shared, 1)).toMatchObject({
    projectId: b,
    parentId: shared,
    index: 1,
  });
  expect(ProjectTable.getProjectItem(db, shared)?.children).toEqual([
    sibling.documentId,
    child.documentId,
  ]);
  const before = storedState();
  await expect(move(child.documentId, a, shared, b, 0)).rejects.toThrow("已挂载");
  await expect(move(shared, a, 0, b, 0)).rejects.toThrow("已挂载");
  await expect(
    run("move_project_document", {
      documentId: child.documentId,
      documentTitle: "文档",
      projectId: a,
      parentId: shared,
      targetProjectId: a,
      targetDocumentId: sibling.documentId,
      targetParentId: 0,
      placement: "before",
    })
  ).rejects.toThrow("目标文档已不在指定父目录");
  expect(storedState()).toEqual(before);
  expect(await remove(child.documentId, a, shared)).toMatchObject({ stillMounted: true });
  expect(ProjectTable.getProjectItem(db, shared)?.children).toEqual([sibling.documentId]);
  expect(ProjectTable.getProjectItem(db, child.documentId)).toMatchObject({
    projects: [b],
    parents: [],
    contentId: child.contentId,
  });
});

it("放到目标下方或上方时与目标同级，保留子树和正文，重复执行不再写入", async () => {
  // 用户反馈从子目录移到价格表同级时，文档被错误放进目标内部或项目根部。
  const projectId = project("产品知识");
  const section = (await create(projectId)).documentId;
  const price = (await create(projectId, section)).documentId;
  const archive = (await create(projectId, price)).documentId;
  const leaf = (await create(projectId, archive)).documentId;
  const tail = (await create(projectId, section)).documentId;
  const contents = db.prepare("SELECT * FROM contents ORDER BY id").all();
  const place = (parentId: number, placement: "before" | "after") =>
    run("move_project_document", {
      projectId,
      parentId,
      documentId: archive,
      documentTitle: "文档",
      targetProjectId: projectId,
      targetDocumentId: price,
      placement,
    });

  expect(await place(price, "after")).toMatchObject({ parentId: section, index: 1 });
  expect(ProjectTable.getProjectItem(db, section)?.children).toEqual([price, archive, tail]);
  expect(ProjectTable.getProjectItem(db, price)?.children).toEqual([]);
  expect(ProjectTable.getProjectItem(db, archive)?.children).toEqual([leaf]);
  expect(ProjectTable.getProjectItem(db, archive)?.parents).toEqual([section]);
  expect(ProjectTable.getProject(db, projectId).children).toEqual([section]);
  expect(await place(section, "before")).toMatchObject({ parentId: section, index: 0 });
  expect(ProjectTable.getProjectItem(db, section)?.children).toEqual([archive, price, tail]);
  const beforeRetry = storedState();
  await place(section, "before");
  expect(storedState()).toEqual(beforeRetry);
  expect(db.prepare("SELECT * FROM contents ORDER BY id").all()).toEqual(contents);
});

it("同级条目前后移动按移除源条目后的目标位置计算，根目录与内部落点不混淆", async () => {
  const projectId = project("顺序");
  const a = (await create(projectId)).documentId;
  const b = (await create(projectId)).documentId;
  const c = (await create(projectId)).documentId;
  const place = (documentId: number, targetDocumentId: number, placement: "before" | "after") =>
    run("move_project_document", {
      projectId,
      parentId: 0,
      documentId,
      documentTitle: "文档",
      targetProjectId: projectId,
      targetDocumentId,
      placement,
    });
  await place(a, b, "after");
  expect(ProjectTable.getProject(db, projectId).children).toEqual([b, a, c]);
  await place(c, b, "before");
  expect(ProjectTable.getProject(db, projectId).children).toEqual([c, b, a]);
  await place(c, a, "after");
  expect(ProjectTable.getProject(db, projectId).children).toEqual([b, a, c]);
  await move(c, projectId, 0, projectId, a);
  expect(ProjectTable.getProject(db, projectId).children).toEqual([b, a]);
  expect(ProjectTable.getProjectItem(db, a)?.children).toEqual([c]);
  await move(c, projectId, a, projectId, 0);
  expect(ProjectTable.getProject(db, projectId).children).toEqual([b, a, c]);
});

it("目标有多处挂载时要求明确父目录，缺失、过期、自身和成环目标均不改写数据", async () => {
  const projectId = project("多处挂载");
  const otherProjectId = project("其他");
  const branch = (await create(projectId)).documentId;
  const anchor = (await create(projectId, branch)).documentId;
  const source = (await create(projectId)).documentId;
  const leaf = (await create(projectId, source)).documentId;
  await link("document", anchor, projectId);
  const args = {
    projectId,
    parentId: 0,
    documentId: source,
    documentTitle: "文档",
    targetProjectId: projectId,
    targetDocumentId: anchor,
    placement: "after",
  };
  const original = storedState();
  await expect(
    run("move_project_document", { ...args, documentTitle: "其他文档" })
  ).rejects.toThrow("源文档 ID 与标题不匹配");
  await expect(run("move_project_document", args)).rejects.toThrow("多处挂载");
  await expect(
    run("move_project_document", { ...args, targetProjectId: otherProjectId })
  ).rejects.toThrow("目标文档不在指定项目");
  await expect(run("move_project_document", { ...args, targetDocumentId: 999999 })).rejects.toThrow(
    "目标文档不存在"
  );
  await expect(run("move_project_document", { ...args, targetDocumentId: source })).rejects.toThrow(
    "自身"
  );
  await expect(run("move_project_document", { ...args, targetDocumentId: leaf })).rejects.toThrow(
    "不能移动"
  );
  await expect(run("move_project_document", { ...args, targetDocumentId: 0 })).rejects.toThrow(
    "根目录只支持 inside"
  );
  await expect(
    run("move_project_document", { ...args, placement: "inside", targetParentId: 0 })
  ).rejects.toThrow("inside 不接受 targetParentId");
  expect(storedState()).toEqual(original);

  await run("move_project_document", { ...args, targetParentId: 0 });
  expect(ProjectTable.getProject(db, projectId).children).toEqual([branch, anchor, source]);
  await run("move_project_document", { ...args, targetParentId: branch });
  expect(ProjectTable.getProject(db, projectId).children).toEqual([branch, anchor]);
  expect(ProjectTable.getProjectItem(db, branch)?.children).toEqual([anchor, source]);
  expect(ProjectTable.getProjectItem(db, source)?.children).toEqual([leaf]);
});

it("支持移动 video-note 等非文档项目条目，但删除工具仍仅限项目文档", async () => {
  // 反馈回归：项目树允许将 video-note 拖进另一集下方，但 move_project_document 此前因按文档类型拦截导致无法移回。
  const projectId = project("课程");
  const targetProjectId = project("归档");
  const [, ep3] = ProjectTable.addRootProjectItem(db, projectId, {
    title: "03 第三集",
    content: [],
    count: 0,
    children: [],
    refType: "video-note",
    refId: 301,
    projectItemType: EProjectItemType.VideoNote,
    whiteboardContentId: 0,
  });
  const ep3Id = must(ep3).id;
  const [, ep4] = must(
    ProjectTable.addChildProjectItem(db, ep3Id, {
      title: "04 第四集",
      content: [],
      count: 0,
      children: [],
      refType: "video-note",
      refId: 401,
      projectItemType: EProjectItemType.VideoNote,
      whiteboardContentId: 0,
    })
  );
  const ep4Id = must(ep4).id;
  const noteUnderEp4 = (await create(projectId, ep4Id)).documentId;

  expect(
    await run("move_project_document", {
      projectId,
      parentId: ep3Id,
      documentId: ep4Id,
      documentTitle: "04 第四集",
      targetProjectId: projectId,
      targetDocumentId: ep3Id,
      placement: "after",
    })
  ).toMatchObject({
    projectId,
    parentId: 0,
    documentId: ep4Id,
    contentId: 0,
    index: 1,
    stillMounted: true,
  });
  expect(ProjectTable.getProject(db, projectId).children).toEqual([ep3Id, ep4Id]);
  expect(ProjectTable.getProjectItem(db, ep3Id)?.children).toEqual([]);
  expect(ProjectTable.getProjectItem(db, ep4Id)).toMatchObject({
    parents: [],
    projects: [projectId],
    children: [noteUnderEp4],
    projectItemType: EProjectItemType.VideoNote,
    refType: "video-note",
    refId: 401,
  });

  await run("move_project_document", {
    projectId,
    parentId: 0,
    documentId: ep4Id,
    documentTitle: "04 第四集",
    targetProjectId,
    targetDocumentId: 0,
    placement: "inside",
  });
  expect(ProjectTable.getProject(db, projectId).children).toEqual([ep3Id]);
  expect(ProjectTable.getProject(db, targetProjectId).children).toEqual([ep4Id]);
  expect(ProjectTable.getProjectItem(db, ep4Id)?.projects).toEqual([targetProjectId]);
  expect(ProjectTable.getProjectItem(db, noteUnderEp4)?.projects).toEqual([targetProjectId]);

  const beforeDelete = storedState();
  await expect(remove(ep4Id, targetProjectId, 0)).rejects.toThrow("指定条目不是项目文档");
  expect(storedState()).toEqual(beforeDelete);
});

it("同一正文的卡片和文章分别关联，同目录重试保留各自的位置", async () => {
  const target = project("共享正文");
  const card = await run("create_card", { markdown: "共同正文" });
  const article = ArticleTable.buildArticleFromContent(db, card.contentId, "访谈结论");
  const cardLink = await link("card", card.cardId, target);
  const articleLink = await link("article", article.id, target);
  expect(cardLink.documentId).not.toBe(articleLink.documentId);
  expect(articleLink.contentId).toBe(cardLink.contentId);
  const before = storedState();
  expect(await link("article", article.id, target)).toMatchObject({
    changed: false,
    documentId: articleLink.documentId,
    index: 1,
  });
  expect(await link("card", card.cardId, target)).toMatchObject({
    changed: false,
    documentId: cardLink.documentId,
    index: 0,
  });
  expect(storedState()).toEqual(before);
  await remove(cardLink.documentId, target, 0);
  expect(ProjectTable.getProject(db, target).children).toEqual([articleLink.documentId]);
  expect(db.prepare("SELECT ref_count FROM contents WHERE id=?").pluck().get(card.contentId)).toBe(
    3
  );
});

it.each(["article", "document"] as const)(
  "已有 %s 可关联到根目录和子目录，保留原来源且重复关联不写库",
  async sourceType => {
    const original = project("原位置"),
      target = project("目标");
    const parent = await create(target);
    const source =
      sourceType === "article"
        ? await run("create_article", {
            title: "已有文章",
            markdown: "原文章正文",
            tags: ["来源标签"],
          })
        : await run("create_project_document", {
            projectId: original,
            title: "已有文档",
            markdown: "原文档正文",
            tags: ["来源标签"],
          });
    const sourceId = sourceType === "article" ? source.articleId : source.documentId;
    const child = sourceType === "document" ? await create(original, sourceId) : null;
    const rootLink = await link(sourceType, sourceId, target);
    const childLink = await link(sourceType, sourceId, target, parent.documentId);
    expect(rootLink.contentId).toBe(source.contentId);
    expect(childLink.contentId).toBe(source.contentId);
    expect(ProjectTable.getProjectItem(db, rootLink.documentId)?.tags).toEqual(["来源标签"]);
    if (sourceType === "document") {
      expect(rootLink.documentId).toBe(sourceId);
      expect(childLink.documentId).toBe(sourceId);
      expect(ProjectTable.getProject(db, original).children).toContain(sourceId);
      expect(ProjectTable.getProjectItem(db, sourceId)?.children).toContain(child?.documentId);
    } else expect(ArticleTable.getArticleById(db, sourceId).contentId).toBe(source.contentId);
    const before = storedState();
    expect(await link(sourceType, sourceId, target)).toMatchObject({
      documentId: rootLink.documentId,
      changed: false,
    });
    expect(await link(sourceType, sourceId, target, parent.documentId)).toMatchObject({
      documentId: childLink.documentId,
      changed: false,
    });
    expect(storedState()).toEqual(before);
  }
);

it("关联前校验目标目录和来源，拒绝形成环并保留原挂载", async () => {
  const a = project("来源"),
    b = project("目标");
  const root = await create(a);
  const child = await create(a, root.documentId);
  await link("document", child.documentId, b);
  const before = storedState();
  await expect(link("document", root.documentId, b, child.documentId)).rejects.toThrow("子文档");
  await expect(link("document", child.documentId, a, child.documentId)).rejects.toThrow("自身");
  await expect(link("document", child.documentId, b, root.documentId)).rejects.toThrow("父文档");
  for (const kind of ["card", "article", "document"] as const)
    await expect(link(kind, 999999, b)).rejects.toThrow("不存在");
  expect(storedState()).toEqual(before);
});

it.runIf(process.env.TAU_DOCUMENT_TOOL_STRESS === "1").each([17, 913])(
  "标题压力：大量关联在混合改名、并发请求、失败重试与重开后保持一致（种子 %i）",
  async seed => {
    let state = seed;
    const random = (limit: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 2 ** 32) * limit);
    };
    const started = performance.now();
    const projects = Array.from({ length: 6 }, (_, index) => project(`标题压力 ${index}`));
    const roots = new Map(projects.map(id => [id, [] as number[]]));
    const groups: { articleId: number; contentId: number; ids: number[]; title: string }[] = [];
    const samples: Record<string, number[]> = { article: [], project_document: [] };
    const capacity: Record<string, number[]> = {};
    let injected = 0,
      reopened = 0,
      concurrent = 0,
      noops = 0;
    const sizes = [1, 10, 100, 1000, ...Array<number>(96).fill(12), ...Array<number>(40).fill(100)];
    const insert = db.prepare(`INSERT INTO project_item
      (create_time,update_time,title,content_id,children,parents,projects,ref_type,ref_id,project_item_type,tags)
      VALUES(1,1,?,?,'[]','[]',?,'article',?,'document','[]')`);
    for (const [index, size] of sizes.entries()) {
      const title = `来源 ${index}`;
      const article = await run("create_article", {
        title,
        markdown: index === 3 ? "完整正文🙂".repeat(16000) : `独立正文 ${index}`,
      });
      const ids = db.transaction(() => {
        const ids: number[] = [];
        for (let i = 0; i < size; i++) {
          const projectId = projects[(index + i) % projects.length];
          const id = Number(
            insert.run(title, article.contentId, JSON.stringify([projectId]), article.articleId)
              .lastInsertRowid
          );
          ids.push(id);
          must(roots.get(projectId)).push(id);
        }
        db.prepare("UPDATE contents SET ref_count=? WHERE id=?").run(size + 1, article.contentId);
        return ids;
      })();
      groups.push({
        articleId: Number(article.articleId),
        contentId: Number(article.contentId),
        ids,
        title,
      });
    }
    db.transaction(() => {
      for (const [id, children] of roots)
        db.prepare("UPDATE project SET children=? WHERE id=?").run(JSON.stringify(children), id);
    })();
    for (const group of groups.slice(4, 20))
      await link(
        "document",
        group.ids[0],
        projects[(random(projects.length - 1) + 1 + groups.indexOf(group)) % projects.length]
      );

    const bodies = () =>
      ["contents", "content_documents"].map(table =>
        db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
      );
    const metadata = () => [
      db
        .prepare("SELECT id,content_id,tags,is_top,banner_bg,is_delete FROM articles ORDER BY id")
        .all(),
      db
        .prepare(
          "SELECT id,content_id,tags,children,parents,projects,ref_type,ref_id,project_item_type FROM project_item ORDER BY id"
        )
        .all(),
      db.prepare("SELECT * FROM project ORDER BY id").all(),
    ];
    const originalBodies = bodies(),
      originalMetadata = metadata();
    const audit = () => {
      expect(db.prepare("SELECT id,title FROM articles ORDER BY id").all()).toEqual(
        groups
          .map(group => ({ id: group.articleId, title: group.title }))
          .sort((a, b) => a.id - b.id)
      );
      expect(db.prepare("SELECT id,title FROM project_item ORDER BY id").all()).toEqual(
        groups
          .flatMap(group => group.ids.map(id => ({ id, title: group.title })))
          .sort((a, b) => a.id - b.id)
      );
      expect(bodies()).toEqual(originalBodies);
      expect(metadata()).toEqual(originalMetadata);
    };
    const rename = async (
      group: (typeof groups)[number],
      kind: "article" | "project_document",
      title: string,
      measure = true
    ) => {
      const before = performance.now();
      const result = await run(`update_${kind}_title`, {
        ...(kind === "article"
          ? { articleId: group.articleId }
          : { documentId: group.ids[random(group.ids.length)] }),
        title,
      });
      const elapsed = performance.now() - before;
      expect(result).toMatchObject({ title, contentId: group.contentId });
      group.title = title;
      if (measure) samples[kind].push(elapsed);
      return elapsed;
    };
    for (let i = 0; i < 8; i++)
      await rename(groups[4], i % 2 ? "article" : "project_document", `预热 ${i}`, false);
    for (const group of groups.slice(0, 4)) {
      const timings: number[] = [];
      for (let i = 0; i < 12; i++)
        timings.push(
          await rename(
            group,
            i % 2 ? "article" : "project_document",
            `容量 ${group.ids.length} / ${i}`
          )
        );
      capacity[String(group.ids.length)] = timings;
    }
    for (let i = 0; i < 2000; i++) {
      const group = groups[random(100)];
      const kind = i % 2 ? "article" : "project_document";
      if (i % 100 === 0) {
        const before = storedState();
        const rejected = `故障 ${seed} / ${i}`;
        db.exec(`CREATE TEMP TRIGGER reject_title_stress BEFORE UPDATE OF title ON project_item
          WHEN NEW.id=${group.ids.at(-1)} AND NEW.title='${rejected}'
          BEGIN SELECT RAISE(ABORT, '标题压力注入故障'); END`);
        await expect(rename(group, kind, rejected)).rejects.toThrow("标题压力注入故障");
        db.exec("DROP TRIGGER reject_title_stress");
        expect(storedState()).toEqual(before);
        injected++;
      }
      await rename(group, kind, `改名 ${seed} / ${i} / 中英🙂 ' " & <>`);
      if (i % 25 === 0) {
        const before = db.prepare("SELECT total_changes()").pluck().get();
        await rename(group, kind, group.title);
        expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(before);
        noops++;
      }
      if (i % 32 === 0) {
        const batch = Array.from({ length: 8 }, (_, j) => `并发 ${seed} / ${i} / ${j}`);
        await Promise.all(
          batch.map((title, j) => rename(group, j % 2 ? "article" : "project_document", title))
        );
        expect(group.title).toBe(batch.at(-1));
        concurrent += batch.length;
      }
      if (i % 100 === 0) audit();
      if (i % 500 === 499) {
        db.close();
        db = new Database(join(directory, databaseName));
        db.pragma("journal_mode = WAL");
        reopened++;
        audit();
      }
    }
    audit();
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(db.pragma("foreign_key_check")).toEqual([]);
    const summarize = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      const percentile = (fraction: number) =>
        Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(2));
      return {
        samples: sorted.length,
        p50Ms: percentile(0.5),
        p95Ms: percentile(0.95),
        maxMs: sorted.at(-1),
      };
    };
    const report = {
      seed,
      groups: groups.length,
      projectDocuments: sizes.reduce((sum, n) => sum + n, 0),
      largeBodyUtf16Units: 16000 * "完整正文🙂".length,
      calls,
      injected,
      reopened,
      concurrent,
      noops,
      elapsedMs: Math.round(performance.now() - started),
      latency: Object.fromEntries(
        Object.entries(samples).map(([key, values]) => [key, summarize(values)])
      ),
      capacity: Object.fromEntries(
        Object.entries(capacity).map(([key, values]) => [key, summarize(values)])
      ),
      scope:
        "Production ToolRegistry/providers/main handlers with real SQLite WAL; IPC transport and broadcast delivery replaced by the test host; excludes UI and network latency.",
    };
    const reportDirectory = join(process.cwd(), "output/document-title-stress");
    mkdirSync(reportDirectory, { recursive: true });
    writeFileSync(join(reportDirectory, `seed-${seed}.json`), JSON.stringify(report, null, 2));
    console.info(JSON.stringify(report));
  },
  180000
);

interface ItemRow {
  id: number;
  children: string;
  parents: string;
  projects: string;
  content_id: number;
}
function auditDirectory() {
  const rows = db
    .prepare("SELECT id, children, parents, projects, content_id FROM project_item")
    .all() as ItemRow[];
  const items = new Map(rows.map(row => [row.id, row]));
  const parents = new Map(rows.map(row => [row.id, new Set<number>()]));
  const memberships = new Map(rows.map(row => [row.id, new Set<number>()]));
  const contentIds = new Set<number>();
  for (const row of rows) {
    contentIds.add(row.content_id);
    const children: number[] = JSON.parse(row.children);
    expect(new Set(children).size).toBe(children.length);
    for (const child of children) must(parents.get(child), "子目录引用的文档不存在").add(row.id);
  }
  const projects = db.prepare("SELECT id, children FROM project").all() as {
    id: number;
    children: string;
  }[];
  for (const p of projects) {
    const roots: number[] = JSON.parse(p.children);
    expect(new Set(roots).size).toBe(roots.length);
    const visiting = new Set<number>();
    const visit = (id: number) => {
      if (visiting.has(id)) throw new Error("目录成环");
      const reached = must(memberships.get(id));
      if (reached.has(p.id)) return;
      reached.add(p.id);
      visiting.add(id);
      for (const child of JSON.parse(must(items.get(id)).children)) visit(child);
      visiting.delete(id);
    };
    roots.forEach(visit);
  }
  for (const row of rows) {
    expect(JSON.parse(row.parents).sort()).toEqual([...must(parents.get(row.id))].sort());
    expect(JSON.parse(row.projects).sort()).toEqual([...must(memberships.get(row.id))].sort());
    expect(must(memberships.get(row.id)).size).toBeGreaterThan(0);
  }
  const contents = db.prepare("SELECT id,ref_count FROM content_snapshots").all() as {
    id: number;
    ref_count: number;
  }[];
  expect(new Set(contents.map(row => row.id))).toEqual(contentIds);
  expect(contents.every(row => row.ref_count === 1)).toBe(true);
}

it.runIf(process.env.TAU_DOCUMENT_TOOL_STRESS === "1").each([17, 913, 7919])(
  "共享目录在混合操作后仍与从根可达的项目一致（种子 %i）",
  async seed => {
    let state = seed;
    const random = (limit: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 2 ** 32) * limit);
    };
    const started = performance.now();
    const projects = Array.from({ length: 4 }, (_, index) => project(String(index)));
    const shared = (await create(projects[0])).documentId;
    ProjectTable.addRefRootProjectItem(db, projects[1], shared);
    const branch = (await create(projects[0], shared)).documentId;
    let tail = branch;
    for (let i = 0; i < 96; i++) tail = (await create(projects[0], tail)).documentId;
    ProjectTable.addRefRootProjectItem(db, projects[2], tail);
    await move(branch, projects[0], shared, projects[3], 0);
    auditDirectory();

    const places = [
      ...projects.map(projectId => ({ projectId, parentId: 0 })),
      { projectId: projects[0], parentId: shared },
    ];
    const children = (place: (typeof places)[number]) =>
      place.parentId
        ? must(ProjectTable.getProjectItem(db, place.parentId)).children
        : ProjectTable.getProject(db, place.projectId).children;
    const entries = [];
    for (let i = 0; i < 100; i++) {
      const item = await create(projects[0]);
      entries.push({ id: item.documentId, place: places[0] });
    }
    let contested = 0,
      rolledBack = 0;
    for (let i = 0; i < 420; i++) {
      const entry = entries[random(entries.length)];
      const source = entry.place;
      const target = places[random(places.length)];
      const original = children(source);
      const expected = children(target).filter(id => id !== entry.id);
      const index = random(expected.length + 1);
      if (i % 29 === 0 && target !== source) {
        const snapshot = storedState();
        db.exec(
          "CREATE TEMP TRIGGER fail_late BEFORE UPDATE OF parents ON project_item BEGIN SELECT RAISE(ABORT, '注入回滚'); END"
        );
        await expect(
          move(
            entry.id,
            source.projectId,
            source.parentId,
            target.projectId,
            target.parentId,
            index
          )
        ).rejects.toThrow("注入回滚");
        db.exec("DROP TRIGGER fail_late");
        expect(storedState()).toEqual(snapshot);
        rolledBack++;
      }
      const change = () =>
        move(entry.id, source.projectId, source.parentId, target.projectId, target.parentId, index);
      if (i % 17 === 0 && target !== source) {
        const results = await Promise.allSettled([change(), change()]);
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
        contested++;
      } else await change();
      expected.splice(index, 0, entry.id);
      expect(children(target)).toEqual(expected);
      if (target !== source)
        expect(children(source)).toEqual(original.filter(id => id !== entry.id));
      entry.place = target;
      if (i % 11 === 0) {
        await remove(entry.id, target.projectId, target.parentId);
        entry.id = (await create(target.projectId, target.parentId)).documentId;
      }
      if (i % 30 === 0) auditDirectory();
    }
    for (const kind of ["card", "article"])
      for (let i = 0; i < 40; i++) {
        const key = kind + "Id";
        const entity = await run("create_" + kind, { markdown: "批量正文" });
        await run("delete_" + kind, { [key]: entity[key] });
      }
    auditDirectory();
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    console.info(
      JSON.stringify({
        seed,
        calls,
        contested,
        rolledBack,
        elapsedMs: Math.round(performance.now() - started),
      })
    );
  },
  180000
);

it.runIf(process.env.TAU_DOCUMENT_TOOL_STRESS === "1")(
  "深层子树移动到最后一个后代时中断，重新开库后可再次移动并释放",
  async () => {
    const a = project("源"),
      b = project("目的");
    const root = await create(a);
    let tail = root.documentId;
    const depth = 2400;
    for (let i = 1; i < depth; i++) tail = (await create(a, tail)).documentId;
    db.exec(`CREATE TEMP TRIGGER reject_tail BEFORE UPDATE OF projects ON project_item
    WHEN NEW.id=${tail} BEGIN SELECT RAISE(ABORT,'末端归属写入中断'); END`);
    const before = storedState();
    await expect(move(root.documentId, a, 0, b, 0)).rejects.toThrow("末端归属写入中断");
    await expect(link("document", root.documentId, b)).rejects.toThrow("末端归属写入中断");
    db.close();
    db = new Database(join(directory, databaseName));
    expect(storedState()).toEqual(before);
    const mounted = await link("document", root.documentId, b);
    expect(mounted).toMatchObject({
      changed: true,
      documentId: root.documentId,
      contentId: root.contentId,
    });
    expect(
      db
        .prepare("SELECT count(*) FROM project_item WHERE projects=?")
        .pluck()
        .get(JSON.stringify([a, b]))
    ).toBe(depth);
    expect(await remove(root.documentId, b, 0)).toMatchObject({ stillMounted: true });
    expect(
      db
        .prepare("SELECT count(*) FROM project_item WHERE projects=?")
        .pluck()
        .get(JSON.stringify([a]))
    ).toBe(depth);
    await move(root.documentId, a, 0, b, 0);
    expect(ProjectTable.getProject(db, a).children).toEqual([]);
    expect(ProjectTable.getProject(db, b).children).toEqual([root.documentId]);
    expect(
      db
        .prepare("SELECT count(*) FROM project_item WHERE projects=?")
        .pluck()
        .get(JSON.stringify([b]))
    ).toBe(depth);
    expect(ProjectTable.getProjectItem(db, root.documentId)?.contentId).toBe(root.contentId);
    const moved = storedState();
    db.exec(`CREATE TEMP TRIGGER reject_unmount BEFORE DELETE ON project_item
      WHEN OLD.id=${root.documentId} BEGIN SELECT RAISE(ABORT,'子树释放中断'); END`);
    await expect(remove(root.documentId, b, 0)).rejects.toThrow("子树释放中断");
    expect(storedState()).toEqual(moved);
    db.exec("DROP TRIGGER reject_unmount");
    await remove(root.documentId, b, 0);
    expect(db.prepare("SELECT count(*) FROM content_snapshots").pluck().get()).toBe(0);
    expect(db.prepare("SELECT count(*) FROM project_item").pluck().get()).toBe(0);
    console.info(JSON.stringify({ depth, calls }));
  },
  180000
);

it.runIf(process.env.TAU_DOCUMENT_TOOL_STRESS === "1")(
  "不同来源反复关联到共享父目录与项目根，解除后原来源独立可用",
  async () => {
    const home = project("原库中的来源项目"),
      a = project("项目甲"),
      b = project("项目乙"),
      c = project("项目丙");
    const shared = (await create(a)).documentId;
    await link("document", shared, b);
    const kinds = ["card", "article", "document"] as const;
    const refs = db.prepare("SELECT ref_count FROM contents WHERE id=?").pluck();
    const rootEntries = () => ProjectTable.getProject(db, c).children;
    const childEntries = () => must(ProjectTable.getProjectItem(db, shared)).children;
    const sources = [];
    let injected = 0;
    for (let i = 0; i < 96; i++) {
      const kind = kinds[i % kinds.length];
      const source =
        kind === "document"
          ? await create(home)
          : await run("create_" + kind, { markdown: "共享原文 " + i });
      const id = Number(source[kind + "Id"]);
      const contentId = Number(source.contentId);
      if (i % 12 < 3) {
        const before = storedState();
        db.exec(`CREATE TEMP TRIGGER fail_link BEFORE UPDATE OF children ON project WHEN NEW.id=${c}
        BEGIN SELECT RAISE(ABORT, '目录写入中断'); END`);
        await expect(link(kind, id, c)).rejects.toThrow("目录写入中断");
        db.exec("DROP TRIGGER fail_link");
        expect(storedState()).toEqual(before);
        injected++;
      }
      const atRoot = await link(kind, id, c);
      expect(atRoot).toMatchObject({ changed: true, index: i, contentId });
      const batch = await Promise.all(
        Array.from({ length: 8 }, (_, j) => link(kind, id, j % 2 ? b : a, shared))
      );
      const created = batch.filter(result => result.changed);
      expect(created).toHaveLength(1);
      const atParent = created[0];
      for (const result of batch)
        expect(result).toMatchObject({ documentId: atParent.documentId, index: i, contentId });
      if (kind === "document") {
        expect(atRoot.documentId).toBe(id);
        expect(atParent.documentId).toBe(id);
      } else {
        expect(atRoot.documentId).not.toBe(atParent.documentId);
        expect(ProjectTable.getProjectItem(db, atParent.documentId)).toMatchObject({
          refType: kind,
          refId: id,
          contentId,
        });
      }
      expect(refs.get(contentId)).toBe(kind === "document" ? 1 : 3);
      sources.push({
        kind,
        id,
        contentId,
        root: Number(atRoot.documentId),
        child: Number(atParent.documentId),
      });
    }
    expect(rootEntries()).toEqual(sources.map(source => source.root));
    expect(childEntries()).toEqual(sources.map(source => source.child));
    for (const [i, source] of sources.entries()) {
      const { kind, id, contentId, root, child } = source;
      if (i % 12 < 3) {
        const before = storedState();
        const failure =
          kind === "document"
            ? `UPDATE OF projects ON project_item WHEN NEW.id=${id}`
            : `UPDATE OF ref_count ON contents WHEN NEW.id=${contentId}`;
        db.exec(
          `CREATE TEMP TRIGGER fail_unlink BEFORE ${failure} BEGIN SELECT RAISE(ABORT, '解除中断'); END`
        );
        await expect(remove(child, b, shared)).rejects.toThrow("解除中断");
        db.exec("DROP TRIGGER fail_unlink");
        expect(storedState()).toEqual(before);
        injected++;
      }
      await remove(child, b, shared);
      expect(rootEntries()).toContain(root);
      expect(childEntries()).not.toContain(child);
      expect(refs.get(contentId)).toBe(kind === "document" ? 1 : 2);
      await remove(root, c, 0);
      expect(refs.get(contentId)).toBe(1);
      if (kind === "document")
        expect(ProjectTable.getProjectItem(db, id)).toMatchObject({
          contentId,
          projects: [home],
          parents: [],
        });
      else {
        const original =
          kind === "card" ? CardTable.getCardById(db, id) : ArticleTable.getArticleById(db, id);
        expect(original).toMatchObject({ id, contentId });
      }
    }
    expect(rootEntries()).toEqual([]);
    expect(childEntries()).toEqual([]);
    expect(ProjectTable.getProject(db, home).children).toEqual(
      sources.filter(s => s.kind === "document").map(s => s.id)
    );
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    console.info(JSON.stringify({ calls, distinctSources: sources.length, injected }));
  },
  180000
);
