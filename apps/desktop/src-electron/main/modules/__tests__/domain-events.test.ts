import Database from "better-sqlite3";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  connected: [] as Array<(dbName: string, reason: string) => void>,
  db: undefined as unknown,
  send: vi.fn(),
  poll: undefined as (() => void) | undefined,
}));
vi.mock("../../services/content-execution", () => ({
  contentExecutor: {
    execute: async (
      request: import("../../../../shared/content-execution").ContentExecutionRequest
    ) => {
      await import("@/app/plugins/content-runtime");
      return (
        globalThis as unknown as { tauContentExecute(input: unknown): Promise<unknown> }
      ).tauContentExecute({ hash: "unit-fixtures", artifacts: [], request });
    },
  },
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: hoisted.send } }],
  },
  ipcMain: { handle: vi.fn() },
  app: { getPath: () => "/tmp" },
}));
vi.mock("electron-log", () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("../video-note-index-queue");
vi.mock("../database", () => ({
  default: {
    onDatabaseConnected: (callback: (dbName: string, reason: string) => void) =>
      hoisted.connected.push(callback),
    getDatabase: () => hoisted.db,
  },
}));

import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import ContentTable from "../tables/content";
import DiaryTable from "../tables/diary";
import { ContentDocumentTable } from "../tables/content-document";
import { ContentDocumentBlocks } from "../tables/content-document-blocks";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { broadcastDatabaseChange } from "../database-notifications";
import domainEvents from "../domain-events";
import { markContentOrigin, writeAsPlugin } from "../domain-event-origin";
import PluginEntityTable from "../tables/plugin-entity";
import PluginRecordTable from "../tables/plugin-records";
import { must } from "../../test-support";
import { getNextTaskEntityId } from "../tables/module-entity-id";
import useDynamicExtensionsStore from "@/stores/useDynamicExtensionsStore";

const doc = (text: string) =>
  [{ type: "paragraph", children: [{ type: "formatted", text }] }] as never;

describe("业务数据变更事件", () => {
  let db: Database.Database;
  const events = () =>
    hoisted.send.mock.calls
      .filter(([channel]) => channel === "domain-events")
      .flatMap(([, message]) =>
        message.events.map(({ type, id }: { type: string; id?: number }) => ({ type, id }))
      );
  const origins = () =>
    hoisted.send.mock.calls
      .filter(([channel]) => channel === "domain-events")
      .flatMap(([, message]) =>
        message.events.map((event: { pluginId?: string }) => event.pluginId ?? "app")
      );
  const card = (contentId: number) =>
    Number(
      db
        .prepare(
          "INSERT INTO cards (create_time, update_time, tags, content_id) VALUES (1, 1, '[]', ?)"
        )
        .run(contentId).lastInsertRowid
    );

  beforeAll(async () => {
    await useDynamicExtensionsStore.getState().initExtensions();
    await import("@/app/plugins/content-runtime");
    const { prepareContentContracts } = await import("@/services/editorKit");
    await prepareContentContracts();
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void) => {
      hoisted.poll = callback;
      return { unref: () => undefined };
    }) as unknown as typeof setInterval);
    try {
      await domainEvents.init();
    } finally {
      spy.mockRestore();
    }
  }, 60000);
  beforeEach(() => {
    vi.useFakeTimers();
    hoisted.send.mockClear();
    db = new Database(":memory:");
    db.exec(MAIN_SCHEMA_SQL);
    hoisted.db = db;
    for (const callback of hoisted.connected) callback("alpha.db", "connect");
  });
  afterEach(() => {
    vi.useRealTimers();
    db.close();
  });

  it("通知暂存不能遮蔽主库的持久编号序列", () => {
    db.exec(
      "INSERT INTO contents(id,create_time,update_time,content) VALUES(900,1,1,'[]');DELETE FROM contents WHERE id=900"
    );
    expect(getNextTaskEntityId(db, "contents")).toBe(901);
  });

  it("合并窗口内的增改为一次新建；正文修改计入所属卡片", async () => {
    const contentId = ContentTable.createContent(db, { content: doc("甲") });
    const id = card(contentId);
    db.prepare("UPDATE cards SET is_top = 1 WHERE id = ?").run(id);
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([{ type: "card.created", id }]);

    hoisted.send.mockClear();
    db.prepare("UPDATE contents SET content = '[]' WHERE id = ?").run(contentId);
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([{ type: "card.updated", id }]);
    expect(hoisted.send.mock.calls[0][1].databaseName).toBe("alpha.db");
  });

  it("关联标签提交后通知所有实体入口，回滚和已删除入口不发刷新通知", async () => {
    const contentId = ContentTable.createContent(db, { content: doc("共同正文") });
    const id = card(contentId);
    const articleId = Number(
      db
        .prepare(
          "INSERT INTO articles(title,create_time,update_time,tags,content_id) VALUES('文章',1,1,'[]',?)"
        )
        .run(contentId).lastInsertRowid
    );
    const itemId = Number(
      db
        .prepare(
          "INSERT INTO project_item(title,create_time,update_time,tags,content_id,ref_type,ref_id,project_item_type) VALUES('入口',1,1,'[]',?,'card',?,'document')"
        )
        .run(contentId, id).lastInsertRowid
    );
    await vi.advanceTimersByTimeAsync(600);
    hoisted.send.mockClear();
    expect(() =>
      db.transaction(() => {
        db.prepare("UPDATE cards SET tags='[\"回滚\"]' WHERE id=?").run(id);
        throw new Error("写入中断");
      })()
    ).toThrow("写入中断");
    await vi.advanceTimersByTimeAsync(600);
    expect(hoisted.send).not.toHaveBeenCalled();
    db.prepare("UPDATE cards SET tags='[\"同步\"]' WHERE id=?").run(id);
    expect(hoisted.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    for (const [channel, field, entityId] of [
      ["card:updated", "cardId", id],
      ["article:updated", "articleId", articleId],
      ["project-item:updated", "projectItemId", itemId],
    ] as const)
      expect(hoisted.send).toHaveBeenCalledWith(channel, {
        databaseName: "alpha.db",
        [field]: entityId,
      });
    hoisted.send.mockClear();
    db.prepare("UPDATE project_item SET tags='[]' WHERE id=?").run(itemId);
    db.prepare("DELETE FROM project_item WHERE id=?").run(itemId);
    await vi.advanceTimersByTimeAsync(600);
    expect(hoisted.send).not.toHaveBeenCalledWith("project-item:updated", {
      databaseName: "alpha.db",
      projectItemId: itemId,
    });
  });

  it("日记通用正文写入提交后通知同窗消费者，回滚不发通知", async () => {
    // 日记编辑和协作投影可绕过日记专用写命令，仍须唤醒独立查询。
    const moment = DiaryTable.createDiaryMoment(db, { date: "2026-11-25", content: doc("甲") });
    await vi.advanceTimersByTimeAsync(600);
    hoisted.send.mockClear();
    expect(() =>
      db.transaction(() => {
        db.prepare("UPDATE contents SET count=count+1 WHERE id=?").run(moment.contentId);
        throw new Error("rollback");
      })()
    ).toThrow("rollback");
    await vi.advanceTimersByTimeAsync(600);
    expect(hoisted.send).not.toHaveBeenCalled();

    ContentTable.updateContent(db, moment.contentId, { content: doc("乙") });
    await vi.advanceTimersByTimeAsync(600);
    expect(hoisted.send.mock.calls).toEqual([["diary:changed", { databaseName: "alpha.db" }]]);
    expect(events()).toEqual([]);
  });

  it("分块正文在同一毫秒保存仍通知拥有者，无变化确认不发事件", async () => {
    const definition = await prepareContentContract("tau.paragraph", {
      type: "paragraph",
      dataVersion: 1,
      kind: "block",
    });
    const contentId = ContentTable.createContent(db, {
      content: [
        {
          type: "paragraph",
          tauContract: definition.id,
          children: [{ type: "formatted", text: "甲" }],
        },
      ] as never,
      contracts: { [definition.id]: definition.contract },
    });
    const id = card(contentId);
    await vi.advanceTimersByTimeAsync(600);
    hoisted.send.mockClear();
    const saved = must(
      ContentDocumentTable.read(db, contentId),
      "ContentDocumentTable.read(db, contentId)"
    );
    const firstTime = Date.now();
    const block = { ...saved.content[0], children: [{ type: "formatted", text: "甲乙" }] };
    const first = ContentDocumentBlocks.commit(db, contentId, {
      documentId: saved.documentId,
      expectedRevision: saved.revision,
      contracts: saved.contracts,
      blocks: [block],
      count: () => 2,
      countRules: "test",
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([{ type: "card.updated", id }]);
    hoisted.send.mockClear();
    vi.setSystemTime(firstTime);
    const modified = { ...block, children: [{ type: "formatted", text: "甲丙" }] };
    const second = ContentDocumentBlocks.commit(db, contentId, {
      documentId: saved.documentId,
      expectedRevision: first.revision,
      contracts: saved.contracts,
      blocks: [modified],
      count: () => 2,
      countRules: "test",
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([{ type: "card.updated", id }]);
    hoisted.send.mockClear();
    ContentDocumentBlocks.commit(db, contentId, {
      documentId: saved.documentId,
      expectedRevision: second.revision,
      contracts: saved.contracts,
      blocks: [modified],
      count: () => 2,
      countRules: "test",
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([]);
  });

  it("先建后删不产生事件；文章软删按删除处理", async () => {
    const id = card(0);
    db.prepare("DELETE FROM cards WHERE id = ?").run(id);
    const article = Number(
      db
        .prepare(
          "INSERT INTO articles (create_time, update_time, title, author, tags, links, content_id) VALUES (1, 1, '文', '', '[]', '[]', 0)"
        )
        .run().lastInsertRowid
    );
    await vi.advanceTimersByTimeAsync(600);
    hoisted.send.mockClear();
    db.prepare("UPDATE articles SET is_delete = 1 WHERE id = ?").run(article);
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([{ type: "article.deleted", id: article }]);
  });

  it("引用型项目条目不作为项目文档，纯唤醒不制造无身份的集合通知", async () => {
    db.prepare(
      `INSERT INTO project_item (create_time, update_time, title, children, parents, projects, ref_type, ref_id)
       VALUES (1, 1, '引用', '[]', '[]', '[]', 'card', 1)`
    ).run();
    broadcastDatabaseChange("schedule:changed", "alpha.db");
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([]);
  });

  it("回滚和未结束事务均不产生对象通知，提交后才给出实际身份", async () => {
    db.exec("BEGIN");
    card(ContentTable.createContent(db, { content: doc("待提交") }));
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([]);
    db.exec("ROLLBACK");
    await vi.advanceTimersByTimeAsync(100);
    expect(events()).toEqual([]);
    const committed = card(ContentTable.createContent(db, { content: doc("已提交") }));
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([{ type: "card.created", id: committed }]);
  });

  it("目录创建、改名和颜色更新通知保留公开身份，回滚不通知", async () => {
    db.exec(
      "INSERT INTO todo_group(id,title,create_time,update_time) VALUES(10,'工作',1,1);INSERT INTO calendar(id,title,color,create_time,update_time) VALUES(10,'家人','blue',1,1)"
    );
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([
      { type: "todo-list.created", id: "10" },
      { type: "calendar.created", id: "10" },
    ]);
    hoisted.send.mockClear();
    db.exec(
      "UPDATE todo_group SET title='新名',color='red' WHERE id=10;UPDATE calendar SET color='green' WHERE id=10"
    );
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([
      { type: "todo-list.updated", id: "10" },
      { type: "calendar.updated", id: "10" },
    ]);
    hoisted.send.mockClear();
    db.exec("BEGIN;UPDATE calendar SET title='回滚' WHERE id=10;ROLLBACK");
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([]);
    db.exec("DELETE FROM todo_group WHERE id=10;DELETE FROM calendar WHERE id=10");
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([
      { type: "todo-list.deleted", id: "10" },
      { type: "calendar.deleted", id: "10" },
    ]);
  });

  it("绕过本连接唤醒的提交仍通过日志水位轮询发现", async () => {
    db.exec("DROP TRIGGER temp.tau_de_data_changes");
    db.exec(
      "INSERT INTO calendar(id,title,color,create_time,update_time) VALUES(20,'后台','blue',1,1)"
    );
    if (!hoisted.poll) throw new Error("缺少事件轮询时钟");
    hoisted.poll();
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([{ type: "calendar.created", id: "20" }]);
  });

  it("新建后立即删除仍保留对象身份", async () => {
    const id = card(ContentTable.createContent(db, { content: doc("短暂对象") }));
    db.prepare("DELETE FROM cards WHERE id=?").run(id);
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([{ type: "card.deleted", id }]);
  });

  it("批量分页不丢不同对象 ID，裁剪后明确通知重置", async () => {
    db.transaction(() => {
      for (let id = 1; id <= 501; id++)
        db.prepare(
          "INSERT INTO todo_group(id,title,create_time,update_time) VALUES(?,'目录',1,1)"
        ).run(id);
    })();
    await vi.advanceTimersByTimeAsync(650);
    expect(
      new Set(
        events()
          .filter(e => e.type === "todo-list.created")
          .map(e => e.id)
      )
    ).toEqual(new Set(Array.from({ length: 501 }, (_, n) => String(n + 1))));
    hoisted.send.mockClear();
    db.exec("UPDATE data_change_state SET retention=2;UPDATE todo_group SET title=title||'新'");
    await vi.advanceTimersByTimeAsync(650);
    expect(events()).toContainEqual({ type: "workspace.reset", id: undefined });
  });

  it("白板、项目、Notebook、材料、对话逐条给出变化；资料增删计入 Notebook", async () => {
    const run = (sql: string, ...params: unknown[]) =>
      Number(db.prepare(sql).run(...params).lastInsertRowid);
    const board = run(
      "INSERT INTO white_boards (create_time, update_time, tags, title, description, snapshot) VALUES (1, 1, '[]', '板', '', '')"
    );
    const project = run(
      "INSERT INTO project (create_time, update_time, title, desc, children) VALUES (1, 1, '项', '', '[]')"
    );
    const notebook = run(
      "INSERT INTO vibe_learning_project (create_time, update_time, title) VALUES (1, 1, '本')"
    );
    const excerpt = run(
      "INSERT INTO excerpt (source_type, source_key, external_id, quote, create_time, update_time) VALUES ('web', 'k', 'e', '原文', 1, 1)"
    );
    run(
      "INSERT INTO chat_session (id, scope, session_file, create_time, update_time) VALUES ('c1', 'main-chat', 'f', 1, 1), ('c2', 'internal', 'f', 1, 1)"
    );
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([
      { type: "whiteboard.created", id: board },
      { type: "project.created", id: project },
      { type: "notebook.created", id: notebook },
      { type: "material.created", id: `excerpt:${excerpt}` },
      { type: "chat.created", id: "c1" },
    ]);

    hoisted.send.mockClear();
    run(
      "INSERT INTO vibe_learning_resources (project_id, create_time, update_time, name, original_path, resource_type) VALUES (?, 1, 1, '资料', '/a', 'pdf')",
      notebook
    );
    db.prepare("UPDATE excerpt SET is_deleted = 1 WHERE id = ?").run(excerpt);
    db.prepare("UPDATE chat_session SET message_count = 2 WHERE id = 'c1'").run();
    // 打开项目、切换白板当前页只是查看状态
    db.prepare("UPDATE project SET last_open_time = 9 WHERE id = ?").run(project);
    db.prepare("UPDATE white_boards SET active_white_board_content_id = 3 WHERE id = ?").run(board);
    db.prepare("DELETE FROM white_boards WHERE id = ?").run(board);
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([
      { type: "notebook.updated", id: notebook },
      { type: "material.deleted", id: `excerpt:${excerpt}` },
      { type: "chat.updated", id: "c1" },
      { type: "whiteboard.deleted", id: board },
    ]);
  });

  it("插件实体的事件带所属插件与类型；正文修改计入实体，孤儿按删除处理", async () => {
    const contentId = ContentTable.createContent(db, { content: doc("甲") });
    const id = Number(
      db
        .prepare(
          "INSERT INTO plugin_entities (plugin_id, kind, key, content_id, create_time, update_time) VALUES ('weekly', 'week', 'w1', ?, 1, 1)"
        )
        .run(contentId).lastInsertRowid
    );
    const entityEvents = () =>
      hoisted.send.mock.calls.flatMap(([, message]) =>
        message.events.map(({ type, id, owner, kind }: Record<string, unknown>) => ({
          type,
          id,
          owner,
          kind,
        }))
      );
    await vi.advanceTimersByTimeAsync(600);
    expect(entityEvents()).toEqual([{ type: "entity.created", id, owner: "weekly", kind: "week" }]);

    hoisted.send.mockClear();
    db.prepare("UPDATE contents SET content = '[]' WHERE id = ?").run(contentId);
    await vi.advanceTimersByTimeAsync(600);
    expect(entityEvents()).toEqual([{ type: "entity.updated", id, owner: "weekly", kind: "week" }]);

    hoisted.send.mockClear();
    db.prepare("UPDATE plugin_entities SET orphaned_time = 5 WHERE id = ?").run(id);
    await vi.advanceTimersByTimeAsync(600);
    db.prepare("UPDATE contents SET content = '[]' WHERE id = ?").run(contentId);
    await vi.advanceTimersByTimeAsync(600);
    expect(entityEvents()).toEqual([{ type: "entity.deleted", id, owner: "weekly", kind: "week" }]);
  });

  it("插件记录的事件带所属插件与集合，孤儿按删除处理", async () => {
    db.prepare(
      "INSERT INTO plugin_records (id, plugin_id, collection, data, create_time, update_time) VALUES ('r1', 'weekly', 'groups', '{}', 1, 1)"
    ).run();
    const recordEvents = () =>
      hoisted.send.mock.calls.flatMap(([, message]) =>
        message.events.map(({ type, id, owner, collection }: Record<string, unknown>) => ({
          type,
          id,
          owner,
          collection,
        }))
      );
    await vi.advanceTimersByTimeAsync(600);
    expect(recordEvents()).toEqual([
      { type: "record.created", id: "r1", owner: "weekly", collection: "groups" },
    ]);
    hoisted.send.mockClear();
    db.prepare("UPDATE plugin_records SET orphaned_time = 5 WHERE id = 'r1'").run();
    await vi.advanceTimersByTimeAsync(600);
    expect(recordEvents()).toEqual([
      { type: "record.deleted", id: "r1", owner: "weekly", collection: "groups" },
    ]);
  });

  it("同一记录 ID 在不同拥有者间不能被合并丢失或串送", async () => {
    db.exec(
      "INSERT INTO plugin_records(id,plugin_id,collection,data,create_time,update_time) VALUES('same','a','items','{}',1,1);DELETE FROM plugin_records WHERE id='same';INSERT INTO plugin_records(id,plugin_id,collection,data,create_time,update_time) VALUES('same','b','items','{}',1,1)"
    );
    await vi.advanceTimersByTimeAsync(600);
    const payload = hoisted.send.mock.calls
      .flatMap(([, message]) => message.events)
      .filter(event => event.type.startsWith("record."))
      .map(({ type, id, owner }: { type: string; id: string; owner: string }) => ({
        type,
        id,
        owner,
      }));
    expect(payload).toEqual([
      { type: "record.deleted", id: "same", owner: "a" },
      { type: "record.created", id: "same", owner: "b" },
    ]);
  });

  it("插件经 entities / records 写入的事件带插件来源", async () => {
    const scope = { databaseName: ":memory:", pluginId: "weekly" };
    await PluginEntityTable.create(db, {
      ...scope,
      input: { kind: "note", key: "w1", title: "", meta: {} },
    });
    PluginRecordTable.insert(db, { ...scope, collection: "groups", id: "r9", data: {} });
    await vi.advanceTimersByTimeAsync(600);
    expect(origins()).toEqual(["weekly", "weekly"]);
  });

  it("关联的增删计入来源实体；删除带关联的实体仍带类型", async () => {
    const id = Number(
      db
        .prepare(
          "INSERT INTO plugin_entities (plugin_id, kind, key, content_id, create_time, update_time) VALUES ('weekly', 'question', 'q', 0, 1, 1)"
        )
        .run().lastInsertRowid
    );
    await vi.advanceTimersByTimeAsync(600);
    hoisted.send.mockClear();
    const kinds = () =>
      hoisted.send.mock.calls.flatMap(([, message]) =>
        message.events.map(({ type, kind }: Record<string, unknown>) => ({ type, kind }))
      );
    db.prepare(
      `INSERT INTO plugin_links (id, plugin_id, from_id, to_kind, to_id, to_created_at, sort_index, create_time)
       VALUES ('l1', 'weekly', ?, 'card', '1', 1, 0, 1)`
    ).run(id);
    await vi.advanceTimersByTimeAsync(600);
    expect(kinds()).toEqual([{ type: "entity.updated", kind: "question" }]);
    hoisted.send.mockClear();
    db.prepare("DELETE FROM plugin_links WHERE from_id = ?").run(id);
    db.prepare("DELETE FROM plugin_entities WHERE id = ?").run(id);
    await vi.advanceTimersByTimeAsync(600);
    expect(kinds()).toEqual([{ type: "entity.deleted", kind: "question" }]);
  });

  it("同步下载重连后只发一次全量刷新", async () => {
    card(0);
    for (const callback of hoisted.connected) callback("alpha.db", "sync_download_reconnect");
    await vi.advanceTimersByTimeAsync(600);
    expect(events()).toEqual([{ type: "workspace.reset" }]);
  });

  it("插件写入的事件带插件来源；协作投影的正文按登记的来源标注", async () => {
    const contentId = ContentTable.createContent(db, { content: doc("甲") });
    writeAsPlugin("weekly", () => card(contentId));
    await vi.advanceTimersByTimeAsync(600);
    expect(origins()).toEqual(["weekly"]);

    hoisted.send.mockClear();
    markContentOrigin("alpha.db", contentId, "weekly");
    db.prepare("UPDATE contents SET content = '[]' WHERE id = ?").run(contentId);
    await vi.advanceTimersByTimeAsync(600);
    expect(origins()).toEqual(["weekly"]);

    hoisted.send.mockClear();
    card(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(origins()).toEqual(["app"]);
  });
});
