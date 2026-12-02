// @vitest-environment node
import Database from "better-sqlite3";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { NodeTree, readNodeDocument } from "@tau/collaboration";
import { Device, plain, required, seedLibrary, type Seed } from "./fixture";
import { importCard, type CardPacket } from "./card-import";
import CardTable from "../../main/modules/tables/card";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import { ContentIdentityTable } from "../../main/modules/tables/content-identity";
import { assertContentNodes } from "@tau/plugins/content-input";

const host = vi.hoisted(() => ({ databases: new Map<string, Database.Database>(), directory: "" }));
vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
  app: { getPath: () => host.directory, on: vi.fn(), off: vi.fn() },
}));
vi.mock("../../main/modules/database", () => ({
  default: {
    databases: host.databases,
    getDatabase: (name: string) => host.databases.get(name),
  },
}));
vi.mock("../../main/modules/video-note-index-queue", () => ({
  default: { enqueueTask: vi.fn(), cleanupVideoNoteArtifacts: vi.fn() },
}));
vi.mock("../../main/utils/PathUtil", () => ({ default: { getAppDir: () => host.directory } }));

const artifacts = resolve(process.cwd(), "../../output/tau-auto-sync-spike");
const observations: { name: string; outcome: "verified" | "observed-gap"; evidence: unknown }[] =
  [];
const devices: Device[] = [];
const seeds: Seed[] = [];
const observe = (name: string, outcome: "verified" | "observed-gap", evidence: unknown) =>
  observations.push({ name, outcome, evidence });
afterAll(() => {
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(
    join(artifacts, "results.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), observations }, null, 2)
  );
});
afterEach(() => {
  for (const device of devices.splice(0).reverse()) device.close();
  for (const seed of seeds.splice(0)) rmSync(seed.root, { recursive: true, force: true });
  host.databases.clear();
});
async function fixture() {
  const seed = await seedLibrary();
  seeds.push(seed);
  host.directory = seed.root;
  const a = Device.clone(seed, "a", host.databases);
  const b = Device.clone(seed, "b", host.databases);
  devices.push(a, b);
  return { seed, a, b };
}
function restart(device: Device, dropJournal = false) {
  const reopened = device.reopen(dropJournal);
  devices.push(reopened);
  return reopened;
}
function newCard(device: Device, text: string) {
  const paragraph = Object.entries(device.seed.contracts).find(
    ([, contract]) => contract.type === "paragraph"
  );
  const [contract] = required(paragraph);
  const content = [
    {
      type: "paragraph" as const,
      collabId: "incoming-node",
      tauContract: contract,
      children: [{ type: "formatted" as const, text }],
    },
  ];
  return CardTable.createCard(device.db, {
    content,
    contracts: device.seed.contracts,
    tags: [],
    isTop: false,
    count: 0,
  });
}
function packet(device: Device, id: number): CardPacket {
  const card = required(CardTable.getCardById(device.db, id));
  return {
    sourceId: required(ContentIdentityTable.library(device.db)).sourceId,
    entityId: ContentIdentityTable.reference(device.db, "card", card.id).entityId,
    document: required(ContentDocumentTable.read(device.db, card.contentId)),
    tags: card.tags,
  };
}

describe("当前宿主边界的可重复观察", () => {
  it("相同资料库副本经当前 open 打开后不能直接接纳另一设备的正文状态", async () => {
    const { a, b } = await fixture();
    const left = await a.nativeOpen(),
      right = await b.nativeOpen();
    const before = readNodeDocument(right.doc);
    await a.edit(left, tree => tree.insertText(a.seed.blocks[0], 0, "电脑", "spike"));
    await a.runtime.project(left);
    await expect(b.receive(right, Y.encodeStateAsUpdate(left.doc))).rejects.toMatchObject({
      code: "BASELINE_CONFLICT",
    });
    expect(readNodeDocument(right.doc)).toEqual(before);
    observe("native-open", "observed-gap", {
      sessionIdsDiffer: left.info.id !== right.info.id,
      baselinesDiffer:
        left.doc.getMap("meta").get("baselineId") !== right.doc.getMap("meta").get("baselineId"),
      stableDocumentMatches:
        left.info.source?.contentDocumentId === right.info.source?.contentDocumentId,
    });
  });
  it("当前 open 在只剩主库时重建基线，之前的增量不能原样继续接纳", async () => {
    const { a } = await fixture();
    const first = await a.nativeOpen();
    await a.edit(first, tree => tree.insertText(a.seed.blocks[0], 0, "保存", "spike"));
    await a.runtime.project(first);
    const oldState = Y.encodeStateAsUpdate(first.doc),
      oldBaseline = first.doc.getMap("meta").get("baselineId");
    const reopened = restart(a, true),
      second = await reopened.nativeOpen();
    expect(plain(second.doc)).toContain("保存原文。");
    await expect(reopened.receive(second, oldState)).rejects.toMatchObject({
      code: "BASELINE_CONFLICT",
    });
    observe("cacheless-native-reopen", "observed-gap", {
      visibleTextPreserved: true,
      baselineChanged: oldBaseline !== second.doc.getMap("meta").get("baselineId"),
    });
  });
  it("普通创建生成独立身份，不能直接充当保留远端身份的导入", async () => {
    const { a, b } = await fixture();
    const original = newCard(a, "新建正文");
    const incoming = packet(a, original.id);
    const nodes = incoming.document.content;
    assertContentNodes(nodes);
    const copied = CardTable.createCard(b.db, {
      content: nodes,
      contracts: incoming.document.contracts,
      count: 0,
      tags: [],
      isTop: false,
    });
    const copy = required(ContentDocumentTable.read(b.db, copied.contentId));
    expect(copy.documentId).not.toBe(incoming.document.documentId);
    expect(copy.content[0].collabId).not.toBe(incoming.document.content[0].collabId);
    const identities = b.db
      .prepare(
        "SELECT entity_id FROM entity_identities WHERE entity_kind='card' AND local_id=? AND retired_at IS NULL"
      )
      .all(copied.id);
    observe("ordinary-create-is-copy", "observed-gap", {
      documentIdentityChanged: true,
      nodeIdentityChanged: true,
      cardIdentityExistsBeforeReference: identities.length > 0,
    });
  });
});

describe("最小稳定身份接线与真实正文持久化", () => {
  it("共同二进制状态经过真实日志、主库、缓存清理和再次编辑后收敛", async () => {
    const { seed, a, b } = await fixture();
    let left = a.canonicalOpen(),
      right = b.canonicalOpen();
    await a.edit(left, tree => tree.insertText(seed.blocks[0], 0, "电脑", "spike"));
    await b.edit(right, tree => tree.insertText(seed.blocks[1], 0, "手机", "spike"));
    const leftState = await a.checkpoint(left),
      rightState = await b.checkpoint(right);
    await a.receive(left, rightState);
    await b.receive(right, leftState);
    await a.receive(left, rightState);
    await a.checkpoint(left);
    await b.checkpoint(right);
    expect(readNodeDocument(left.doc)).toEqual(readNodeDocument(right.doc));
    expect(plain(left.doc)).toBe("电脑原文。\n手机尾段。\n");
    const a2 = restart(a, true),
      b2 = restart(b, true);
    left = a2.canonicalOpen();
    right = b2.canonicalOpen();
    const vector = Y.encodeStateVector(left.doc);
    await a2.edit(left, tree => tree.deleteText(seed.blocks[0], 2, 2, "spike"));
    expect(Y.encodeStateVector(left.doc)).toEqual(vector);
    await b2.receive(right, Y.encodeStateAsUpdate(left.doc));
    await b2.edit(right, tree => tree.insertText(seed.blocks[1], 0, "重开", "spike"));
    await a2.receive(left, Y.encodeStateAsUpdate(right.doc));
    await a2.checkpoint(left);
    await b2.checkpoint(right);
    expect(plain(left.doc)).toBe("电脑。\n重开手机尾段。\n");
    expect(ContentDocumentTable.read(a2.db, seed.contentId)?.content).toEqual(
      ContentDocumentTable.read(b2.db, seed.contentId)?.content
    );
    expect(readNodeDocument(left.doc).content[2]).toMatchObject({
      code: "let count = 1;",
      custom: { keep: "未知属性🙂" },
    });
    observe("canonical-roundtrip", "verified", {
      text: plain(left.doc),
      deletionWithoutVectorAdvance: true,
      journal: "SQLite FULL/WAL",
      portableStateIsPrototype: true,
    });
  });
  it("耐久日志写入中断时不确认或应用输入，重试后只输入一次", async () => {
    const { a, seed } = await fixture();
    const session = a.canonicalOpen();
    const before = readNodeDocument(session.doc);
    a.store.db.exec(
      "CREATE TEMP TRIGGER spike_reject_delta BEFORE INSERT ON updates BEGIN SELECT RAISE(ABORT,'SPIKE_DISK_FAILURE'); END"
    );
    await expect(
      a.edit(session, tree => tree.insertText(seed.blocks[0], 0, "重试", "spike"))
    ).rejects.toThrow("SPIKE_DISK_FAILURE");
    expect(readNodeDocument(session.doc)).toEqual(before);
    a.store.db.exec("DROP TRIGGER spike_reject_delta");
    await a.edit(session, tree => tree.insertText(seed.blocks[0], 0, "重试", "spike"));
    await a.checkpoint(session);
    const reopened = restart(a),
      recovered = reopened.canonicalOpen();
    expect(plain(recovered.doc)).toBe("重试原文。\n尾段。\n");
    observe("journal-failure", "verified", { recoveredText: plain(recovered.doc) });
  });
  it("主库投影失败时日志保留输入，重开后成功补投", async () => {
    const { a, seed } = await fixture();
    const session = a.canonicalOpen();
    await a.checkpoint(session);
    await a.edit(session, tree => tree.insertText(seed.blocks[0], 0, "待补投", "spike"));
    a.db.exec(
      "CREATE TEMP TRIGGER spike_reject_projection BEFORE UPDATE ON content_document_blocks BEGIN SELECT RAISE(ABORT,'SPIKE_PROJECTION_FAILURE'); END"
    );
    await expect(a.runtime.project(session)).rejects.toThrow("SPIKE_PROJECTION_FAILURE");
    const reopened = restart(a),
      recovered = reopened.canonicalOpen();
    await reopened.checkpoint(recovered);
    expect(
      ContentDocumentTable.read(reopened.db, seed.contentId)?.content[0].children?.[0].text
    ).toBe("待补投原文。");
    observe("projection-failure", "verified", { durableInputRecovered: true });
  });
  it("主库正文与可搬运状态分开提交会留下可检测的断层", async () => {
    const { a, seed } = await fixture();
    const session = a.canonicalOpen();
    await a.edit(session, tree => tree.insertText(seed.blocks[0], 0, "已投影", "spike"));
    await a.runtime.project(session);
    const reopened = restart(a, true);
    expect(() => reopened.canonicalOpen()).toThrow("PORTABLE_STATE_STALE");
    expect(
      ContentDocumentTable.read(reopened.db, seed.contentId)?.content[0].children?.[0].text
    ).toBe("已投影原文。");
    observe("projection-state-atomicity", "observed-gap", {
      staleStateDetected: true,
      snapshotPreserved: true,
    });
  });
});

describe("最小创建导入事务", () => {
  it("一端删除另一端离线编辑时能保全分支和退役身份，但尚缺自动处理策略", async () => {
    const { a, b, seed } = await fixture();
    const right = b.canonicalOpen();
    await b.edit(right, tree => tree.insertText(seed.blocks[0], 0, "离线未丢", "spike"));
    await b.checkpoint(right);
    const offline = packet(b, seed.cardId);
    a.close();
    const deleted = new Database(a.path);
    try {
      CardTable.deleteCard(deleted, seed.cardId);
      expect(() => importCard(deleted, "offline-after-delete", offline)).toThrow("OBJECT_RETIRED");
      expect(CardTable.getCardById(deleted, seed.cardId)).toBeNull();
    } finally {
      deleted.close();
    }
    const reopened = restart(b, true),
      retained = reopened.canonicalOpen();
    expect(plain(retained.doc)).toBe("离线未丢原文。\n尾段。\n");
    observe("delete-edit-policy", "observed-gap", {
      retiredIdentityRejected: true,
      offlineBranchDurable: true,
      automaticPolicyImplemented: false,
    });
  });
  it("双端编号碰撞后保留两份新建对象，旧待办描述和持有不串写", async () => {
    const { a, b } = await fixture();
    const left = newCard(a, "电脑新卡"),
      right = newCard(b, "手机新卡");
    expect(left.id).toBe(right.id);
    expect(left.contentId).toBe(right.contentId);
    b.db
      .prepare("INSERT INTO todo_group(id,title,create_time,update_time) VALUES (1,'旧清单',1,1)")
      .run();
    b.db
      .prepare(
        "INSERT INTO todo_item(id,group_id,title,create_time,update_time,description_content_id) VALUES (1,1,'旧待办',1,1,?)"
      )
      .run(right.contentId);
    b.db.prepare("UPDATE contents SET ref_count=ref_count+1 WHERE id=?").run(right.contentId);
    const prior = ContentDocumentTable.read(b.db, right.contentId);
    const incoming = packet(a, left.id);
    const importedId = importCard(b.db, "create-a", incoming);
    expect(importedId).not.toBe(right.id);
    expect(importCard(b.db, "create-a", incoming)).toBe(importedId);
    expect(importCard(b.db, "create-a-retry", incoming)).toBe(importedId);
    expect(ContentDocumentTable.read(b.db, right.contentId)).toEqual(prior);
    const imported = required(CardTable.getCardById(b.db, importedId));
    expect(ContentDocumentTable.read(b.db, imported.contentId)?.documentId).toBe(
      incoming.document.documentId
    );
    expect(ContentDocumentTable.read(b.db, imported.contentId)?.content).toEqual(
      incoming.document.content
    );
    expect(b.db.prepare("SELECT description_content_id FROM todo_item WHERE id=1").get()).toEqual({
      description_content_id: right.contentId,
    });
    expect(
      b.db.prepare("SELECT ref_count FROM contents WHERE id=?").get(imported.contentId)
    ).toEqual({ ref_count: 1 });
    expect(b.db.pragma("foreign_key_check")).toEqual([]);
    observe("create-collision", "verified", {
      sourceLocalCardId: left.id,
      targetExistingCardId: right.id,
      importedId,
      originalReferencePreserved: true,
      importerIsPrototype: true,
    });
  });
  it("导入在写入回执前中断时整批回滚，载荷改写和退役身份重放被拒绝", async () => {
    const { a, b } = await fixture();
    const card = newCard(a, "待导入");
    const incoming = packet(a, card.id);
    const before = b.db.prepare("SELECT id,content FROM content_snapshots ORDER BY id").all();
    expect(() => importCard(b.db, "import-fault", incoming, true)).toThrow(
      "INTERRUPTED_BEFORE_RECEIPT"
    );
    expect(b.db.prepare("SELECT id,content FROM content_snapshots ORDER BY id").all()).toEqual(
      before
    );
    const importedId = importCard(b.db, "import-fault", incoming);
    expect(() => importCard(b.db, "import-fault", { ...incoming, tags: ["different"] })).toThrow(
      "OPERATION_CONFLICT"
    );
    b.db.prepare("DELETE FROM cards WHERE id=?").run(importedId);
    expect(() => importCard(b.db, "import-fault", incoming)).toThrow("OBJECT_RETIRED");
    expect(() => importCard(b.db, "import-after-delete", incoming)).toThrow("OBJECT_RETIRED");
    expect(b.db.prepare("SELECT id FROM cards WHERE id=?").get(importedId)).toBeUndefined();
    observe("import-failure-replay", "verified", {
      rollback: true,
      alteredOperationRejected: true,
      retiredIdentityNotResurrected: true,
    });
  });
});

function mobileBridge(seed: Seed, database: string, input: unknown) {
  const binary = join(
    artifacts,
    `rust-target/debug/tau-auto-sync-mobile-spike${process.platform === "win32" ? ".exe" : ""}`
  );
  if (!existsSync(binary))
    throw new Error("请先构建 scripts/spikes/tau-auto-sync-mobile 的 Rust 探针");
  const inputFile = join(seed.root, "mobile-input.json"),
    outputFile = join(seed.root, "mobile-output.json");
  writeFileSync(inputFile, JSON.stringify(input));
  const result = spawnSync(binary, [database, inputFile, outputFile], { encoding: "utf8" });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stderr: result.stderr,
    output:
      result.status === 0
        ? (JSON.parse(readFileSync(outputFile, "utf8")) as Record<string, unknown>)
        : null,
  };
}
describe("真实移动 Rust 持久化核心交换", () => {
  it("桌面状态经移动原生校验和事务、关闭重开后仍可回桌面继续编辑", async () => {
    const { a, seed } = await fixture();
    const session = a.canonicalOpen();
    await a.edit(session, tree => tree.insertText(seed.blocks[0], 0, "桌面", "spike"));
    const state = await a.checkpoint(session),
      stored = required(ContentDocumentTable.read(a.db, seed.contentId));
    const sourceId = required(ContentIdentityTable.library(a.db)).sourceId;
    a.close();
    const mobilePath = join(seed.root, "mobile.db");
    copyFileSync(a.path, mobilePath);
    const mobileDoc = new Y.Doc({ gc: false });
    Y.applyUpdate(mobileDoc, state);
    const tree = new NodeTree(mobileDoc);
    tree.insertText(seed.blocks[1], 0, "手机", "spike");
    const code = tree.fields(seed.blocks[2]).get("code");
    if (!(code instanceof Y.Text)) throw new Error("源码字段缺少共享文本");
    code.insert(0, "// 手机修改\n");
    tree.dispose();
    const result = mobileBridge(seed, mobilePath, {
      contentId: seed.contentId,
      documentId: stored.documentId,
      sourceId,
      expectedRevision: stored.revision,
      contracts: stored.contracts,
      content: readNodeDocument(mobileDoc).content,
      state: Array.from(Y.encodeStateAsUpdate(mobileDoc)),
    });
    mobileDoc.destroy();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.output?.integrity).toBe("ok");
    const returned = Device.clone({ ...seed, path: mobilePath }, "returned", host.databases);
    devices.push(returned);
    const resumed = returned.canonicalOpen();
    expect(plain(resumed.doc)).toBe("桌面原文。\n手机尾段。\n");
    expect(readNodeDocument(resumed.doc).content[2]).toMatchObject({
      code: "// 手机修改\nlet count = 1;",
      custom: { keep: "未知属性🙂" },
    });
    expect(ContentDocumentTable.read(returned.db, seed.contentId)?.content).toEqual(
      readNodeDocument(resumed.doc).content
    );
    await returned.edit(resumed, current =>
      current.insertText(seed.blocks[0], 0, "回到桌面", "spike")
    );
    await returned.checkpoint(resumed);
    expect(plain(resumed.doc)).toBe("回到桌面桌面原文。\n手机尾段。\n");
    observe("mobile-core-roundtrip", "verified", {
      actualRustSources: ["database/content_contracts.rs", "database/contract_storage.rs"],
      tauriCommandCovered: false,
      opaqueStateStorageIsPrototype: true,
    });
  });
  it("移动核心拒绝错误来源，事务提交前中断不留下半份正文或状态", async () => {
    const { a, seed } = await fixture();
    const session = a.canonicalOpen(),
      stored = required(ContentDocumentTable.read(a.db, seed.contentId));
    const state = Y.encodeStateAsUpdate(session.doc),
      sourceId = required(ContentIdentityTable.library(a.db)).sourceId;
    a.close();
    const path = join(seed.root, "mobile.db");
    copyFileSync(a.path, path);
    const candidate = new Y.Doc({ gc: false });
    Y.applyUpdate(candidate, state);
    const tree = new NodeTree(candidate);
    tree.insertText(seed.blocks[0], 0, "移动未提交", "spike");
    tree.dispose();
    const input = {
      contentId: seed.contentId,
      documentId: stored.documentId,
      sourceId,
      expectedRevision: stored.revision,
      contracts: stored.contracts,
      content: readNodeDocument(candidate).content,
      state: Array.from(Y.encodeStateAsUpdate(candidate)),
    };
    candidate.destroy();
    const wrong = mobileBridge(seed, path, { ...input, sourceId: "other-library" });
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain("CONTENT_SOURCE_CONFLICT");
    const interrupted = mobileBridge(seed, path, { ...input, interrupt: true });
    expect(interrupted.status).toBe(1);
    expect(interrupted.stderr).toContain("INTERRUPTED_BEFORE_COMMIT");
    const crashed = mobileBridge(seed, path, { ...input, abortBeforeCommit: true });
    expect(crashed.status).toBe(73);
    const db = new Database(path);
    try {
      expect(ContentDocumentTable.read(db, seed.contentId)).toEqual(stored);
      expect(
        db
          .prepare("SELECT state FROM spike_sync_state WHERE document_id=?")
          .pluck()
          .get(seed.documentId)
      ).toEqual(Buffer.from(state));
      expect(db.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
    } finally {
      db.close();
    }
    const lostAck = mobileBridge(seed, path, { ...input, loseAck: true });
    expect(lostAck.status).toBe(74);
    const retried = mobileBridge(seed, path, input);
    expect(retried.status).toBe(0);
    expect(retried.output?.content).toEqual(input.content);
    observe("mobile-core-failure", "verified", {
      wrongSourceRejected: true,
      transactionRolledBack: true,
      processExitedInsideTransaction: true,
      postCommitAcknowledgmentLossRecovered: true,
    });
  });
});
