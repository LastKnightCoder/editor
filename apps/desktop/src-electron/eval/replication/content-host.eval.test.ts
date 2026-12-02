// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import * as Y from "yjs";
import { createInitialNodeDocument, NodeTree, readNodeDocument } from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { canonicalJson, type ReplicaCheckpoint } from "@tau/db-schema/replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import {
  noteValidationPolicies,
  validateNoteConnection,
} from "../../main/modules/database-replication/content-validation";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import { contentPublicationPolicy } from "../../main/modules/database-replication/content-publication";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ContentDocumentStateTable } from "../../main/modules/tables/content-document-state";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import CardTable from "../../main/modules/tables/card";
import ArticleTable from "../../main/modules/tables/article";
import TodoGroupTable from "../../main/modules/tables/todo-group";
import TodoItemTable from "../../main/modules/tables/todo-item";
import TodoNoteLinkTable from "../../main/modules/tables/todo-note-link";
import ContentTable from "../../main/modules/tables/content";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { LocalContentSource } from "../../main/modules/content-runtime/local-content-source";
import { reconcileContentState } from "../../main/modules/content-runtime/reconcile-content-state";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { binding } from "./fixture";
import { executeDatabaseCommand } from "../../main/modules/database-command";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";

const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
async function peer(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  control = { fail: false },
  filename = ":memory:",
  fullReplay = false
) {
  const db = new Database(filename);
  ensureMainSchema(db);
  validateNoteConnection(db, Boolean(checkpoint));
  const policies = noteValidationPolicies(readReplicationCatalog(db));
  const store = await ReplicaStore.open(
    new ReplicaDriver({}, db),
    { source: "body-host", epoch: "epoch", actor },
    policies,
    checkpoint,
    undefined,
    standardReplicaCodecs,
    {
      eventWindow: fullReplay ? false : undefined,
      publicationPolicy: contentPublicationPolicy,
      projector(database, profile) {
        const projector = contentReplicaProjection(database, profile);
        return {
          tables: projector.tables,
          apply(changes) {
            const result = projector.apply(changes);
            if (control.fail) throw new Error("body-projection-failure");
            return result;
          },
        };
      },
    }
  );
  stores.push(store);
  store.reconcile();
  return store;
}
async function create(store: ReplicaStore, documentId: string, text = "共同正文") {
  const paragraph = await prepareContentContract("host.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
    isVoid: false,
  });
  const sourceId = String(
    store.driver.db.prepare("SELECT source_id FROM library_identity").pluck().get()
  );
  const doc = await createInitialNodeDocument(
    { sourceId, documentId, revision: "initial" },
    {
      title: "",
      bannerBg: "",
      bannerPosition: "center",
      content: [
        { type: "paragraph", collabId: "p", tauContract: paragraph.id, children: [{ text }] },
      ],
    },
    { [paragraph.id]: paragraph.contract }
  );
  try {
    store.write(db => {
      const contentId = db
        .prepare(
          "INSERT INTO contents(create_time,update_time,content,count,ref_count)VALUES(1,1,'[]',0,1)"
        )
        .run().lastInsertRowid;
      db.prepare(
        "INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(?,?,4,'[]','')"
      ).run(contentId, documentId);
      db.prepare(
        "INSERT INTO cards(create_time,update_time,tags,content_id,is_top)VALUES(1,1,'[]',?,0)"
      ).run(contentId);
      db.prepare("INSERT INTO content_document_states VALUES(?,'','',?)").run(
        contentId,
        Buffer.from(Y.encodeStateAsUpdate(doc))
      );
    });
  } finally {
    doc.destroy();
  }
}
function id(store: ReplicaStore, documentId: string): number {
  const value = store.driver.db
    .prepare("SELECT content_id FROM content_documents WHERE document_id=?")
    .pluck()
    .get(documentId);
  if (typeof value !== "bigint") throw new Error("正文不存在");
  return Number(value);
}
function edit(store: ReplicaStore, documentId: string, text: string, prepend = false) {
  const contentId = id(store, documentId),
    saved = ContentDocumentStateTable.read(store.driver.db, contentId);
  if (!saved) throw new Error("缺少协同结构");
  const doc = ContentDocumentStateTable.restore(saved),
    tree = new NodeTree(doc);
  try {
    tree.insertText(
      String(tree.snapshot()[0]?.collabId),
      prepend ? 0 : String(tree.snapshot()[0]?.children?.[0]?.text ?? "").length,
      text,
      "test"
    );
    store.write(db =>
      db
        .prepare("UPDATE content_document_states SET state=? WHERE content_id=?")
        .run(Buffer.from(Y.encodeStateAsUpdate(doc)), contentId)
    );
  } finally {
    tree.dispose();
    doc.destroy();
  }
}
function read(store: ReplicaStore, documentId: string, expectedReferences = 1n) {
  const contentId = id(store, documentId),
    saved = ContentDocumentStateTable.read(store.driver.db, contentId);
  if (!saved) throw new Error("缺少已保存正文");
  const doc = ContentDocumentStateTable.restore(saved);
  try {
    const snapshot = readNodeDocument(doc);
    const row = store.driver.db
      .prepare("SELECT content,count,ref_count FROM content_snapshots WHERE id=?")
      .get(contentId) as { content: string; count: bigint; ref_count: bigint };
    expect(JSON.parse(row.content)).toEqual(snapshot.content);
    expect(row.ref_count).toBe(expectedReferences);
    return JSON.parse(row.content)[0].children[0].text as string;
  } finally {
    doc.destroy();
  }
}
async function deliver(source: ReplicaStore, target: ReplicaStore) {
  for (const frame of source.frames().reverse()) await target.receive(frame);
  target.reconcile();
}

function removeTodo(database: Database.Database, id: number) {
  return executeDatabaseCommand(
    database,
    TodoItemTable.deleteItemCascade.bind(TodoItemTable),
    database,
    { id }
  );
}

it("真实正文检查点的离线并发输入合并后，两端可读投影、摘要与引用仍一致", async () => {
  const left = await peer("a"),
    right = await peer("b", left.checkpoint());
  await create(left, "document");
  await deliver(left, right);
  expect(read(right, "document")).toBe("共同正文");
  edit(left, "document", "-A");
  edit(right, "document", "B-", true);
  await deliver(left, right);
  await deliver(right, left);
  for (const store of [left, right]) expect(read(store, "document")).toBe("B-共同正文-A");
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  expect(left.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
});

it("卡片与文章共用正文，删除其中一个入口后仍能跨端编辑，最后释放才移除正文", async () => {
  const left = await peer("a"),
    right = await peer("b", left.checkpoint());
  const db = managedReplicaDatabase(left);
  await create(left, "shared");
  const contentId = id(left, "shared");
  const article = ArticleTable.buildArticleFromContent(db, contentId, "共用标题");
  expect(read(left, "shared", 2n)).toBe("共同正文");
  expect(
    left.driver.db.prepare("SELECT count(*) FROM replica_publication_pending").pluck().get()
  ).toBeGreaterThan(0n);
  await reconcileContentState(new LocalContentSource(db, "library", contentId), () => undefined);
  await deliver(left, right);
  expect(read(right, "shared", 2n)).toBe("共同正文");
  expect(right.driver.db.prepare("SELECT title FROM articles").pluck().get()).toBe("共用标题");
  const cardId = Number(
    db.prepare("SELECT id FROM cards WHERE content_id=?").pluck().get(contentId)
  );
  CardTable.deleteCard(db, cardId);
  await deliver(left, right);
  expect(read(right, "shared")).toBe("共同正文");
  edit(right, "shared", "-从文章继续写");
  await deliver(right, left);
  expect(read(left, "shared")).toBe("共同正文-从文章继续写");
  ArticleTable.deleteArticleById(db, article.id);
  await deliver(left, right);
  for (const store of [left, right]) {
    expect(store.driver.db.prepare("SELECT count(*) FROM contents").pluck().get()).toBe(0n);
    expect(
      store.driver.db.prepare("SELECT count(*) FROM content_document_states").pluck().get()
    ).toBe(0n);
    expect(store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
  }
});

it("冷写文章改名与另一端正文输入并发，标题从协同结构派生且接收不反造改名意图", async () => {
  const left = await peer("a"),
    right = await peer("b", left.checkpoint());
  const db = managedReplicaDatabase(left);
  await create(left, "document");
  const contentId = id(left, "document");
  ArticleTable.buildArticleFromContent(db, contentId, "原标题");
  await reconcileContentState(new LocalContentSource(db, "library", contentId), () => undefined);
  await deliver(left, right);
  db.prepare("UPDATE articles SET title='新标题',update_time=20").run();
  edit(right, "document", "-离线正文");
  await reconcileContentState(new LocalContentSource(db, "library", contentId), () => undefined);
  await deliver(right, left);
  await deliver(left, right);
  for (const store of [left, right]) {
    expect(read(store, "document", 2n)).toBe("共同正文-离线正文");
    expect(store.driver.db.prepare("SELECT title FROM articles").pluck().get()).toBe("新标题");
    expect(
      store.driver.db.prepare("SELECT count(*) FROM content_document_intents").pluck().get()
    ).toBe(0n);
  }
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  const cardId = Number(
    db.prepare("SELECT id FROM cards WHERE content_id=?").pluck().get(contentId)
  );
  const articleId = Number(
    db.prepare("SELECT id FROM articles WHERE content_id=?").pluck().get(contentId)
  );
  CardTable.deleteCard(db, cardId);
  ArticleTable.deleteArticleById(db, articleId);
  await deliver(left, right);
  expect(right.driver.db.prepare("SELECT count(*) FROM contents").pluck().get()).toBe(0n);
});

it("两端离线创建本机同号正文后仍按稳定文档分开，后续编辑进入各自正文", async () => {
  const left = await peer("a"),
    right = await peer("b", left.checkpoint());
  await create(left, "left", "左文");
  await create(right, "right", "右文");
  expect(id(left, "left")).toBe(id(right, "right"));
  await deliver(left, right);
  await deliver(right, left);
  edit(left, "right", "+来自左端");
  edit(right, "left", "+来自右端");
  await deliver(left, right);
  await deliver(right, left);
  for (const store of [left, right]) {
    expect(read(store, "left")).toBe("左文+来自右端");
    expect(read(store, "right")).toBe("右文+来自左端");
    expect(id(store, "left")).not.toBe(id(store, "right"));
  }
});

it("待办描述和正文同事务建立，附加文章及笔记入口删到最后一个才释放正文", async () => {
  const left = await peer("a"),
    right = await peer("b", left.checkpoint()),
    db = managedReplicaDatabase(left);
  const group = TodoGroupTable.createGroup(db, { title: "描述项目" });
  if (!group) throw new Error("项目未建立");
  const owner = TodoItemTable.createItem(db, { groupId: group.id, title: "描述拥有者" });
  const linked = TodoItemTable.createItem(db, { groupId: group.id, title: "关联拥有者" });
  const contract = await prepareContentContract("host.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
    isVoid: false,
  });
  const payload = {
    content: [
      {
        type: "paragraph" as const,
        tauContract: contract.id,
        children: [{ type: "formatted" as const, text: "待办正文" }],
      },
    ],
    contracts: { [contract.id]: contract.contract },
  };
  db.exec(
    "CREATE TEMP TRIGGER reject_description BEFORE UPDATE OF description_content_id ON todo_item BEGIN SELECT RAISE(ABORT,'description-failure');END"
  );
  const events = db.prepare("SELECT count(*) FROM replica_events").pluck().get();
  expect(() => TodoItemTable.attachDescription(db, { id: owner.id, ...payload })).toThrow(
    "description-failure"
  );
  expect(db.prepare("SELECT count(*) FROM contents").pluck().get()).toBe(0);
  expect(db.prepare("SELECT count(*) FROM content_documents").pluck().get()).toBe(0);
  expect(db.prepare("SELECT count(*) FROM replica_events").pluck().get()).toBe(events);
  db.exec("DROP TRIGGER reject_description");
  const attached = TodoItemTable.attachDescription(db, { id: owner.id, ...payload });
  const contentId = attached.descriptionContentId;
  if (!contentId) throw new Error("描述未关联正文");
  expect(() => TodoItemTable.attachDescription(db, { id: owner.id, ...payload })).toThrow(
    "TODO_DESCRIPTION_CONFLICT"
  );
  expect(db.prepare("SELECT count(*) FROM contents").pluck().get()).toBe(1);
  const stored = ContentDocumentTable.read(db, contentId);
  if (!stored) throw new Error("新正文未建立");
  expect(ContentDocumentStateTable.read(db, contentId)).toBeUndefined();
  expect(
    db
      .prepare("SELECT state_established FROM content_documents WHERE content_id=?")
      .pluck()
      .get(contentId)
  ).toBe(0);
  // 夹具没有正文缓存，只初始化刚创建且从未建立过状态的新正文；既有检查点仍不允许重种。
  const initial = await createInitialNodeDocument(
    {
      sourceId: String(db.prepare("SELECT source_id FROM library_identity").pluck().get()),
      documentId: stored.documentId,
      revision: stored.revision,
    },
    { title: "", content: stored.content, bannerBg: "", bannerPosition: "center" },
    stored.contracts
  );
  try {
    db.transaction(() =>
      ContentDocumentStateTable.commit(
        db,
        contentId,
        stored.revision,
        ContentDocumentStateTable.capture(initial)
      )
    )();
  } finally {
    initial.destroy();
  }
  const documentId = String(
    db
      .prepare("SELECT document_id FROM content_documents WHERE content_id=?")
      .pluck()
      .get(contentId)
  );
  TodoNoteLinkTable.attachExisting(db, {
    todoId: linked.id,
    contentId,
    title: "关联",
    type: "custom",
  });
  const article = ArticleTable.buildArticleFromContent(db, contentId, "共用标题");
  await reconcileContentState(new LocalContentSource(db, "library", contentId), () => undefined);
  await deliver(left, right);
  for (const store of [left, right]) expect(read(store, documentId, 3n)).toBe("待办正文");
  edit(right, documentId, "-远端");
  removeTodo(db, owner.id);
  await deliver(right, left);
  await deliver(left, right);
  for (const store of [left, right]) expect(read(store, documentId, 2n)).toBe("待办正文-远端");
  ArticleTable.deleteArticleById(db, article.id);
  await deliver(left, right);
  expect(read(right, documentId)).toBe("待办正文-远端");
  removeTodo(db, linked.id);
  await deliver(left, right);
  for (const store of [left, right]) {
    expect(store.driver.db.prepare("SELECT count(*) FROM contents").pluck().get()).toBe(0n);
    expect(store.driver.db.prepare("SELECT count(*) FROM todo_note_link").pluck().get()).toBe(0n);
    expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
  }
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
});

it("接收正文投影失败时事实与投影一起回滚，原收件耐久保留并可重试", async () => {
  const control = { fail: false },
    left = await peer("a"),
    right = await peer("b", left.checkpoint(), control);
  await create(left, "document");
  await deliver(left, right);
  edit(left, "document", "+增量");
  for (const frame of left.frames()) await right.receive(frame);
  control.fail = true;
  expect(() => right.reconcile()).toThrow("body-projection-failure");
  expect(read(right, "document")).toBe("共同正文");
  expect(
    right.driver.db
      .prepare("SELECT count(*) FROM replica_inbox WHERE status='received'")
      .pluck()
      .get()
  ).toBeGreaterThan(0n);
  control.fail = false;
  right.reconcile();
  expect(read(right, "document")).toBe("共同正文+增量");
});

it("Rust 持久端按同一正文规则双向增量，提交前退出不留下半份正文且重开后可继续编辑", async () => {
  const left = await peer("a"),
    directory = resolve("../../output/replica-business/content-native", randomUUID());
  mkdirSync(directory, { recursive: true });
  let native = await openRustReplicaPeer(directory, MAIN_SQL);
  let phone: NativeReplicaEndpoint | undefined;
  const policies = noteValidationPolicies(readReplicationCatalog(left.driver.db));
  const open = (checkpoint?: ReplicaCheckpoint) =>
    NativeReplicaEndpoint.open(
      native.connection,
      { nativeBinding: binding },
      { source: "body-host", epoch: "epoch", actor: "native" },
      policies,
      checkpoint,
      standardReplicaCodecs,
      {
        publicationPolicy: contentPublicationPolicy,
        projector: (db, profile) => contentReplicaProjection(db, profile),
      }
    );
  const append = (database: Database.Database, text: string) => {
    const contentId = Number(
      database
        .prepare("SELECT content_id FROM content_documents WHERE document_id='document'")
        .pluck()
        .get()
    );
    const saved = ContentDocumentStateTable.read(database, contentId);
    if (!saved) throw new Error("原生正文状态缺失");
    const doc = ContentDocumentStateTable.restore(saved),
      tree = new NodeTree(doc);
    try {
      tree.insertText(
        "p",
        String(tree.snapshot()[0]?.children?.[0]?.text ?? "").length,
        text,
        "native"
      );
      database
        .prepare("UPDATE content_document_states SET state=? WHERE content_id=?")
        .run(Buffer.from(Y.encodeStateAsUpdate(doc)), contentId);
    } finally {
      tree.dispose();
      doc.destroy();
    }
  };
  try {
    phone = await open(left.checkpoint());
    await create(left, "document");
    for (const frame of left.frames()) await phone.receive(frame);
    await phone.reconcile();
    edit(left, "document", "-desktop");
    await phone.write(db => append(db, "-native"));
    for (const frame of await phone.frames()) await left.receive(frame);
    left.reconcile();
    for (const frame of left.frames().reverse()) {
      await phone.receive(frame);
      await phone.receive(frame);
    }
    await phone.reconcile();
    const beforeCrash = await phone.rows("SELECT content,count,ref_count FROM content_snapshots");
    expect(JSON.parse(String(beforeCrash[0]?.content))[0].children[0].text).toBe(
      read(left, "document")
    );
    await expect(phone.write(db => append(db, "-must-rollback"), true)).rejects.toThrow();
    await phone.close();
    await native.close();
    native = await openRustReplicaPeer(directory, MAIN_SQL);
    phone = await open();
    await phone.reconcile();
    expect(await phone.rows("SELECT content,count,ref_count FROM content_snapshots")).toEqual(
      beforeCrash
    );
    await phone.write(db => append(db, "-after-restart"));
    for (const frame of await phone.frames()) await left.receive(frame);
    left.reconcile();
    expect(read(left, "document")).toContain("-after-restart");
    expect(read(left, "document")).not.toContain("-must-rollback");
    await phone.write(db =>
      db.exec(
        "INSERT INTO content_document_cache_receipts SELECT content_id,'local','revision','hash' FROM content_documents"
      )
    );
    expect(await phone.rows("SELECT count(*) AS n FROM content_document_cache_receipts")).toEqual([
      { n: 1n },
    ]);
    await phone.write(db => {
      const group = db
        .prepare("INSERT INTO todo_group(title,create_time,update_time)VALUES('native-owner',1,1)")
        .run().lastInsertRowid;
      const todo = db
        .prepare(
          "INSERT INTO todo_item(group_id,title,create_time,update_time)VALUES(?,'native-linked-owner',1,1)"
        )
        .run(group).lastInsertRowid;
      const content = db
        .prepare("SELECT content_id FROM content_documents WHERE document_id='document'")
        .pluck()
        .get();
      db.prepare(
        "INSERT INTO todo_note_link(todo_id,content_id,title,type,create_time,update_time)VALUES(?,?,'native-note','custom',1,1)"
      ).run(todo, content);
    });
    for (const frame of await phone.frames()) await left.receive(frame);
    left.reconcile();
    expect(read(left, "document", 2n)).toContain("-after-restart");
    const source = managedReplicaDatabase(left);
    CardTable.deleteCard(source, Number(source.prepare("SELECT id FROM cards").pluck().get()));
    for (const frame of left.frames()) await phone.receive(frame);
    await phone.reconcile();
    expect(await phone.rows("SELECT ref_count FROM content_snapshots")).toEqual([
      { ref_count: 1n },
    ]);
    expect(await phone.rows("SELECT count(*) AS n FROM content_document_cache_receipts")).toEqual([
      { n: 1n },
    ]);
    removeTodo(
      source,
      Number(
        source.prepare("SELECT id FROM todo_item WHERE title='native-linked-owner'").pluck().get()
      )
    );
    for (const frame of left.frames()) await phone.receive(frame);
    await phone.reconcile();
    expect(await phone.rows("SELECT count(*) AS n FROM content_document_cache_receipts")).toEqual([
      { n: 0n },
    ]);
    expect(await phone.rows("SELECT count(*) AS n FROM contents")).toEqual([{ n: 0n }]);
    expect(await nativePeerRequest(native.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    await phone?.close();
    await native.close();
  }
}, 30000);

it.runIf(process.env.TAU_REPLICA_OWNERS_STRESS === "1")(
  "三端共用正文在并发删入口、改名、输入、缺包和回滚后与完整重放一致",
  async () => {
    const directory = resolve(
      "../../output/replica-business/content-owners-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const filenames = ["a", "b", "c", "reference"].map(name => join(directory, name + ".db"));
    const controls = [{ fail: false }, { fail: false }, { fail: false }];
    const left = await peer("a", undefined, controls[0], filenames[0]);
    const checkpoint = left.checkpoint();
    let middle = await peer("b", checkpoint, controls[1], filenames[1]);
    const right = await peer("c", checkpoint, controls[2], filenames[2]);
    const reference = await peer("reference", checkpoint, { fail: false }, filenames[3], true);
    const reconcile = (store: ReplicaStore, stage: string) => {
      try {
        store.reconcile();
      } catch (error) {
        throw new Error(
          `${stage}/${store.configuration.actor}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error }
        );
      }
    };
    const database = managedReplicaDatabase(left);
    const taskGroup = TodoGroupTable.createGroup(database, { title: "共用正文项目" });
    if (!taskGroup) throw new Error("压力项目未建立");
    const documents = Array.from({ length: 64 }, (_, index) => `document-${index}`);
    for (const [index, document] of documents.entries()) {
      await create(left, document, `正文${index}`);
      const contentId = id(left, document);
      ArticleTable.buildArticleFromContent(database, contentId, `标题${index}`);
      await reconcileContentState(
        new LocalContentSource(database, "a.db", contentId),
        () => undefined
      );
      database.transaction(() => {
        const descriptionOwner = TodoItemTable.createItem(database, {
          groupId: taskGroup.id,
          title: `描述${index}`,
        });
        ContentTable.incrementRefCount(database, contentId);
        TodoItemTable.updateItem(database, {
          id: descriptionOwner.id,
          descriptionContentId: contentId,
        });
        const linkedOwner = TodoItemTable.createItem(database, {
          groupId: taskGroup.id,
          title: `关联${index}`,
        });
        TodoNoteLinkTable.attachExisting(database, {
          todoId: linkedOwner.id,
          contentId,
          title: `材料${index}`,
          type: "custom",
        });
      })();
    }
    await deliver(left, middle);
    await deliver(left, right);
    const b = managedReplicaDatabase(middle);
    const c = managedReplicaDatabase(right);
    let sourceRollbacks = 0,
      receiverRollbacks = 0,
      duplicates = 0;
    for (const [index, document] of documents.entries()) {
      const contentId = id(left, document),
        middleId = id(middle, document);
      if (index % 3 === 0)
        CardTable.deleteCard(
          database,
          Number(database.prepare("SELECT id FROM cards WHERE content_id=?").pluck().get(contentId))
        );
      if (index % 3 === 1)
        ArticleTable.deleteArticleById(
          b,
          Number(b.prepare("SELECT id FROM articles WHERE content_id=?").pluck().get(middleId))
        );
      if (index % 3 === 2) {
        b.prepare("UPDATE articles SET title=?,update_time=? WHERE content_id=?").run(
          `改名${index}`,
          1000 + index,
          middleId
        );
        await reconcileContentState(new LocalContentSource(b, "b.db", middleId), () => undefined);
      }
      if (index % 4 === 0)
        removeTodo(
          c,
          Number(c.prepare("SELECT id FROM todo_item WHERE title=?").pluck().get(`描述${index}`))
        );
      if (index % 4 === 1)
        removeTodo(
          b,
          Number(b.prepare("SELECT id FROM todo_item WHERE title=?").pluck().get(`关联${index}`))
        );
      if (index % 4 === 2)
        TodoItemTable.toggleCompleteCascade(b, {
          id: Number(
            b.prepare("SELECT id FROM todo_item WHERE title=?").pluck().get(`关联${index}`)
          ),
          isCompleted: true,
        });
      if (index % 4 === 3)
        TodoItemTable.updateItem(c, {
          id: Number(
            c.prepare("SELECT id FROM todo_item WHERE title=?").pluck().get(`关联${index}`)
          ),
          priority: "high",
        });
      edit(left, document, "-A");
      edit(right, document, "-C");
      if (index % 8 === 0) {
        controls[0].fail = true;
        expect(() => edit(left, document, "must-rollback")).toThrow("body-projection-failure");
        controls[0].fail = false;
        sourceRollbacks++;
      }
    }
    const inputs = [left, middle, right].flatMap(store => store.frames());
    const delayed: Uint8Array[] = [];
    for (const [device, store] of [left, middle, right].entries()) {
      for (const [index, frame] of [...inputs].reverse().entries()) {
        if (device === 2 && index % 13 === 0) {
          delayed.push(frame);
          continue;
        }
        await store.receive(frame);
        if (index % 29 === 0) {
          await store.receive(frame);
          duplicates++;
        }
      }
      const before = canonicalJson(store.logicalRows());
      controls[device].fail = true;
      expect(() => store.reconcile()).toThrow("body-projection-failure");
      expect(canonicalJson(store.logicalRows())).toBe(before);
      controls[device].fail = false;
      receiverRollbacks++;
      reconcile(store, "after-receiver-failure");
    }
    middle.close();
    middle = await peer("b", undefined, controls[1], filenames[1]);
    reconcile(middle, "reopened");
    for (const frame of delayed) await right.receive(frame);
    reconcile(right, "delayed-frames");
    for (const frame of inputs) await reference.receive(frame);
    reconcile(reference, "full-reference");
    for (const store of [left, middle, right, reference]) {
      expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(reference.logicalRows()));
      for (const [index, document] of documents.entries()) {
        const text = read(
          store,
          document,
          BigInt((index % 3 === 2 ? 2 : 1) + (index % 4 === 0 ? 0 : 1) + (index % 4 === 1 ? 0 : 1))
        );
        expect(text.startsWith(`正文${index}`)).toBe(true);
        expect(text.includes("-A") && text.includes("-C")).toBe(true);
        expect(text).not.toContain("must-rollback");
        const title = store.driver.db
          .prepare("SELECT title FROM articles WHERE content_id=?")
          .pluck()
          .get(id(store, document));
        expect(title).toBe(
          index % 3 === 1 ? undefined : index % 3 === 2 ? `改名${index}` : `标题${index}`
        );
      }
    }
    for (const document of documents.slice(0, 8)) {
      const contentId = id(left, document);
      const cardId = database
        .prepare("SELECT id FROM cards WHERE content_id=?")
        .pluck()
        .get(contentId);
      if (typeof cardId === "number") CardTable.deleteCard(database, cardId);
      const articleId = database
        .prepare("SELECT id FROM articles WHERE content_id=?")
        .pluck()
        .get(contentId);
      if (typeof articleId === "number") ArticleTable.deleteArticleById(database, articleId);
      const todoIds = database
        .prepare(
          "SELECT id FROM todo_item WHERE description_content_id=? UNION SELECT todo_id FROM todo_note_link WHERE content_id=?"
        )
        .pluck()
        .all(contentId, contentId) as number[];
      for (const id of todoIds) removeTodo(database, id);
    }
    for (const store of [middle, right, reference]) await deliver(left, store);
    const all = [left, middle, right, reference];
    for (const store of all) {
      expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(reference.logicalRows()));
      expect(store.driver.db.prepare("SELECT count(*) FROM contents").pluck().get()).toBe(56n);
      expect(store.driver.db.prepare("SELECT count(*) FROM cards").pluck().get()).toBe(37n);
      expect(store.driver.db.prepare("SELECT count(*) FROM articles").pluck().get()).toBe(38n);
      expect(store.driver.db.prepare("SELECT count(*) FROM todo_item").pluck().get()).toBe(84n);
      expect(store.driver.db.prepare("SELECT count(*) FROM todo_note_link").pluck().get()).toBe(
        42n
      );
      expect(
        store.driver.db.prepare("SELECT count(*) FROM content_document_intents").pluck().get()
      ).toBe(0n);
      expect(store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
      expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
    }
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          status: "active",
          fullGoalComplete: false,
          devices: 3,
          fullReplayReference: true,
          initialDocuments: 64,
          finalDocuments: 56,
          finalCards: 37,
          finalArticles: 38,
          finalTodoItems: 84,
          finalTodoNoteLinks: 42,
          todoDescriptionAndLinkedNoteOwners: true,
          sourceRollbacks,
          receiverRollbacks,
          duplicates,
          delayedFrames: delayed.length,
          reopens: 1,
          eventsPerDevice: all.map(store => store.frames().length),
          scope:
            "Shared content lifetime and canonical titles in persistent SQLite, against a full-replay reference; actual Tau HTTP UI acceptance is a separate run.",
        },
        null,
        2
      )
    );
  },
  300000
);
