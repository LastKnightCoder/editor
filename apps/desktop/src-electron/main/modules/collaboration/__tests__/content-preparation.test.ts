// @vitest-environment node
import { cleanup, host, resetAfterEach } from "./manager-node-document.mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { dirname, join, resolve } from "node:path";
import { writeFileSync, createReadStream, mkdirSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import {
  NodeTree,
  readDocumentIdentity,
  readNodeDocument,
  contentProjectionsEqual,
} from "@tau/collaboration";
import type { Descendant } from "slate";
import { ContentDocumentTable } from "../../tables/content-document";
import { ContentDocumentStateTable } from "../../tables/content-document-state";
import { ContentDocumentIntents } from "../../tables/content-document-intents";
import ContentTable from "../../tables/content";
import { LibraryHistory } from "../../content-runtime/library-history";
import { ensureMainSchema } from "../../main-schema";
import ArticleTable from "../../tables/article";
import PluginDataTable from "../../tables/plugin-data";
import { unregisterContentSession } from "../content-sessions";
import { setup } from "./manager-node-document.helpers";
import { must } from "../../../test-support";
import { ReplicaDriver } from "../../database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { managedReplicaDatabase } from "../../database-replication/managed";
import { contentPublicationPolicy } from "../../database-replication/content-publication";
import type { TablePolicy } from "@tau/db-schema/replication";
import { nativeValue, sqlValue } from "@tau/db-schema/replication";
import { nodeDocumentReferenceReplicaCodec } from "@tau/collaboration/replication";

afterEach(resetAfterEach);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "真实旧库的内嵌项目引用在正文准备、删除和恢复中保留原来源及稳定身份",
  async () => {
    const filename = must(process.env.TAU_REPLICA_BUSINESS_SOURCE, "只读资料来源"),
      directory = resolve("../../output/replica-business/content-reference-business", randomUUID());
    mkdirSync(directory, { recursive: true });
    const hash = async () => {
      const digest = createHash("sha256");
      for await (const chunk of createReadStream(filename)) digest.update(chunk);
      return digest.digest("hex");
    };
    const originalHash = await hash(),
      source = new Database(filename, { readonly: true, fileMustExist: true });
    try {
      await source.backup(join(directory, "business.db"));
    } finally {
      source.close();
    }
    const f = await setup(),
      db = new Database(join(directory, "business.db"));
    host.databases.set("references", db);
    let restored = 0;
    try {
      ensureMainSchema(db);
      const records = db
        .prepare(
          "SELECT d.content_id,d.document_id,r.node_id,r.source_id,r.entity_kind,r.entity_id FROM content_entity_relations r JOIN content_documents d USING(document_id) ORDER BY d.content_id,r.node_id"
        )
        .all() as {
        content_id: number;
        document_id: string;
        node_id: string;
        source_id: string;
        entity_kind: string;
        entity_id: string;
      }[];
      expect(records.length).toBeGreaterThan(0);
      for (const id of new Set(records.map(record => record.content_id))) {
        const expected = records.filter(record => record.content_id === id),
          before = must(ContentDocumentTable.read(db, id), "真实正文");
        const result = await f.sessionRuntime.prepareContent({ db, name: "references" }, id);
        expect(result).toMatchObject({ status: "prepared", pending: false });
        const checkpoint = must(ContentDocumentStateTable.read(db, id), "已准备状态"),
          value = { kind: "values" as const, values: [sqlValue(checkpoint.state)] };
        const refs = nodeDocumentReferenceReplicaCodec.references?.(value) ?? [];
        for (const record of expected) {
          const ref = refs.find(reference => {
            const tuple: [string, { values: unknown[] }][] = JSON.parse(reference.target.key);
            const fields = new Map(tuple.map(([key, field]) => [key, field.values[0]]));
            return (
              JSON.stringify(fields.get("entity_id")) ===
                JSON.stringify(sqlValue(record.entity_id)) &&
              JSON.stringify(fields.get("entity_kind")) ===
                JSON.stringify(sqlValue(record.entity_kind))
            );
          });
          expect(ref).not.toBeUndefined();
          expect(
            db
              .prepare("SELECT 1 FROM entity_identities WHERE entity_kind=? AND entity_id=?")
              .get(record.entity_kind, record.entity_id)
          ).toEqual({ 1: 1 });
        }
        const bytes = nativeValue(nodeDocumentReferenceReplicaCodec.toSql(value)[0]);
        if (!(bytes instanceof Uint8Array)) throw new Error("正文存储类型未还原二进制");
        const doc = ContentDocumentStateTable.restore({
            hash: createHash("sha256").update(bytes).digest("hex"),
            state: bytes,
          }),
          tree = new NodeTree(doc);
        try {
          expect(contentProjectionsEqual(readNodeDocument(doc).content, before.content)).toBe(true);
          for (const record of expected) {
            expect(tree.properties(record.node_id).toJSON().entityRef).toEqual({
              sourceId: record.source_id,
              kind: record.entity_kind,
              entityId: record.entity_id,
            });
            const deletion = tree.removeNodes([record.node_id], "pressure");
            expect(
              nodeDocumentReferenceReplicaCodec.references?.({
                kind: "values",
                values: [sqlValue(ContentDocumentStateTable.capture(doc).state)],
              })
            ).toEqual(refs);
            if (!deletion) throw new Error("未产生删除标记");
            tree.restoreRemoval([record.node_id], deletion, "pressure");
            restored++;
          }
        } finally {
          tree.dispose();
          doc.destroy();
        }
      }
      expect(await hash()).toBe(originalHash);
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            status: "passed",
            documents: new Set(records.map(record => record.content_id)).size,
            retainedReferences: records.length,
            removedAndRestored: restored,
            sourceUnchanged: true,
            fullObjectiveComplete: false,
          },
          null,
          2
        )
      );
    } finally {
      for (const session of f.localSessions.values())
        if (session.info.source?.databaseName === "references") {
          unregisterContentSession(session);
          session.awareness.destroy();
          session.doc.destroy();
          f.localSessions.delete(session.info.id);
        }
      host.databases.delete("references");
      db.close();
    }
  },
  120000
);

type Fixture = Awaited<ReturnType<typeof setup>>;
const binding = (f: Fixture) => ({ db: f.db, name: "library" });
function addColdContent(f: Fixture, id: number) {
  const before = must(ContentDocumentTable.read(f.db, 7), "初始正文");
  f.db
    .prepare(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(?,1,1,'[]',0,1)"
    )
    .run(id);
  ContentDocumentTable.commit(
    f.db,
    id,
    { ...before, documentId: `cold-${id}` },
    { installDocument: true, count: 2 }
  );
  f.db
    .prepare(
      "INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(?,'原有标题',1,1,?)"
    )
    .run(id, id);
}
function stored(f: Fixture, id: number) {
  const doc = ContentDocumentStateTable.restore(
    must(ContentDocumentStateTable.read(f.db, id), "主库检查点")
  );
  cleanup.push(() => doc.destroy());
  return doc;
}
function body(f: Fixture, id: number) {
  return readNodeDocument(stored(f, id))
    .content[0].children?.map(node => node.text)
    .join("");
}

async function publicationReplica(raw: Database.Database) {
  const driver = new ReplicaDriver({}, raw);
  const facts = new Set([
    "contents",
    "articles",
    "content_documents",
    "content_document_states",
    "content_contract_definitions",
  ]);
  const policies: Record<string, TablePolicy> = Object.fromEntries(
    readReplicationCatalog(raw).map(table => [
      table.name,
      facts.has(table.name)
        ? {
            triggerRoles: Object.fromEntries(
              table.triggers.map(trigger => [trigger.name, "fact" as const])
            ),
          }
        : { scope: "local" as const },
    ])
  );
  policies.contents = {
    ...policies.contents,
    columnScopes: { content: "projection", count: "projection", ref_count: "projection" },
  };
  policies.articles = {
    ...policies.articles,
    references: [{ columns: ["content_id"], targetTable: "contents", targetColumns: ["id"] }],
  };
  policies.content_documents = { ...policies.content_documents, identity: "natural" };
  policies.content_document_states = { ...policies.content_document_states, identity: "natural" };
  return ReplicaStore.open(
    driver,
    { source: "isolated-business", epoch: "initial", actor: "business-publication" },
    policies,
    undefined,
    undefined,
    {},
    { publicationPolicy: contentPublicationPolicy }
  );
}

describe("正文后台准备", () => {
  it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
    "实际资料只读备份经冷写、正文准备与自动发布队列保留内容和等待边界",
    async () => {
      const sourceFile = must(process.env.TAU_REPLICA_BUSINESS_SOURCE, "只读资料来源"),
        directory = resolve(
          "../../output/replica-business/publication-queue-business",
          randomUUID()
        );
      mkdirSync(directory, { recursive: true });
      const digest = async () => {
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(sourceFile)) hash.update(chunk);
        return hash.digest("hex");
      };
      const beforeHash = await digest(),
        original = new Database(sourceFile, { readonly: true, fileMustExist: true });
      try {
        await original.backup(join(directory, "data.db"));
      } finally {
        original.close();
      }
      const f = await setup(),
        raw = new Database(join(directory, "data.db"));
      ensureMainSchema(raw);
      const candidates = raw
        .prepare(`SELECT c.id FROM content_snapshots c
      JOIN content_documents d ON d.content_id=c.id LEFT JOIN content_document_states s ON s.content_id=c.id
      WHERE s.content_id IS NULL AND d.state_established=0 AND d.format_version IN(4,5)
        AND NOT EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=c.id)
        AND json_valid(c.content) AND json_extract(c.content,'$[0].type')='paragraph'
        AND length(json_extract(c.content,'$[0].children[0].text'))>0 ORDER BY c.id LIMIT 3`)
        .all() as { id: number }[];
      expect(candidates.length).toBeGreaterThan(0);
      for (const { id } of candidates)
        ArticleTable.buildArticleFromContent(raw, id, "自动发布验证");
      const store = await publicationReplica(raw),
        db = managedReplicaDatabase(store),
        name = "actual-publication";
      host.databases.set(name, db);
      cleanup.push(() => {
        for (const session of [...f.localSessions.values()]) {
          if (session.info.source?.databaseName !== name) continue;
          unregisterContentSession(session);
          session.awareness.destroy();
          session.doc.destroy();
          f.localSessions.delete(session.info.id);
        }
        host.databases.delete(name);
        if (raw.open) store.close();
      });
      const expected = new Map<number, { content: unknown[]; title: string }>();
      for (const { id } of candidates) {
        const originalContent = must(ContentDocumentTable.read(db, id), "实际正文来源"),
          content = structuredClone(originalContent.content),
          leaf = must(content[0].children?.[0], "实际段落文本");
        leaf.text = `[automatic-publication]${String(leaf.text ?? "")}`;
        ContentTable.updateContent(db, id, {
          expectedRevision: originalContent.revision,
          contracts: originalContent.contracts,
          content: content as Descendant[],
        });
        const title = `自动发布验证-${id}`;
        db.prepare("UPDATE articles SET title=? WHERE content_id=?").run(title, id);
        expected.set(id, { content, title });
      }
      expect(store.frames()).toEqual([]);
      for (const { id } of candidates) {
        const result = await f.sessionRuntime.prepareContent({ db, name }, id);
        expect(result).toMatchObject({ status: "prepared", pending: false });
        const doc = ContentDocumentStateTable.restore(
            must(ContentDocumentStateTable.read(db, id), "实际资料检查点")
          ),
          model = must(expected.get(id), "实际业务期望");
        try {
          expect(contentProjectionsEqual(readNodeDocument(doc).content, model.content)).toBe(true);
          expect(doc.getText("title").toString()).toBe(model.title);
        } finally {
          doc.destroy();
        }
      }
      for (let pass = 0; pass < 8; pass++) store.flushPublications();
      expect(raw.prepare("SELECT event_id,detail FROM replica_publication_pending").all()).toEqual(
        []
      );
      expect(store.frames().length).toBeGreaterThan(0);
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(await digest()).toBe(beforeHash);
      const summary = {
        documents: candidates.length,
        coldBodyWrites: candidates.length,
        coldTitleWrites: candidates.length,
        publicationGroups: store.publications().length,
        sourceChecksumUnchanged: true,
        scope:
          "real Tau cold writes and headless preparation on user-backup copy; limited content fact profile, no network or full library activation",
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
      writeFileSync(
        "../../output/replica-business/publication-queue-business-latest.json",
        JSON.stringify({ directory, ...summary }, null, 2)
      );
    },
    180000
  );
  it("实际正文冷写经受管连接自动等待，后台准备同事务安装状态后才封存相关事件", async () => {
    const f = await setup();
    addColdContent(f, 8);
    const path = join(dirname(f.db.name), "publication.db");
    await f.db.backup(path);
    const raw = new Database(path),
      store = await publicationReplica(raw);
    const db = managedReplicaDatabase(store);
    host.databases.set("publication", db);
    cleanup.push(() => {
      for (const session of f.localSessions.values()) {
        if (session.info.source?.databaseName !== "publication") continue;
        unregisterContentSession(session);
        session.awareness.destroy();
        session.doc.destroy();
        f.localSessions.delete(session.info.id);
      }
      host.databases.delete("publication");
      if (raw.open) store.close();
    });
    const original = must(ContentDocumentTable.read(db, 8), "原始正文");
    ContentTable.updateContent(db, 8, {
      expectedRevision: original.revision,
      contracts: original.contracts,
      content: [
        {
          ...original.content[0],
          type: "paragraph",
          children: [{ type: "formatted", text: "实际等待发布的正文" }],
        },
      ],
    });
    db.prepare("UPDATE articles SET title='实际等待发布的标题' WHERE id=8").run();
    expect(ContentDocumentIntents.read(db, 8).length).toBeGreaterThan(0);
    expect(store.frames()).toEqual([]);
    const pending = raw
      .prepare("SELECT event_id FROM replica_publication_pending ORDER BY event_id")
      .pluck()
      .all();
    expect(pending.length).toBeGreaterThan(0);
    const scope = raw
      .prepare("SELECT link_key FROM replica_publication_links WHERE kind='scope' LIMIT 1")
      .pluck()
      .get();
    if (typeof scope !== "string") throw new Error("实际正文准备范围丢失");
    expect(contentPublicationPolicy(raw).receivable?.(scope)).toBe(false);
    const result = await f.sessionRuntime.prepareContent({ db, name: "publication" }, 8);
    expect(result).toMatchObject({ status: "prepared", pending: false });
    expect(ContentDocumentIntents.read(db, 8)).toEqual([]);
    expect(contentPublicationPolicy(raw).receivable?.(scope)).toBe(true);
    expect(raw.prepare("SELECT event_id,detail FROM replica_publication_pending").all()).toEqual(
      []
    );
    const groups = store.publications();
    expect(groups.some(group => pending.every(id => group.events.includes(String(id))))).toBe(true);
    expect(store.frames().length).toBeGreaterThan(0);
    const doc = ContentDocumentStateTable.restore(
      must(ContentDocumentStateTable.read(db, 8), "已物化状态")
    );
    try {
      expect(doc.getText("title").toString()).toBe("实际等待发布的标题");
      expect(readNodeDocument(doc).content[0].children?.[0].text).toBe("实际等待发布的正文");
    } finally {
      doc.destroy();
    }
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });
  it("原生标量写入没有页面通知时，自动保存仍从持久队列发现并转换", async () => {
    const f = await setup();
    addColdContent(f, 8);
    f.db.exec("UPDATE articles SET title='关闭页面时改名' WHERE id=8");
    expect(ContentDocumentStateTable.read(f.db, 8)).toBeUndefined();
    vi.useFakeTimers();
    f.sessionRuntime.startAutoFlush();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(ContentDocumentIntents.read(f.db, 8)).toEqual([]));
    expect(stored(f, 8).getText("title").toString()).toBe("关闭页面时改名");
    expect(f.sessionRuntime.views.size).toBe(0);
  });

  it("未打开的首次后台修改保存原基线与逐次历史，不需要页面或视图", async () => {
    const f = await setup();
    addColdContent(f, 8);
    const snapshot = must(ContentDocumentTable.read(f.db, 8), "原始正文");
    ContentTable.updateContent(f.db, 8, {
      expectedRevision: snapshot.revision,
      contracts: snapshot.contracts,
      content: [
        {
          ...snapshot.content[0],
          type: "paragraph",
          children: [{ type: "formatted", text: "后台正文" }],
        },
      ],
    });
    f.db.exec("UPDATE articles SET title='后台标题' WHERE id=8");
    const intents = ContentDocumentIntents.read(f.db, 8);
    expect(intents.map(intent => intent.kind)).toEqual(["initial", "snapshot", "title"]);
    const peerPath = join(dirname(f.db.name), "peer.db");
    await f.db.backup(peerPath);
    const peer = new Database(peerPath);
    host.databases.set("peer", peer);
    cleanup.push(() => {
      peer.close();
    });
    vi.useFakeTimers();
    const result = await f.sessionRuntime.prepareContent(binding(f), 8);
    const peerResult = await f.sessionRuntime.prepareContent({ db: peer, name: "peer" }, 8);
    expect(result).toMatchObject({ status: "prepared", documentId: "cold-8", pending: false });
    expect(peerResult).toEqual(result);
    expect(ContentDocumentStateTable.read(peer, 8)).toEqual(
      ContentDocumentStateTable.read(f.db, 8)
    );
    const archived =
      "SELECT version_key,json_extract(previous_id,'$[1]') AS previous_key,json_extract(target_id,'$[1]') AS target_key,checkpoint,metadata,state FROM content_history_versions WHERE document_id='cold-8' ORDER BY sequence";
    expect(peer.prepare(archived).all()).toEqual(f.db.prepare(archived).all());
    expect(body(f, 8)).toBe("后台正文");
    expect(stored(f, 8).getText("title").toString()).toBe("后台标题");
    expect(ContentDocumentIntents.read(f.db, 8)).toEqual([]);
    expect(f.sessionRuntime.views.size).toBe(0);
    const session = must(f.sessionRuntime.findContent("library", 8), "无视图会话");
    const identity = readDocumentIdentity(session.doc);
    await vi.advanceTimersByTimeAsync(250);
    expect(f.sessionRuntime.findContent("library", 8)).toBeUndefined();
    expect(readDocumentIdentity(stored(f, 8))).toEqual(identity);
    expect(body(f, 8)).toBe("后台正文");
    expect(
      f.db.prepare("SELECT 1 FROM content_history_versions WHERE document_id='cold-8'").get()
    ).not.toBeUndefined();
  });

  it("已有编辑会话原位保存，捕获之后的新输入留给下一轮", async () => {
    const f = await setup(),
      session = must(f.localSessions.get(f.localId), "正在编辑的会话"),
      tree = new NodeTree(session.doc);
    cleanup.push(() => tree.dispose());
    await f.local.project(session);
    const entered = Promise.withResolvers<void>(),
      resume = Promise.withResolvers<void>(),
      localize = f.localAssets.localizeDocument.bind(f.localAssets);
    vi.spyOn(f.localAssets, "localizeDocument").mockImplementationOnce(async (...args) => {
      entered.resolve();
      await resume.promise;
      return localize(...args);
    });
    tree.insertText("paragraph", 0, "本轮", {});
    const pending = f.sessionRuntime.prepareContent(binding(f), 7);
    await entered.promise;
    tree.insertText("paragraph", 0, "晚到", {});
    resume.resolve();
    expect(await pending).toMatchObject({ status: "prepared", pending: true });
    expect(body(f, 7)).toBe("本轮正文");
    expect(readNodeDocument(session.doc).content[0].children?.[0].text).toBe("晚到本轮正文");
    expect(f.sessionRuntime.findContent("library", 7)).toBe(session);
    expect(session.info.frozen).toBe(false);
    expect(await f.sessionRuntime.prepareContent(binding(f), 7)).toMatchObject({
      status: "prepared",
      pending: false,
    });
    expect(body(f, 7)).toBe("晚到本轮正文");
  });

  it("坏检查点隔离到对应正文，分页继续准备其他正文且不遗漏早先失败项的重试", async () => {
    const f = await setup();
    addColdContent(f, 8);
    f.db.exec("UPDATE content_document_states SET state_hash='damaged' WHERE content_id=7");
    const first = await f.sessionRuntime.prepareContentPage(binding(f), { limit: 1 });
    expect(first).toMatchObject({
      after: 7,
      hasMore: true,
      results: [{ contentId: 7, status: "failed" }],
    });
    const second = await f.sessionRuntime.prepareContentPage(binding(f), {
      after: first.after,
      limit: 1,
    });
    expect(second).toMatchObject({
      after: 8,
      hasMore: false,
      results: [{ contentId: 8, status: "prepared" }],
    });
    expect(body(f, 8)).toBe("正文");
    expect(
      (await f.sessionRuntime.prepareContentPage(binding(f), { limit: 1 })).results[0]
    ).toMatchObject({ contentId: 7, status: "failed" });
    expect(
      f.db
        .prepare("SELECT state_hash FROM content_document_states WHERE content_id=7")
        .pluck()
        .get()
    ).toBe("damaged");
  });

  it("资料库切换使在途准备失败，旧连接不接收迟到的正文候选", async () => {
    const f = await setup(),
      session = must(f.localSessions.get(f.localId), "原会话"),
      before = must(ContentDocumentStateTable.read(f.db, 7), "原检查点"),
      tree = new NodeTree(session.doc),
      localize = f.localAssets.localizeDocument.bind(f.localAssets);
    cleanup.push(() => tree.dispose());
    vi.spyOn(f.localAssets, "localizeDocument").mockImplementationOnce(async (...args) => {
      host.databases.delete("library");
      return localize(...args);
    });
    tree.insertText("paragraph", 0, "未提交", {});
    await expect(f.sessionRuntime.prepareContent(binding(f), 7)).rejects.toThrow();
    expect(ContentDocumentStateTable.read(f.db, 7)).toEqual(before);
    expect(readNodeDocument(session.doc).content[0].children?.[0].text).toBe("未提交正文");
    expect(session.projectionDirty).toBe(true);
  });

  it("冻结与业务事务中不启动后台保存", async () => {
    const f = await setup(),
      session = must(f.localSessions.get(f.localId), "原会话"),
      before = must(ContentDocumentStateTable.read(f.db, 7), "原检查点");
    session.info.frozen = true;
    expect(await f.sessionRuntime.prepareContent(binding(f), 7)).toEqual({
      status: "pending",
      contentId: 7,
    });
    expect(ContentDocumentStateTable.read(f.db, 7)).toEqual(before);
    f.db.exec("BEGIN");
    try {
      await expect(f.sessionRuntime.prepareContent(binding(f), 7)).rejects.toThrow();
      await expect(f.sessionRuntime.prepareContentPage(binding(f))).rejects.toThrow();
    } finally {
      f.db.exec("ROLLBACK");
    }
  });

  it("旧会话与当前正文生命期不符时，不先消费新关联的标题意图", async () => {
    const f = await setup(),
      before = must(ContentDocumentStateTable.read(f.db, 7), "原检查点");
    f.db.exec(
      "INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7); UPDATE contents SET create_time=2 WHERE id=7; UPDATE articles SET title='新关联标题' WHERE id=1"
    );
    const intents = ContentDocumentIntents.read(f.db, 7);
    expect(intents.length).toBeGreaterThan(0);
    await expect(f.sessionRuntime.prepareContent(binding(f), 7)).rejects.toThrow();
    expect(ContentDocumentStateTable.read(f.db, 7)).toEqual(before);
    expect(ContentDocumentIntents.read(f.db, 7)).toEqual(intents);
  });

  it("运行时关闭取消在途准备，保留关闭前检查点和本机输入", async () => {
    const f = await setup(),
      session = must(f.localSessions.get(f.localId), "原会话"),
      before = must(ContentDocumentStateTable.read(f.db, 7), "原检查点"),
      tree = new NodeTree(session.doc),
      localize = f.localAssets.localizeDocument.bind(f.localAssets);
    cleanup.push(() => tree.dispose());
    vi.spyOn(f.localAssets, "localizeDocument").mockImplementationOnce(async (...args) => {
      f.sessionRuntime.shutdown();
      return localize(...args);
    });
    tree.insertText("paragraph", 0, "关闭时输入", {});
    await expect(f.sessionRuntime.prepareContent(binding(f), 7)).rejects.toThrow();
    expect(ContentDocumentStateTable.read(f.db, 7)).toEqual(before);
    expect(readNodeDocument(session.doc).content[0].children?.[0].text).toBe("关闭时输入正文");
  });

  it("后台临时会话在运行时关闭后保留缓存，不再触发延迟写回", async () => {
    const f = await setup();
    addColdContent(f, 8);
    vi.useFakeTimers();
    const localize = f.localAssets.localizeDocument.bind(f.localAssets);
    vi.spyOn(f.localAssets, "localizeDocument").mockImplementationOnce(async (...args) => {
      f.sessionRuntime.shutdown();
      return localize(...args);
    });
    await expect(f.sessionRuntime.prepareContent(binding(f), 8)).rejects.toThrow();
    const session = must(f.sessionRuntime.findContent("library", 8), "关闭前的会话");
    const cached = f.localStore.db
      .prepare("SELECT * FROM sessions WHERE id=?")
      .get(session.info.id);
    await vi.advanceTimersByTimeAsync(300);
    expect(f.sessionRuntime.findContent("library", 8)).toBe(session);
    expect(
      f.localStore.db.prepare("SELECT * FROM sessions WHERE id=?").get(session.info.id)
    ).toEqual(cached);
  });
});

it.runIf(process.env.TAU_CONTENT_STRESS === "1")(
  "正文后台准备压力：多文档连续冷写、回滚、失败隔离与独立转换逐版一致",
  async () => {
    const started = performance.now(),
      f = await setup(),
      ids = Array.from({ length: 32 }, (_, index) => index + 8),
      expected = new Map<string, { text: string; title: string }>();
    f.db.pragma("foreign_keys=ON");
    let rollbacks = 0;
    for (const id of ids) {
      addColdContent(f, id);
      let title = "原有标题";
      for (let round = 0; round < 8; round++) {
        const before = must(ContentDocumentTable.read(f.db, id), "冷写基准"),
          text = `正文 ${id} 第 ${round} 轮`;
        const write = (value: string) =>
          ContentTable.updateContent(f.db, id, {
            expectedRevision: before.revision,
            contracts: before.contracts,
            content: [
              {
                ...before.content[0],
                type: "paragraph",
                children: [{ type: "formatted", text: value }],
              },
            ],
          });
        if ((id + round) % 11 === 0) {
          const pending = ContentDocumentIntents.read(f.db, id);
          expect(() =>
            f.db.transaction(() => {
              write("不应留下的回滚正文");
              f.db.prepare("UPDATE articles SET title='不应留下的回滚标题' WHERE id=?").run(id);
              throw new Error("模拟回滚");
            })()
          ).toThrow("模拟回滚");
          expect(ContentDocumentTable.read(f.db, id)).toEqual(before);
          expect(ContentDocumentIntents.read(f.db, id)).toEqual(pending);
          rollbacks++;
        }
        write(text);
        expected.set(`op:content-intent:${ContentDocumentIntents.watermark(f.db, id)}`, {
          text,
          title,
        });
        title = `标题 ${id} 第 ${round} 轮`;
        f.db.prepare("UPDATE articles SET title=? WHERE id=?").run(title, id);
        expected.set(`op:content-intent:${ContentDocumentIntents.watermark(f.db, id)}`, {
          text,
          title,
        });
      }
      expect(ContentDocumentStateTable.read(f.db, id)).toBeUndefined();
    }
    expect(rollbacks).toBeGreaterThan(0);
    const peerPath = join(dirname(f.db.name), "preparation-peer.db");
    await f.db.backup(peerPath);
    const peer = new Database(peerPath);
    peer.pragma("foreign_keys=ON");
    host.databases.set("peer", peer);
    cleanup.push(() => {
      peer.close();
    });
    const pending = ContentDocumentIntents.read(f.db, 13);
    f.db.exec(
      "CREATE TRIGGER fail_background_checkpoint BEFORE INSERT ON content_document_states WHEN NEW.content_id=13 BEGIN SELECT RAISE(ABORT,'checkpoint unavailable'); END"
    );
    const prepareAll = async (db: Database.Database, name: string) => {
      const results = [];
      let after = 0;
      for (;;) {
        const page = await f.sessionRuntime.prepareContentPage({ db, name }, { after, limit: 5 });
        results.push(...page.results);
        if (!page.hasMore) return results;
        expect(page.after).toBeGreaterThan(after);
        after = page.after;
      }
    };
    const first = await prepareAll(f.db, "library");
    expect(
      first.filter(result => result.status === "failed").map(result => result.contentId)
    ).toEqual([13]);
    expect(ContentDocumentIntents.read(f.db, 13)).toEqual(pending);
    expect(ContentDocumentStateTable.read(f.db, 13)).toBeUndefined();
    expect(body(f, 39)).toBe("正文 39 第 7 轮");
    f.db.exec("DROP TRIGGER fail_background_checkpoint");
    expect((await f.sessionRuntime.preparePendingContent())?.results).toMatchObject([
      { contentId: 13, status: "prepared" },
    ]);
    expect((await prepareAll(peer, "peer")).every(result => result.status === "prepared")).toBe(
      true
    );
    const history = new LibraryHistory(f.db);
    let replayed = 0;
    const archiveSql =
      "SELECT sequence,version_key,json_extract(previous_id,'$[1]') AS previous_key,json_extract(target_id,'$[1]') AS target_key,checkpoint,metadata,state FROM content_history_versions WHERE document_id=? ORDER BY sequence";
    for (const id of ids) {
      const documentId = `cold-${id}`,
        checkpoint = must(ContentDocumentStateTable.read(f.db, id), "最终检查点"),
        rows = f.db.prepare(archiveSql).all(documentId) as {
          sequence: number;
          version_key: string;
        }[];
      expect(rows.length).toBeGreaterThan(1);
      expect(ContentDocumentStateTable.read(peer, id)).toEqual(checkpoint);
      expect(peer.prepare(archiveSql).all(documentId)).toEqual(rows);
      expect(ContentDocumentIntents.read(f.db, id)).toEqual([]);
      expect(ContentDocumentIntents.read(peer, id)).toEqual([]);
      for (const row of rows) {
        if (row.version_key.startsWith("base:")) continue;
        const model = expected.get(row.version_key);
        expect(model).not.toBeUndefined();
        const doc = history.replay(documentId, row.sequence);
        try {
          expect(
            readNodeDocument(doc)
              .content[0].children?.map(node => node.text)
              .join("")
          ).toBe(model?.text);
          expect(doc.getText("title").toString()).toBe(model?.title);
        } finally {
          doc.destroy();
        }
        replayed++;
      }
      const repeated = await f.sessionRuntime.prepareContent(binding(f), id);
      expect(repeated).toMatchObject({
        status: "prepared",
        stateHash: checkpoint.hash,
        pending: false,
      });
      expect(f.db.prepare(archiveSql).all(documentId)).toEqual(rows);
    }
    expect(replayed).toBe(expected.size);
    for (const db of [f.db, peer]) {
      expect(db.pragma("quick_check", { simple: true })).toBe("ok");
      expect(db.pragma("foreign_key_check")).toEqual([]);
    }
    writeFileSync(
      "../../output/replica-business/headless-content-pressure-summary.json",
      JSON.stringify(
        {
          documents: ids.length,
          coldChanges: expected.size,
          rollbacks,
          replayed,
          independentDatabaseCopies: 2,
          isolatedCheckpointFailures: 1,
          elapsedMs: performance.now() - started,
          fullObjectiveComplete: false,
        },
        null,
        2
      )
    );
  },
  120000
);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "真实资料隔离副本的关闭正文通过业务冷写和后台队列保留完整内容与标题",
  async () => {
    const filename = must(process.env.TAU_REPLICA_BUSINESS_SOURCE, "只读业务资料来源");
    const digest = async () => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(filename)) hash.update(chunk);
      return hash.digest("hex");
    };
    const sourceHash = await digest(),
      source = new Database(filename, { readonly: true, fileMustExist: true }),
      directory = resolve("../../output/replica-business/headless-content", randomUUID());
    mkdirSync(directory, { recursive: true });
    try {
      await source.backup(join(directory, "business.db"));
    } finally {
      source.close();
    }
    const f = await setup(),
      db = new Database(join(directory, "business.db"));
    host.databases.set("business", db);
    try {
      ensureMainSchema(db);
      const candidates = db
        .prepare(`SELECT c.id FROM content_snapshots c
        JOIN content_documents d ON d.content_id=c.id
        LEFT JOIN content_document_states s ON s.content_id=c.id
        LEFT JOIN collaboration_bindings b ON b.content_id=c.id
        WHERE b.content_id IS NULL AND s.content_id IS NULL AND d.state_established=0
          AND d.format_version IN(4,5) AND json_valid(c.content)
          AND json_extract(c.content,'$[0].type')='paragraph'
          AND length(json_extract(c.content,'$[0].children[0].text'))>0
        ORDER BY c.id LIMIT 6`)
        .all() as { id: number }[];
      expect(candidates.length).toBeGreaterThan(0);
      const models = new Map<number, { body: unknown[]; title: string }>();
      for (const { id } of candidates) {
        const article = ArticleTable.buildArticleFromContent(db, id, "后台隔离验证"),
          scope = { databaseName: "business", entity: "article" as const, id: article.id };
        for (let round = 0; round < 4; round++) {
          const before = must(ContentDocumentTable.read(db, id), "实际冷写基准"),
            content = structuredClone(before.content),
            leaf = must(content[0].children?.[0], "实际首个文本");
          leaf.text = `${leaf.text}[tau-background-${round}]`;
          ContentTable.updateContent(db, id, {
            content: content as Descendant[],
            contracts: before.contracts,
            expectedRevision: before.revision,
          });
          const current = must(PluginDataTable.get(db, scope), "实际文章元数据"),
            title = `后台隔离验证第 ${round} 轮`;
          PluginDataTable.update(db, {
            ...scope,
            pluginId: "replication-evaluation",
            expectedRevision: current.revision,
            patch: { title },
          });
          models.set(id, { body: content, title });
        }
        expect(ContentDocumentStateTable.read(db, id)).toBeUndefined();
        expect(ContentDocumentIntents.initial(db, id)?.initial.kind).toBe("initial");
      }
      for (let pass = 0; pass < 8; pass++) {
        await f.sessionRuntime.preparePendingContent();
        if (candidates.every(({ id }) => !ContentDocumentIntents.watermark(db, id))) break;
      }
      for (const { id } of candidates) {
        expect(ContentDocumentIntents.read(db, id)).toEqual([]);
        const checkpoint = must(ContentDocumentStateTable.read(db, id), "实际后台检查点"),
          doc = ContentDocumentStateTable.restore(checkpoint),
          model = must(models.get(id), "独立业务模型");
        try {
          expect(contentProjectionsEqual(readNodeDocument(doc).content, model.body)).toBe(true);
          expect(doc.getText("title").toString()).toBe(model.title);
        } finally {
          doc.destroy();
        }
      }
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(await digest()).toBe(sourceHash);
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            status: "passed",
            documents: candidates.length,
            coldBodyWrites: candidates.length * 4,
            coldMetadataWrites: candidates.length * 4,
            sourceUnchanged: true,
            scope:
              "desktop production cold-write and headless preparation; no production replication activation",
            fullObjectiveComplete: false,
          },
          null,
          2
        )
      );
    } finally {
      for (const session of f.localSessions.values()) {
        if (session.info.source?.databaseName !== "business") continue;
        unregisterContentSession(session);
        session.awareness.destroy();
        session.doc.destroy();
        f.localSessions.delete(session.info.id);
      }
      host.databases.delete("business");
      db.close();
    }
  },
  120000
);
