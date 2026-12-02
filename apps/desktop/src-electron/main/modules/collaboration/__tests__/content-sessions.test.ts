import { createTestDocument } from "@tau/collaboration/src/testing/node-document";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../video-note-index-queue");
import Database from "better-sqlite3";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import { createEditor, Transforms } from "slate";
import {
  readNodeDocument,
  createNodeDocument,
  NodeTree,
  type ContentNode,
} from "@tau/collaboration";
import {
  prepareContentContract,
  canonicalContractJson,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import { ContentDocumentTable } from "../../tables/content-document";
import { withNodeTree } from "@tau/editor-collab";
import {
  contentSession,
  patchSessionNodes,
  projectContentTitle,
  readSessionContent,
  registerContentSession,
  unregisterContentSession,
} from "../content-sessions";
import type { RuntimeSession } from "../types";
import { SqliteContentProjection } from "../../content-runtime/sqlite-content-projection";
import { setDocTaskReminders } from "../../doc-tasks/query";
import { remindersDigest } from "@tau/shared/reminders";
import ContentTable from "../../tables/content";
import VideoNoteItemTable from "../../tables/video-note-item";
import { createTaskIdPatcher } from "@tau/editor/extensions/list/task-ids";
import MAIN_SCHEMA_SQL from "../../../../../../../packages/db-schema/schema/main.sql?raw";
import { must } from "../../../test-support";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});
async function runtime(
  content?: ContentNode[],
  contracts?: ContentContractDictionary
): Promise<RuntimeSession> {
  const identity = { documentId: "local-test", baselineId: "baseline", epoch: 0 };
  const value = {
    title: "标题",
    content: content ?? [{ type: "paragraph", children: [{ text: "你好" }] }],
    bannerBg: "",
    bannerPosition: "center",
  };
  const doc = contracts
    ? await createNodeDocument(identity, value, contracts)
    : await createTestDocument(
        value,
        identity,
        ["paragraph", "check-list", "check-list-item", "link"].map(type => ({
          type,
          dataVersion: 1,
          kind: type === "link" ? "inline" : "block",
        }))
      );
  const awareness = new Awareness(doc);
  awareness.setLocalState(null);
  const session: RuntimeSession = {
    doc,
    awareness,
    dirty: false,
    persistNodeUpdate: vi.fn(),
    info: {
      id: "local-test",
      mode: "local",
      title: "标题",
      ownerId: "device",
      role: "owner",
      status: "active",
      members: [],
      updatedAt: 1,
      serverUrl: "",
      connection: "connected",
      pending: false,
      leaving: false,
      source: { databaseName: "test", contentId: 7, contentCreatedAt: 100 },
    },
  };
  cleanup.push(() => {
    unregisterContentSession(session);
    awareness.destroy();
    doc.destroy();
  });
  return session;
}
function database() {
  const db = new Database(":memory:");
  db.exec(MAIN_SCHEMA_SQL);
  db.prepare(
    "INSERT INTO contents(id,create_time,update_time,content) VALUES (7,100,100,'[]')"
  ).run();
  cleanup.push(() => db.close());
  return db;
}

async function nodeRuntime() {
  const contracts: Record<string, ContentContractDictionary[string]> = {};
  const ids = new Map<string, string>();
  for (const type of ["check-list", "check-list-item", "paragraph", "link", "source"]) {
    const prepared = await prepareContentContract(`host.${type}`, {
      type,
      dataVersion: 1,
      kind: type === "link" ? "inline" : "block",
      collaboration: type === "source" ? { textFields: ["code"] } : undefined,
    });
    contracts[prepared.id] = prepared.contract;
    ids.set(type, prepared.id);
  }
  const node = (
    type: string,
    collabId: string,
    children: ContentNode[],
    extra = {}
  ): ContentNode => ({
    type,
    collabId,
    tauContract: must(ids.get(type), "ids.get(type)"),
    children,
    ...extra,
  });
  const content = [
    node("check-list", "list", [
      node("check-list-item", "item", [
        node("paragraph", "p", [
          { text: "前 #发布 ", bold: true },
          node("link", "link", [{ text: "中间" }], { url: "https://example.com" }),
          { text: " 后 #发布", italic: true },
        ]),
      ]),
    ]),
    node("source", "source", [{ text: "" }], { code: "源码" }),
  ];
  const session = await runtime(content, contracts);
  return { session, contracts };
}

describe("本机内容会话", () => {
  it("清空视频笔记标题同步会话与其他正文入口，后续投影不会恢复旧标题", async () => {
    const db = database();
    const session = await runtime();
    registerContentSession(db, 7, session);
    db.exec(
      "INSERT INTO video_notes(id,create_time,update_time,meta_info) VALUES(1,1,1,'{}'); INSERT INTO video_note_item(id,create_time,update_time,video_note_id,content_id,title) VALUES(1,1,1,1,7,'标题'); INSERT INTO articles(id,create_time,update_time,content_id,title) VALUES(1,1,1,7,'标题')"
    );
    const events: string[] = [];
    VideoNoteItemTable.update(
      db,
      { id: 1, title: "" },
      {
        broadcastAll: channel => {
          events.push(channel);
        },
        broadcastOthers: () => undefined,
      }
    );
    expect(session.doc.getText("title").toString()).toBe("");
    projectContentTitle(db, 7, session.doc.getText("title").toString());
    expect(VideoNoteItemTable.getById(db, 1)?.title).toBe("");
    expect(db.prepare("SELECT title FROM articles WHERE id=1").get()).toEqual({ title: "" });
    expect(events).toContain("video-note-item:updated");
    expect(events).toContain("article:updated");
  });

  it("标题投影失败时回滚视频笔记与文章，不向会话发布或广播未提交标题", async () => {
    const db = database();
    const session = await runtime();
    registerContentSession(db, 7, session);
    db.exec(
      "INSERT INTO video_notes(id,create_time,update_time,meta_info) VALUES(1,1,1,'{}'); INSERT INTO video_note_item(id,create_time,update_time,video_note_id,content_id,title) VALUES(1,1,1,1,7,'标题'); INSERT INTO articles(id,create_time,update_time,content_id,title) VALUES(1,1,1,7,'标题'); CREATE TRIGGER reject_article_title BEFORE UPDATE OF title ON articles BEGIN SELECT RAISE(ABORT, 'title rejected'); END"
    );
    const broadcast = vi.fn();
    expect(() =>
      VideoNoteItemTable.update(
        db,
        { id: 1, title: "新标题" },
        { broadcastAll: broadcast, broadcastOthers: broadcast }
      )
    ).toThrow("title rejected");
    expect(VideoNoteItemTable.getById(db, 1)?.title).toBe("标题");
    expect(session.doc.getText("title").toString()).toBe("标题");
    expect(broadcast).not.toHaveBeenCalled();
  });
  it("新格式经实际读取、宿主补丁和主库投影保存，重复投影不产生写入", async () => {
    const db = database();
    const { session, contracts } = await nodeRuntime();
    registerContentSession(db, 7, session);
    const initial = ContentDocumentTable.commit(
      db,
      7,
      {
        documentId: "stable-body",
        contracts,
        content: readSessionContent(session).content,
      },
      { count: 0, installDocument: true }
    );
    expect(ContentTable.ensureTaskIds(db, 7)).toBe(1);
    const first = must(ContentTable.getContentById(db, 7), "ContentTable.getContentById(db, 7)");
    expect(first.content[0]).toMatchObject({ children: [{ taskId: expect.any(String) }] });
    expect(
      patchSessionNodes(
        session,
        () => null,
        undefined,
        text =>
          [...text.matchAll(/#发布/g)].map(match => ({
            index: must(match.index, "match.index") + 1,
            remove: 2,
            insert: "上线",
          }))
      )
    ).toBe(2);
    const projected = { ...initial, content: readSessionContent(session).content };
    const projection = new SqliteContentProjection(
      db,
      must(session.info.source, "session.info.source"),
      session.info
    );
    const snapshot = {
      kind: "snapshot",
      count: 12,
      title: session.doc.getText("title").toString(),
    } as const;
    expect(
      projection.commit({ ...snapshot, ...projected, expectedRevision: initial.revision }).changed
    ).toBe(true);
    const stored = must(ContentDocumentTable.read(db, 7), "ContentDocumentTable.read(db, 7)");
    expect(stored.content).toEqual(
      must(ContentTable.getContentById(db, 7), "ContentTable.getContentById(db, 7)").content
    );
    expect(JSON.stringify(stored.content)).toContain("#上线");
    expect(
      projection.commit({ ...snapshot, ...stored, expectedRevision: stored.revision }).changed
    ).toBe(false);
    const reordered = JSON.parse(canonicalContractJson(stored));
    expect(JSON.stringify(reordered.content)).not.toBe(JSON.stringify(stored.content));
    const updateTime = must(
      ContentTable.getContentById(db, 7),
      "ContentTable.getContentById(db, 7)"
    ).updateTime;
    expect(
      projection.commit({ ...snapshot, ...reordered, expectedRevision: stored.revision }).changed
    ).toBe(false);
    expect(
      must(ContentTable.getContentById(db, 7), "ContentTable.getContentById(db, 7)").updateTime
    ).toBe(updateTime);
    expect(ContentDocumentTable.read(db, 7)).toEqual(stored);
    expect(
      db.prepare("SELECT * FROM operation WHERE operation_content_type='content'").all()
    ).toHaveLength(1);
    expect(() =>
      projection.commit({
        ...snapshot,
        ...initial,
        expectedRevision: initial.revision,
        count: 0,
      })
    ).toThrow("修订冲突");
  });

  it("宿主补丁与远端拆段输入合并，坏补丁和磁盘失败不留下半次修改", async () => {
    const { session } = await nodeRuntime();
    const peer = new NodeTree(new Y.Doc());
    Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(session.doc));
    cleanup.push(() => {
      peer.dispose();
      peer.doc.destroy();
    });
    peer.insertText("p", 1, "远端", null);
    patchSessionNodes(session, attrs =>
      attrs.type === "check-list-item" ? { checked: true } : null
    );
    Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(peer.doc));
    const before = Y.encodeStateAsUpdate(session.doc);
    expect(JSON.stringify(readSessionContent(session))).toContain("远端");
    expect(() =>
      patchSessionNodes(session, attrs =>
        attrs.type === "source" ? { code: "覆盖源码" } : { custom: "未完成" }
      )
    ).toThrow("文本字段");
    expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
    session.persistNodeUpdate = () => {
      throw new Error("磁盘满");
    };
    expect(() => patchSessionNodes(session, () => ({ custom: "丢失" }))).toThrow("磁盘满");
    expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
    const projection = new SqliteContentProjection(
      database(),
      must(session.info.source, "session.info.source"),
      session.info
    );
    expect(() =>
      projection.commit({
        kind: "snapshot",
        documentId: "body",
        title: "",
        contracts: {},
        content: [],
        expectedRevision: "missing",
        count: 0,
      })
    ).toThrow("CONTENT_FORMAT_UNSUPPORTED");
  });
  it("缺失身份的离线分叉得到相同 taskId，合并后身份不会换成另一随机值", async () => {
    const main = await runtime([
      {
        type: "check-list",
        children: [
          {
            type: "check-list-item",
            checked: false,
            children: [{ type: "paragraph", children: [{ text: "任务" }] }],
          },
        ],
      },
    ]);
    const view = new Y.Doc();
    Y.applyUpdate(view, Y.encodeStateAsUpdate(main.doc));
    const other = { ...main, doc: view } as RuntimeSession;
    patchSessionNodes(main, createTaskIdPatcher());
    patchSessionNodes(other, createTaskIdPatcher());
    const taskId = (
      must(
        readNodeDocument(main.doc).content[0].children,
        "readNodeDocument(main.doc).content[0].children"
      )[0] as { taskId: string }
    ).taskId;
    expect(
      (
        must(
          readNodeDocument(view).content[0].children,
          "readNodeDocument(view).content[0].children"
        )[0] as { taskId: string }
      ).taskId
    ).toBe(taskId);
    Y.applyUpdate(main.doc, Y.encodeStateAsUpdate(view));
    Y.applyUpdate(view, Y.encodeStateAsUpdate(main.doc));
    expect(
      (
        must(
          readNodeDocument(main.doc).content[0].children,
          "readNodeDocument(main.doc).content[0].children"
        )[0] as { taskId: string }
      ).taskId
    ).toBe(taskId);
    view.destroy();
  });

  it("格式和行内元素混排的全段补丁按正确偏移修改", async () => {
    const main = await runtime([
      {
        type: "paragraph",
        children: [
          { text: "前 #发布 ", bold: true },
          { type: "link", url: "https://example.com", children: [{ text: "中间" }] },
          { text: " 后 #发布", italic: true },
        ],
      },
    ]);
    patchSessionNodes(
      main,
      () => null,
      undefined,
      text =>
        [...text.matchAll(/#发布/g)].map(match => ({
          index: must(match.index, "match.index") + 1,
          remove: 2,
          insert: "上线",
        }))
    );
    expect(readNodeDocument(main.doc).content[0]).toMatchObject({
      children: [
        { text: "前 #上线 ", bold: true },
        { type: "link", children: [{ text: "中间" }] },
        { text: " 后 #上线", italic: true },
      ],
    });
  });

  it("抽屉写入时重新检查活跃共享会话的正文权限", async () => {
    const db = database();
    db.prepare("INSERT INTO cards(create_time,update_time,content_id) VALUES(1,1,7)").run();
    const session = await runtime([
      {
        type: "check-list-item",
        taskId: "a",
        children: [{ type: "paragraph", children: [{ text: "原文" }] }],
      },
    ]);
    registerContentSession(db, 7, session);
    const digest = remindersDigest([], false);
    session.info.mode = "shared";
    session.info.serverUrl = "https://example.test";
    db.prepare(
      "INSERT INTO collaboration_bindings(content_id,content_created_at,server_url,document_id) VALUES(7,100,?,?)"
    ).run(session.info.serverUrl, session.info.id);
    const index = new Database(":memory:");
    try {
      expect(setDocTaskReminders(db, index, 7, "a", [{ at: "2026-11-28T08:00:00Z" }], digest)).toBe(
        "readonly"
      );
      expect(readSessionContent(session).content[0]).not.toHaveProperty("taskReminder");
    } finally {
      index.close();
    }
  });

  it("冻结会话补身份会暂缓，不影响已有输入更新", async () => {
    const db = database();
    const { session } = await nodeRuntime();
    registerContentSession(db, 7, session);
    session.info.frozen = true;
    expect(ContentTable.ensureTaskIds(db, 7)).toBe(0);
    session.info.frozen = false;
    expect(ContentTable.ensureTaskIds(db, 7)).toBe(1);
  });
  it("编辑期间不自动改日期文字，退出编辑后再就地写回", async () => {
    const db = database();
    const session = await runtime([{ type: "paragraph", children: [{ text: "明天" }] }]);
    registerContentSession(db, 7, session);
    session.awareness.setLocalState({ activity: "editing" });
    const options = {
      canonical: true,
      paragraph: () => [{ index: 0, remove: 2, insert: "2026年10月9日" }],
    };
    expect(ContentTable.patchNodes(db, 7, () => null, options)).toBe(0);
    expect(readNodeDocument(session.doc).content[0]).toMatchObject({
      children: [{ text: "明天" }],
    });
    session.awareness.setLocalState({ activity: "viewing" });
    expect(ContentTable.patchNodes(db, 7, () => null, options)).toBe(1);
    expect(readNodeDocument(session.doc).content[0]).toMatchObject({
      children: [{ text: "2026年10月9日" }],
    });
  });
  it("旧协议会话拒绝读取和补丁，原数据不被改写", async () => {
    const session = await runtime();
    session.doc.getMap("meta").set("version", 1);
    const before = Y.encodeStateAsUpdate(session.doc);
    expect(() => readSessionContent(session)).toThrow("协议");
    expect(() => patchSessionNodes(session, () => ({ checked: true }))).toThrow("UNSUPPORTED");
    expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
  });

  it("多视图并发输入和撤销保持收敛，关闭一个视图只移除自己的光标", async () => {
    const { session: main } = await nodeRuntime();
    const views = [1, 2].map(() => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(main.doc));
      const awareness = new Awareness(doc);
      const tree = new NodeTree(doc);
      const base = createEditor();
      base.isInline = element => element.type === "link";
      base.isVoid = element => String(element.type) === "source";
      const editor = withNodeTree(base, tree, {});
      editor.connectNodeTree();
      cleanup.push(() => {
        editor.disposeNodeTree();
        tree.dispose();
        awareness.destroy();
        doc.destroy();
      });
      return { doc, awareness, editor };
    });
    for (const [index, view] of views.entries()) {
      Transforms.insertText(view.editor, index ? "乙" : "甲", {
        at: { path: [0, 0, 0, 0], offset: 1 },
      });
      view.awareness.setLocalStateField("user", { id: "same-device", viewId: String(index) });
      applyAwarenessUpdate(
        main.awareness,
        encodeAwarenessUpdate(view.awareness, [view.doc.clientID]),
        "ipc"
      );
      Y.applyUpdate(main.doc, Y.encodeStateAsUpdate(view.doc), "ipc");
    }
    for (const view of views) Y.applyUpdate(view.doc, Y.encodeStateAsUpdate(main.doc), "ipc");
    expect(new NodeTree(views[0].doc).read()).toEqual(new NodeTree(views[1].doc).read());
    views[0].editor.undo();
    Y.applyUpdate(main.doc, Y.encodeStateAsUpdate(views[0].doc));
    expect(JSON.stringify(readSessionContent(main))).toContain("乙");
    expect(JSON.stringify(readSessionContent(main))).not.toContain("甲");
    removeAwarenessStates(main.awareness, [views[0].doc.clientID], "window-closed");
    expect(main.awareness.getStates().has(views[1].doc.clientID)).toBe(true);
  });

  it("标题回写所有文档类型，保留标签封面和卡片", async () => {
    const db = database();
    db.exec(
      "INSERT INTO articles(id,title,create_time,update_time,content_id,tags,banner_bg) VALUES (1,'文章',1,1,7,'[\"标签\"]','cover'); INSERT INTO project_item(id,title,create_time,update_time,content_id) VALUES (2,'项目',1,1,7); INSERT INTO project_item(id,title,create_time,update_time,content_id,tags) VALUES (3,'知识库',1,1,7,'[\"知识库标签\"]'); INSERT INTO cards(id,create_time,update_time,content_id,tags) VALUES (4,1,1,7,'[\"卡片标签\"]');"
    );
    const metadata = ["articles", "project_item", "cards"].map(table =>
      db.prepare(`SELECT tags FROM ${table} ORDER BY id`).all()
    );
    expect(projectContentTitle(db, 7, "统一标题")).toHaveLength(3);
    for (const table of ["articles", "project_item"])
      expect(db.prepare(`SELECT title FROM ${table}`).get()).toEqual({ title: "统一标题" });
    expect(db.prepare("SELECT banner_bg FROM articles").get()).toEqual({ banner_bg: "cover" });
    expect(
      ["articles", "project_item", "cards"].map(table =>
        db.prepare(`SELECT tags FROM ${table} ORDER BY id`).all()
      )
    ).toEqual(metadata);
    expect(projectContentTitle(db, 7, "统一标题")).toHaveLength(0);
  });

  it("按创建标识校验，删除后同号重建不能继承旧会话", async () => {
    const db = database();
    const session = await runtime();
    registerContentSession(db, 7, session);
    expect(contentSession(db, 7)).toBe(session);
    db.exec("UPDATE contents SET create_time=200 WHERE id=7");
    expect(contentSession(db, 7)).toBeUndefined();
  });

  it("按属性就地修改嵌套元素，与视图里并发的输入合并、不整篇替换", async () => {
    const item = (taskId: string, text: string) => ({
      type: "check-list-item",
      checked: false,
      taskId,
      children: [{ type: "paragraph", children: [{ text }] }],
    });
    const main = await runtime([
      { type: "check-list", children: [item("a", "甲"), item("b", "乙")] },
    ]);

    // 视图端在补丁之前分叉，随后在第一项的文字里输入
    const view = new Y.Doc();
    Y.applyUpdate(view, Y.encodeStateAsUpdate(main.doc));
    const viewTree = new NodeTree(view);
    const mainTree = new NodeTree(main.doc);
    const firstBlock = must(
      must(mainTree.read()[0].children, "children")[0].children,
      "children"
    )[0];
    const firstParagraphId = String(firstBlock.collabId);
    viewTree.insertText(firstParagraphId, 1, "改", "view");
    const listId = String(mainTree.read()[0].collabId);
    const listBefore = mainTree.nodes.get(listId);
    expect(
      patchSessionNodes(main, attrs =>
        attrs.type === "check-list-item" && attrs.taskId === "b" ? { checked: true } : null
      )
    ).toBe(1);
    // 原元素仍在原位（就地改属性，不是删了重插）
    expect(mainTree.nodes.get(listId)).toBe(listBefore);

    Y.applyUpdate(main.doc, Y.encodeStateAsUpdate(view));
    Y.applyUpdate(view, Y.encodeStateAsUpdate(main.doc));
    for (const doc of [main.doc, view]) {
      const [list] = readNodeDocument(doc).content as Array<{ children: any[] }>;
      expect(list.children.map(child => [child.taskId, child.checked])).toEqual([
        ["a", false],
        ["b", true],
      ]);
      expect(list.children[0].children[0].children[0].text).toBe("甲改");
    }
    viewTree.dispose();
    mainTree.dispose();
    view.destroy();
  });

  it("会话冻结时拒绝属性修改", async () => {
    const session = await runtime();
    session.info.frozen = true;
    expect(() => patchSessionNodes(session, () => ({ checked: true }))).toThrow("LOCKED");
  });
});
