// @vitest-environment node
import { cleanup, host, resetAfterEach } from "./manager-node-document.mocks";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  applyContentTitleIntents,
  NodeTree,
  readDocumentIdentity,
  readNodeDocument,
  createInitialNodeDocument,
  createNodeDocument,
} from "@tau/collaboration";
import { ContentDocumentStateTable } from "../../tables/content-document-state";
import { ContentDocumentIntents } from "../../tables/content-document-intents";
import { LocalContentSource } from "../../content-runtime/local-content-source";
import { reconcileContentState } from "../../content-runtime/reconcile-content-state";
import { ContentDocumentTable } from "../../tables/content-document";
import ContentTable from "../../tables/content";
import ArticleTable from "../../tables/article";
import PluginDataTable from "../../tables/plugin-data";
import { ensureMainSchema } from "../../main-schema";
import { unregisterContentSession } from "../content-sessions";
import { setup } from "./manager-node-document.helpers";
import { localSessionId } from "../session-identity";
import { must } from "../../../test-support";

afterEach(resetAfterEach);

type Fixture = Awaited<ReturnType<typeof setup>>;
function checkpoint(fixture: Fixture) {
  return must(ContentDocumentStateTable.read(fixture.db, 7), "正文检查点");
}
function restored(fixture: Fixture) {
  const doc = ContentDocumentStateTable.restore(checkpoint(fixture));
  cleanup.push(() => doc.destroy());
  return doc;
}
function evict(fixture: Fixture, discard = true) {
  const session = must(fixture.localSessions.get(fixture.localId), "本机会话");
  unregisterContentSession(session);
  session.awareness.destroy();
  session.doc.destroy();
  fixture.localSessions.delete(fixture.localId);
  if (discard) fixture.localStore.discard(fixture.localId, "模拟本机日志丢失");
}
function visible(doc: Y.Doc) {
  return readNodeDocument(doc)
    .content[0].children?.map(node => node.text)
    .join("");
}

describe("主库协同检查点", () => {
  it.each([true, false])("初始化锚核对既有缓存后保留未保存输入，同源：%s", async compatible => {
    const f = await setup(),
      before = must(ContentDocumentTable.read(f.db, 7), "原正文");
    f.db.exec(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(8,1,1,'[]',0,1)"
    );
    const snapshot = ContentDocumentTable.commit(
      f.db,
      8,
      { ...before, documentId: "initial-cache-document" },
      { installDocument: true, count: 2 }
    );
    f.db.exec(
      "INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(8,'原有标题',1,1,8)"
    );
    const repository = new LocalContentSource(f.db, "library", 8),
      head = must(repository.head(), "正文头");
    if (!head.librarySourceId || !head.documentId) throw new Error("初始化来源缺失");
    const value = {
      title: "原有标题",
      bannerBg: "",
      bannerPosition: "center",
      content: snapshot.content,
    };
    const doc = compatible
      ? await createInitialNodeDocument(
          {
            sourceId: head.librarySourceId,
            documentId: head.documentId,
            revision: snapshot.revision,
          },
          value,
          snapshot.contracts
        )
      : await createNodeDocument(
          { documentId: "legacy-encoded-document", baselineId: "legacy-cache", epoch: 0 },
          value,
          snapshot.contracts
        );
    cleanup.push(() => doc.destroy());
    const id = localSessionId(f.db.name, 8, 1),
      existing = must(f.localSessions.get(f.localId), "既有会话");
    f.localStore.create(
      {
        ...existing.info,
        id,
        title: value.title,
        source: {
          ...existing.info.source,
          databaseName: "library",
          contentId: 8,
          contentCreatedAt: 1,
          librarySourceId: head.librarySourceId,
          contentDocumentId: head.documentId,
          projectionRevision: snapshot.revision,
        },
      },
      doc
    );
    const tree = new NodeTree(doc),
      vector = Y.encodeStateVector(doc),
      block = String(snapshot.content[0].collabId);
    try {
      tree.insertText(block, 0, "缓存输入", {});
    } finally {
      tree.dispose();
    }
    f.localStore.append(id, Y.encodeStateAsUpdate(doc, vector));
    const cacheRows = () => ({
      session: f.localStore.db.prepare("SELECT * FROM sessions WHERE id=?").get(id),
      updates: f.localStore.db
        .prepare("SELECT * FROM updates WHERE document_id=? ORDER BY id")
        .all(id),
    });
    const cached = cacheRows();
    f.db.exec("UPDATE articles SET title='后台改名',update_time=9 WHERE id=8");
    const pending = ContentDocumentIntents.read(f.db, 8);
    expect(pending[0].kind).toBe("initial");
    if (!compatible) {
      await expect(f.local.open(f.event, { contentId: 8 })).rejects.toThrow();
      expect(cacheRows()).toEqual(cached);
      expect(ContentDocumentIntents.read(f.db, 8)).toEqual(pending);
      expect(ContentDocumentStateTable.read(f.db, 8)).toBeUndefined();
      const other = new NodeTree(existing.doc);
      try {
        other.insertText("paragraph", 0, "其他正文", {});
      } finally {
        other.dispose();
      }
      await f.local.project(existing);
      expect(visible(restored(f))).toBe("其他正文正文");
    } else {
      const opened = await f.local.open(f.event, { contentId: 8 }),
        session = must(f.localSessions.get(opened.documentId), "恢复会话");
      expect(visible(session.doc)).toBe("缓存输入正文");
      expect(session.doc.getText("title").toString()).toBe("后台改名");
      await f.local.project(session);
      expect(ContentDocumentIntents.read(f.db, 8)).toEqual([]);
      const canonical = ContentDocumentStateTable.restore(
        must(ContentDocumentStateTable.read(f.db, 8), "检查点")
      );
      try {
        expect(visible(canonical)).toBe("缓存输入正文");
      } finally {
        canonical.destroy();
      }
    }
  });
  it("首次初始化采用持久标题，资源等待期间的标量改名使旧候选失效", async () => {
    const fixture = await setup(),
      { db, local, localAssets, event } = fixture;
    const before = must(ContentDocumentTable.read(db, 7), "初始正文");
    db.exec(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(8,1,1,'[]',0,1)"
    );
    ContentDocumentTable.commit(
      db,
      8,
      { ...before, documentId: "new-document" },
      { installDocument: true, count: 2 }
    );
    db.exec(
      "INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(8,'持久标题',1,1,8)"
    );
    const prepare = localAssets.prepareLocalDocument.bind(localAssets);
    vi.spyOn(localAssets, "prepareLocalDocument").mockImplementationOnce(async (...args) => {
      db.exec("UPDATE articles SET title='等待期间改名' WHERE id=8");
      return prepare(...args);
    });
    const target = {
      contentId: 8,
      sourceType: "article" as const,
      sourceId: 8,
      sourceTitle: "过期界面标题",
    };
    await expect(local.open(event, target)).rejects.toThrow();
    expect(ContentDocumentStateTable.read(db, 8)).toBeUndefined();
    const opened = await local.open(event, target),
      session = must(fixture.localSessions.get(opened.documentId), "首次会话");
    expect(session.doc.getText("title").toString()).toBe("等待期间改名");
    await local.project(session);
    expect(db.prepare("SELECT title FROM articles WHERE id=8").pluck().get()).toBe("等待期间改名");
  });
  it("已有检查点的正文丢失主库状态时保留资料，不以无待处理意图为由重种基线", async () => {
    const fixture = await setup(),
      before = ContentDocumentTable.read(fixture.db, 7);
    evict(fixture);
    fixture.db.exec("DELETE FROM content_document_states WHERE content_id=7");
    await expect(fixture.local.open(fixture.event, { contentId: 7 })).rejects.toThrow();
    expect(fixture.db.prepare("SELECT content_id FROM content_document_states").all()).toEqual([]);
    expect(ContentDocumentTable.read(fixture.db, 7)).toEqual(before);
    expect(fixture.localSessions.has(fixture.localId)).toBe(false);
  });
  it("本机日志丢失后恢复原结构与删除信息，新会话仍能接收原基线增量", async () => {
    const fixture = await setup();
    const { local, localSessions, localId, event, db } = fixture;
    const session = must(localSessions.get(localId), "本机会话");
    expect(readDocumentIdentity(session.doc).documentId).toBe(
      must(ContentDocumentTable.read(db, 7), "主库正文").documentId
    );
    const identity = readDocumentIdentity(session.doc),
      clientId = session.doc.clientID,
      tree = new NodeTree(session.doc),
      peer = new Y.Doc({ gc: false });
    cleanup.push(() => peer.destroy());
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(session.doc));
    tree.deleteText("paragraph", 0, 1, {});
    tree.dispose();
    await local.project(session);
    const state = checkpoint(fixture);
    evict(fixture);
    await local.open(event, { contentId: 7 });
    const recovered = must(localSessions.get(localId), "恢复会话");
    expect(readDocumentIdentity(recovered.doc)).toEqual(identity);
    expect(recovered.doc.clientID).not.toBe(clientId);
    expect(Y.encodeStateAsUpdate(recovered.doc)).toEqual(new Uint8Array(state.state));
    const peerTree = new NodeTree(peer);
    peerTree.insertText("paragraph", 2, "远端", {});
    peerTree.dispose();
    await fixture.sessionRuntime
      .contentUpdates()
      .apply(recovered, Y.encodeStateAsUpdate(peer), () => undefined);
    await local.project(recovered);
    expect(visible(recovered.doc)).toBe("文远端");
    expect(visible(restored(fixture))).toBe("文远端");
  });

  it("只删除文字以及不可见结构变化也保存，不以状态向量或可见投影判断相同", async () => {
    const fixture = await setup();
    const session = must(fixture.localSessions.get(fixture.localId), "本机会话"),
      tree = new NodeTree(session.doc);
    try {
      const before = checkpoint(fixture),
        vector = Y.encodeStateVector(session.doc);
      tree.deleteText("paragraph", 0, 1, {});
      expect(Y.encodeStateVector(session.doc)).toEqual(vector);
      await fixture.local.project(session);
      const deleted = checkpoint(fixture);
      expect(deleted.hash).not.toBe(before.hash);
      expect(visible(restored(fixture))).toBe("文");
      session.doc.transact(() => {
        tree.insertText("paragraph", 0, "不可见", {});
        tree.deleteText("paragraph", 0, 3, {});
      });
      await fixture.local.project(session);
      const hidden = checkpoint(fixture);
      expect(hidden.projectionRevision).toBe(deleted.projectionRevision);
      expect(hidden.hash).not.toBe(deleted.hash);
      expect(Y.encodeStateAsUpdate(restored(fixture))).toEqual(Y.encodeStateAsUpdate(session.doc));
      expect(session.projectionDirty).toBe(false);
    } finally {
      tree.dispose();
    }
  });

  it("资源等待期间的新文字和标题不混入旧检查点，下一轮一起保存", async () => {
    const fixture = await setup();
    const { local, localSessions, localId, localAssets, db } = fixture;
    const session = must(localSessions.get(localId), "本机会话"),
      tree = new NodeTree(session.doc);
    db.exec("INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7)");
    const localize = localAssets.localizeDocument.bind(localAssets);
    vi.spyOn(localAssets, "localizeDocument").mockImplementationOnce(async (...args) => {
      tree.insertText("paragraph", 0, "后", {});
      session.doc.getText("title").insert(0, "晚标题");
      return localize(...args);
    });
    try {
      tree.insertText("paragraph", 0, "先", {});
      await local.project(session);
      expect(visible(restored(fixture))).toBe("先正文");
      expect(restored(fixture).getText("title").toString()).toBe("");
      expect(db.prepare("SELECT title FROM articles WHERE id=1").pluck().get()).toBe("");
      expect(session.projectionDirty).toBe(true);
      await local.project(session);
      expect(visible(restored(fixture))).toBe("后先正文");
      expect(restored(fixture).getText("title").toString()).toBe("晚标题");
      expect(db.prepare("SELECT title FROM articles WHERE id=1").pluck().get()).toBe("晚标题");
      expect(session.projectionDirty).toBe(false);
    } finally {
      tree.dispose();
    }
  });

  it("只改标题和封面也保存到检查点，恢复后不倒退为正文投影里的旧标题", async () => {
    const fixture = await setup();
    const { local, localSessions, localId, event } = fixture;
    const session = must(localSessions.get(localId), "本机会话"),
      before = checkpoint(fixture);
    session.doc.getText("title").insert(0, "只有标题");
    session.doc.getMap("meta").set("bannerPosition", "top");
    await local.project(session);
    const after = checkpoint(fixture);
    expect(after.projectionRevision).toBe(before.projectionRevision);
    expect(after.hash).not.toBe(before.hash);
    evict(fixture);
    await local.open(event, { contentId: 7 });
    const recovered = must(localSessions.get(localId), "恢复会话");
    expect(recovered.doc.getText("title").toString()).toBe("只有标题");
    expect(recovered.doc.getMap("meta").get("bannerPosition")).toBe("top");
  });

  it("关闭期间标量改名后重开和再次投影不把旧检查点标题写回", async () => {
    const fixture = await setup();
    const { db, local, localSessions, localId, event } = fixture;
    const session = must(localSessions.get(localId), "本机会话");
    db.exec("INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7)");
    session.doc.getText("title").insert(0, "旧标题");
    await local.project(session);
    const before = checkpoint(fixture);
    evict(fixture);
    // 移动原生改名只写业务行，不推进正文投影修订。
    db.prepare("UPDATE articles SET title=?,update_time=? WHERE id=1").run("关闭后改名", 2);
    expect(ContentDocumentTable.read(db, 7)?.revision).toBe(before.projectionRevision);
    await local.open(event, { contentId: 7 });
    const recovered = must(localSessions.get(localId), "恢复会话");
    expect(recovered.doc.getText("title").toString()).toBe("关闭后改名");
    await local.project(recovered);
    expect(db.prepare("SELECT title FROM articles WHERE id=1").pluck().get()).toBe("关闭后改名");
    expect(restored(fixture).getText("title").toString()).toBe("关闭后改名");
    expect(ContentDocumentIntents.read(db, 7)).toEqual([]);
  });

  it("同一改名队列在两个副本独立转换后合并不重复插字，并保留原客户端身份", async () => {
    const fixture = await setup();
    const { db } = fixture;
    db.exec("INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7)");
    const state = checkpoint(fixture);
    db.exec("UPDATE articles SET title='第一个标题'; UPDATE articles SET title='最终标题';");
    const intents = ContentDocumentIntents.read(db, 7);
    expect(intents.map(intent => JSON.parse(intent.payload))).toEqual([
      { before: "", after: "第一个标题", time: 1 },
      { before: "第一个标题", after: "最终标题", time: 1 },
    ]);
    const left = restored(fixture),
      right = restored(fixture);
    const clientId = left.clientID;
    applyContentTitleIntents(left, state.hash, intents);
    applyContentTitleIntents(right, state.hash, intents);
    expect(Y.encodeStateAsUpdate(left)).toEqual(Y.encodeStateAsUpdate(right));
    Y.applyUpdate(left, Y.encodeStateAsUpdate(right));
    expect(left.getText("title").toString()).toBe("最终标题");
    expect(readDocumentIdentity(left)).toEqual(readDocumentIdentity(right));
    expect(left.clientID).toBe(clientId);
    expect(() => applyContentTitleIntents(right, state.hash, intents)).toThrow(/身份冲突/);
  });

  it("标题意图处理期间又收到改名时整批保留，重试采用完整有序队列", async () => {
    const fixture = await setup();
    const { db } = fixture;
    db.exec(
      "INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7); UPDATE articles SET title='先改名';"
    );
    const state = checkpoint(fixture),
      history = db.prepare("SELECT * FROM document_history_entries").all();
    const repository = new LocalContentSource(db, "library", 7);
    await expect(
      reconcileContentState(repository, () => {
        db.exec("UPDATE articles SET title='晚到改名'");
      })
    ).rejects.toThrow(/已变化/);
    expect(checkpoint(fixture)).toEqual(state);
    expect(db.prepare("SELECT * FROM document_history_entries").all()).toEqual(history);
    expect(
      ContentDocumentIntents.read(db, 7).map(intent => JSON.parse(intent.payload).after)
    ).toEqual(["先改名", "晚到改名"]);
    await reconcileContentState(repository, () => undefined);
    expect(restored(fixture).getText("title").toString()).toBe("晚到改名");
    expect(ContentDocumentIntents.read(db, 7)).toEqual([]);
  });

  it("改名检查点提交失败时其他持有者、历史和待处理队列一起回滚", async () => {
    const fixture = await setup();
    const { db } = fixture;
    db.exec(`INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7);
      INSERT INTO project_item(id,title,content_id,create_time,update_time) VALUES(2,'',7,1,1);
      UPDATE articles SET title='新标题';
      CREATE TRIGGER reject_title_state BEFORE UPDATE ON content_document_states BEGIN SELECT RAISE(ABORT,'title-state-failure'); END;`);
    const state = checkpoint(fixture),
      intents = ContentDocumentIntents.read(db, 7),
      history = db.prepare("SELECT * FROM document_history_entries").all();
    const repository = new LocalContentSource(db, "library", 7);
    await expect(reconcileContentState(repository, () => undefined)).rejects.toThrow(
      "title-state-failure"
    );
    expect(checkpoint(fixture)).toEqual(state);
    expect(ContentDocumentIntents.read(db, 7)).toEqual(intents);
    expect(db.prepare("SELECT title FROM project_item WHERE id=2").pluck().get()).toBe("");
    expect(db.prepare("SELECT * FROM document_history_entries").all()).toEqual(history);
    db.exec("DROP TRIGGER reject_title_state");
    await reconcileContentState(repository, () => undefined);
    expect(db.prepare("SELECT title FROM project_item WHERE id=2").pluck().get()).toBe("新标题");
    expect(ContentDocumentIntents.read(db, 7)).toEqual([]);
  });

  it("活跃会话接收标量改名时保留正在输入的正文和同一个文档实例", async () => {
    const fixture = await setup();
    const { db, local, localSessions, localId } = fixture;
    const session = must(localSessions.get(localId), "本机会话"),
      doc = session.doc;
    const tree = new NodeTree(doc);
    try {
      tree.insertText("paragraph", 0, "尚未保存", {});
      db.exec(
        "INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7); UPDATE articles SET title='手机改名';"
      );
      await local.project(session);
      expect(session.doc).toBe(doc);
      expect(visible(doc)).toBe("尚未保存正文");
      expect(doc.getText("title").toString()).toBe("手机改名");
      expect(visible(restored(fixture))).toBe("尚未保存正文");
      expect(ContentDocumentIntents.read(db, 7)).toEqual([]);
    } finally {
      tree.dispose();
    }
  });

  it("关闭期间改名后直接冷写正文时一起提交原基线上的标题与正文", async () => {
    const fixture = await setup();
    const { db, local, event, localSessions, localId } = fixture;
    db.exec("INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7)");
    const identity = readDocumentIdentity(restored(fixture));
    evict(fixture);
    db.exec("UPDATE articles SET title='冷写前改名'");
    const before = must(ContentDocumentTable.read(db, 7), "原正文"),
      content = structuredClone(before.content);
    content[0].children = [{ text: "后台正文" }];
    await ContentTable.writeContent(db, 7, {
      content: content as never,
      expectedRevision: before.revision,
    });
    expect(ContentDocumentIntents.read(db, 7)).toEqual([]);
    expect(restored(fixture).getText("title").toString()).toBe("冷写前改名");
    expect(visible(restored(fixture))).toBe("后台正文");
    await local.open(event, { contentId: 7 });
    const session = must(localSessions.get(localId), "恢复会话");
    expect(readDocumentIdentity(session.doc)).toEqual(identity);
    expect(session.doc.getText("title").toString()).toBe("冷写前改名");
    expect(visible(session.doc)).toBe("后台正文");
  });

  it("检查点写失败时正文、标题及流水一起回滚，日志输入可在重试后完整保存", async () => {
    const fixture = await setup();
    const { local, localSessions, localId, db } = fixture;
    const session = must(localSessions.get(localId), "本机会话"),
      tree = new NodeTree(session.doc),
      state = checkpoint(fixture),
      before = ContentDocumentTable.read(db, 7),
      operations = db.prepare("SELECT * FROM operation").all();
    db.exec(`INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7);
      CREATE TRIGGER reject_checkpoint BEFORE UPDATE ON content_document_states BEGIN SELECT RAISE(ABORT,'模拟磁盘写失败'); END;`);
    try {
      tree.insertText("paragraph", 0, "耐久", {});
      session.doc.getText("title").insert(0, "新标题");
      await expect(local.project(session)).rejects.toThrow("模拟磁盘写失败");
      expect(checkpoint(fixture)).toEqual(state);
      expect(ContentDocumentTable.read(db, 7)).toEqual(before);
      expect(db.prepare("SELECT title FROM articles WHERE id=1").pluck().get()).toBe("");
      expect(db.prepare("SELECT * FROM operation").all()).toEqual(operations);
      expect(session.projectionDirty).toBe(true);
      db.exec("DROP TRIGGER reject_checkpoint");
      await local.project(session);
      expect(visible(restored(fixture))).toBe("耐久正文");
      expect(restored(fixture).getText("title").toString()).toBe("新标题");
      expect(session.projectionDirty).toBe(false);
    } finally {
      tree.dispose();
    }
  });

  it("关闭正文后的写入沿用原基线，重开时与未投影日志合并且重复恢复不重复插字", async () => {
    const fixture = await setup();
    const { local, localSessions, localId, event, db } = fixture;
    const session = must(localSessions.get(localId), "本机会话"),
      identity = readDocumentIdentity(session.doc),
      tree = new NodeTree(session.doc);
    tree.insertText("paragraph", 0, "热", {});
    tree.dispose();
    evict(fixture, false);
    const before = must(ContentDocumentTable.read(db, 7), "主库正文");
    const content = structuredClone(before.content);
    content[0].children = [{ text: "正文冷" }];
    await ContentTable.writeContent(db, 7, {
      content: content as never,
      expectedRevision: before.revision,
    });
    expect(readDocumentIdentity(restored(fixture))).toEqual(identity);
    await local.open(event, { contentId: 7 });
    const merged = must(localSessions.get(localId), "合并会话");
    expect(readDocumentIdentity(merged.doc)).toEqual(identity);
    expect(visible(merged.doc)).toBe("热正文冷");
    await local.project(merged);
    await local.open(event, { contentId: 7 });
    expect(visible(merged.doc)).toBe("热正文冷");
    evict(fixture);
    await local.open(event, { contentId: 7 });
    expect(visible(must(localSessions.get(localId), "恢复会话").doc)).toBe("热正文冷");
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
  });

  it("检查点损坏时保留原始材料并拒绝重种，不能伪造新的共同基线", async () => {
    const fixture = await setup();
    const { local, event, db } = fixture;
    evict(fixture);
    db.exec("UPDATE content_document_states SET state=x'010203'");
    const before = db.prepare("SELECT * FROM content_document_states").all();
    await expect(local.open(event, { contentId: 7 })).rejects.toThrow("摘要");
    expect(db.prepare("SELECT * FROM content_document_states").all()).toEqual(before);
    expect(fixture.localSessions.size).toBe(0);
  });

  it("旧快照写入未更新二进制时先补齐原结构，再合入日志，重复打开不重复归档", async () => {
    const fixture = await setup();
    const { db, local, localSessions, localId, event } = fixture;
    const session = must(localSessions.get(localId), "本机会话"),
      identity = readDocumentIdentity(session.doc),
      tree = new NodeTree(session.doc);
    tree.insertText("paragraph", 0, "日志", {});
    tree.dispose();
    evict(fixture, false);
    const before = must(ContentDocumentTable.read(db, 7), "主库正文"),
      content = structuredClone(before.content);
    content[0].children = [{ text: "正文快照" }];
    // 模拟尚未接入 Yjs 的原生快照入口，只推进可读投影。
    ContentDocumentTable.commit(
      db,
      7,
      { ...before, content },
      {
        projection: true,
        expectedRevision: before.revision,
        count: 4,
      }
    );
    expect(checkpoint(fixture).projectionRevision).toBe(before.revision);
    await local.open(event, { contentId: 7 });
    const merged = must(localSessions.get(localId), "合并会话");
    expect(readDocumentIdentity(merged.doc)).toEqual(identity);
    expect(visible(merged.doc)).toBe("日志正文快照");
    const history = db.prepare("SELECT operation_id,revision FROM document_history_entries").all();
    expect(history.length).toBeGreaterThan(0);
    await local.open(event, { contentId: 7 });
    expect(db.prepare("SELECT operation_id,revision FROM document_history_entries").all()).toEqual(
      history
    );
    await local.project(merged);
    expect(visible(restored(fixture))).toBe("日志正文快照");
  });
});

it.runIf(process.env.TAU_CONTENT_STRESS === "1")(
  "标题冷写压力在并发正文、重复转换、提交回滚和日志丢失后保持完整状态",
  async () => {
    const fixture = await setup();
    const { db, local, event, localSessions, localId } = fixture;
    db.exec(`INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7);
      INSERT INTO project_item(id,title,content_id,create_time,update_time) VALUES(2,'',7,1,1);`);
    let session = must(localSessions.get(localId), "本机会话"),
      text = "正文";
    const identity = readDocumentIdentity(session.doc),
      peer = new Y.Doc({ gc: false });
    let rollbacks = 0,
      recoveries = 0,
      convertedIntents = 0,
      deltaBytes = 0;
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(session.doc));
    try {
      for (let round = 0; round < 128; round++) {
        const tree = new NodeTree(session.doc),
          remote = new NodeTree(peer),
          vector = Y.encodeStateVector(peer);
        const prefix = `[L${round}]`,
          suffix = `[R${round}]`,
          title = `第${round}轮最终名称`;
        try {
          tree.insertText("paragraph", 0, prefix, {});
          remote.insertText("paragraph", text.length, suffix, {});
          db.prepare("UPDATE articles SET title=? WHERE id=1").run(`第${round}轮起名`);
          db.prepare("UPDATE project_item SET title=? WHERE id=2").run(`第${round}轮再改名`);
          db.prepare("UPDATE articles SET title=? WHERE id=1").run(title);
          const intents = ContentDocumentIntents.read(db, 7),
            before = checkpoint(fixture);
          convertedIntents += intents.length;
          const left = ContentDocumentStateTable.restore(before),
            right = ContentDocumentStateTable.restore(before);
          try {
            applyContentTitleIntents(left, before.hash, intents);
            applyContentTitleIntents(right, before.hash, intents);
            expect(Y.encodeStateAsUpdate(left)).toEqual(Y.encodeStateAsUpdate(right));
            Y.applyUpdate(left, Y.encodeStateAsUpdate(right));
            expect(left.getText("title").toString()).toBe(title);
          } finally {
            left.destroy();
            right.destroy();
          }
          const delta = Y.encodeStateAsUpdate(peer, vector);
          deltaBytes += delta.byteLength;
          await fixture.sessionRuntime.contentUpdates().apply(session, delta, () => undefined);
          text = prefix + text + suffix;
          if (round % 3 === 2) {
            tree.deleteText("paragraph", 0, prefix.length, {});
            text = text.slice(prefix.length);
          }
          if (round % 7 === 6) {
            db.exec(
              "CREATE TRIGGER reject_stress_title BEFORE UPDATE ON content_document_states BEGIN SELECT RAISE(ABORT,'stress-title-failure'); END;"
            );
            await expect(local.project(session)).rejects.toThrow("stress-title-failure");
            expect(checkpoint(fixture)).toEqual(before);
            expect(ContentDocumentIntents.read(db, 7)).toEqual(intents);
            db.exec("DROP TRIGGER reject_stress_title");
            rollbacks++;
          }
          await local.project(session);
          expect(visible(session.doc)).toBe(text);
          expect(session.doc.getText("title").toString()).toBe(title);
          expect(db.prepare("SELECT title FROM project_item WHERE id=2").pluck().get()).toBe(title);
          expect(ContentDocumentIntents.read(db, 7)).toEqual([]);
          const saved = ContentDocumentStateTable.restore(checkpoint(fixture));
          try {
            expect(Y.encodeStateAsUpdate(saved)).toEqual(Y.encodeStateAsUpdate(session.doc));
          } finally {
            saved.destroy();
          }
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(session.doc, Y.encodeStateVector(peer)));
          expect(Y.encodeStateAsUpdate(peer)).toEqual(Y.encodeStateAsUpdate(session.doc));
          if (round % 8 === 7) {
            evict(fixture, round % 16 === 15);
            await local.open(event, { contentId: 7 });
            session = must(localSessions.get(localId), "恢复会话");
            expect(readDocumentIdentity(session.doc)).toEqual(identity);
            expect(visible(session.doc)).toBe(text);
            expect(session.doc.getText("title").toString()).toBe(title);
            recoveries++;
          }
        } finally {
          tree.dispose();
          remote.dispose();
        }
      }
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      const report = process.env.TAU_TITLE_INTENTS_STRESS_REPORT;
      if (report)
        writeFileSync(
          resolve(report),
          JSON.stringify(
            {
              status: "passed",
              rounds: 128,
              convertedIntents,
              rollbacks,
              recoveries,
              deltaBytes,
              scope:
                "SQLite scalar intents and desktop runtime; direct Yjs delivery; not production database transport",
            },
            null,
            2
          )
        );
    } finally {
      peer.destroy();
    }
  },
  120_000
);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "真实资料隔离副本通过正式正文入口接纳并发增量，丢失日志后继续沿原基线编辑",
  async () => {
    const filename = must(process.env.TAU_REPLICA_BUSINESS_SOURCE, "只读业务资料来源");
    const fileDigest = async () => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(filename)) hash.update(chunk);
      return hash.digest("hex");
    };
    const sourceHash = await fileDigest(),
      source = new Database(filename, { readonly: true, fileMustExist: true });
    const directory = resolve("../../output/replica-business/canonical-content", randomUUID());
    mkdirSync(directory, { recursive: true });
    try {
      await source.backup(join(directory, "business.db"));
    } finally {
      source.close();
    }
    const fixture = await setup(),
      database = new Database(join(directory, "business.db"));
    host.databases.set("business", database);
    let route: string | undefined;
    const peer = new Y.Doc({ gc: false });
    try {
      ensureMainSchema(database);
      const contentId = database
        .prepare(`SELECT c.id FROM content_snapshots c
        JOIN content_documents d ON d.content_id=c.id
        LEFT JOIN collaboration_bindings b ON b.content_id=c.id
        WHERE b.content_id IS NULL AND d.format_version IN(4,5) AND json_valid(c.content)
          AND json_extract(c.content,'$[0].type')='paragraph'
          AND length(json_extract(c.content,'$[0].children[0].text'))>0
        ORDER BY c.id LIMIT 1`)
        .pluck()
        .get() as number | undefined;
      if (!contentId) throw new Error("真实副本中缺少可验证的非共享段落正文");
      const article = ArticleTable.buildArticleFromContent(database, contentId, "隔离验证文章");
      const context = { db: database, name: "business" };
      route = (await fixture.local.open(context, { contentId })).documentId;
      let session = must(fixture.localSessions.get(route), "实际正文会话");
      const identity = readDocumentIdentity(session.doc);
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(session.doc));
      let expected = readNodeDocument(session.doc).content;
      const blockId = String(expected[0].collabId);
      let text = expected[0].children?.map(node => node.text).join("") ?? "";
      let recoveries = 0,
        deltaBytes = 0;
      for (let round = 0; round < 24; round++) {
        const tree = new NodeTree(session.doc),
          remote = new NodeTree(peer),
          vector = Y.encodeStateVector(peer),
          prefix = `[L${round}]`,
          suffix = `[R${round}]`;
        try {
          tree.insertText(blockId, 0, prefix, {});
          remote.insertText(blockId, text.length, suffix, {});
          const delta = Y.encodeStateAsUpdate(peer, vector);
          deltaBytes += delta.byteLength;
          await fixture.sessionRuntime.contentUpdates().apply(session, delta, () => undefined);
          text = prefix + text + suffix;
          if (round % 3 === 2) {
            tree.deleteText(blockId, 0, prefix.length, {});
            text = text.slice(prefix.length);
          }
          await fixture.local.project(session);
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(session.doc, Y.encodeStateVector(peer)));
          expected = readNodeDocument(session.doc).content;
          expect(expected[0].children?.map(node => node.text).join("")).toBe(text);
          const checkpoint = must(
            ContentDocumentStateTable.read(database, contentId),
            "实际正文检查点"
          );
          const saved = ContentDocumentStateTable.restore(checkpoint);
          try {
            expect(Y.encodeStateAsUpdate(saved)).toEqual(Y.encodeStateAsUpdate(session.doc));
          } finally {
            saved.destroy();
          }
          if (round % 6 === 5) {
            unregisterContentSession(session);
            session.awareness.destroy();
            session.doc.destroy();
            fixture.localSessions.delete(route);
            fixture.localStore.discard(route, "真实资料验证从主库恢复");
            const scope = { databaseName: "business", entity: "article" as const, id: article.id };
            const current = must(PluginDataTable.get(database, scope), "实际文章记录");
            const title = `隔离副本第${round}轮改名`;
            PluginDataTable.update(database, {
              ...scope,
              pluginId: "replication-evaluation",
              expectedRevision: current.revision,
              patch: { title },
            });
            expect(ContentDocumentIntents.read(database, contentId).length).toBeGreaterThan(0);
            await fixture.local.open(context, { contentId });
            session = must(fixture.localSessions.get(route), "实际正文恢复会话");
            expect(readDocumentIdentity(session.doc)).toEqual(identity);
            expect(readNodeDocument(session.doc).content).toEqual(expected);
            expect(session.doc.getText("title").toString()).toBe(title);
            expect(ContentDocumentIntents.read(database, contentId)).toEqual([]);
            Y.applyUpdate(peer, Y.encodeStateAsUpdate(session.doc, Y.encodeStateVector(peer)));
            recoveries++;
          }
        } finally {
          tree.dispose();
          remote.dispose();
        }
      }
      expect(database.pragma("foreign_key_check")).toEqual([]);
      expect(database.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(await fileDigest()).toBe(sourceHash);
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            status: "passed",
            rounds: 24,
            deletions: 8,
            checkpointRecoveries: recoveries,
            coldTitleRenames: recoveries,
            titleSource: "production-plugin-metadata",
            transmittedDeltaBytes: deltaBytes,
            sourceUnchanged: true,
            finalStateHash: must(
              ContentDocumentStateTable.read(database, contentId),
              "实际正文检查点"
            ).hash,
            scope:
              "desktop-content-runtime; direct increment delivery; no production replication activation",
          },
          null,
          2
        )
      );
    } finally {
      peer.destroy();
      if (route) {
        const session = fixture.localSessions.get(route);
        if (session) {
          unregisterContentSession(session);
          session.awareness.destroy();
          session.doc.destroy();
          fixture.localSessions.delete(route);
        }
      }
      host.databases.delete("business");
      database.close();
    }
  },
  120_000
);
