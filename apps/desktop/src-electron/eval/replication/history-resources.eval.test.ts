// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import type DatabaseType from "better-sqlite3";
import type { ReplicaResourceFiles } from "../../main/modules/database-replication/resource-files";
const host = vi.hoisted(() => ({
  directory: "",
  databases: new Map<string, DatabaseType.Database>(),
  resources: new Map<string, ReplicaResourceFiles>(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => host.directory },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({ id: 1 }) },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
}));
vi.mock("../../main/modules/database", () => ({
  default: {
    databases: host.databases,
    getDatabase: (name: string) => host.databases.get(name),
    replicaResourceContext: (name: string) => {
      const db = host.databases.get(name);
      if (!db) throw new Error("resource database missing");
      return { directory: dirname(db.name), home: dirname(host.directory), locationId: name };
    },
    replicaIncludes: (name: string, table: string) =>
      host.databases.has(name) &&
      ["resource_blobs", "content_document_states", "content_history_resources"].includes(table),
    importReplicaResource: (name: string, path: string, check: () => void) => {
      const files = host.resources.get(name);
      if (!files) throw new Error("missing resource service");
      return files.importFile(path, check);
    },
    resolveReplicaResource: (name: string, reference: string, check: () => void) => {
      const files = host.resources.get(name);
      if (!files) throw new Error("missing resource service");
      return files.resolve(reference, check);
    },
  },
}));
vi.mock("../../main/utils/PathUtil", () => ({ default: { getAppDir: () => host.directory } }));
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import type { IpcMainInvokeEvent, ipcMain } from "electron";
import * as Y from "yjs";
import { dirname, join, resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  NodeTree,
  readNodeDocument,
  readDocumentIdentity,
  type DocumentHistoryEntry,
  type DocumentHistoryPreview,
  type DocumentHistoryAction,
} from "@tau/collaboration";
import { canonicalJson, resourceReferenceId } from "@tau/db-schema/replication";
import { localContentCommands } from "@/commands/contracts/collaboration";
import { contentResourceFixture } from "./content-resource-fixture";
import { registerContentIpc } from "../../main/modules/content-runtime/ipc";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";
import { compressHistoryPayload } from "../../main/modules/history-payload";
import { retainLibraryHistory } from "../../main/modules/content-runtime/history-retention";
import { localContentHistoryId } from "../../main/modules/collaboration/session-identity";
import type { RuntimeSession } from "../../main/modules/collaboration/types";
import CardTable from "../../main/modules/tables/card";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import type { ReplicaObjectProvider } from "@tau/database-replication/transport";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  host.databases.clear();
  host.resources.clear();
  vi.restoreAllMocks();
});
const { peer, create, documentId, localContent, hash, contracts } = contentResourceFixture(
  host,
  cleanup,
  true
);
type Peer = Awaited<ReturnType<typeof peer>>;
function history(side: Peer, session: RuntimeSession) {
  const registered = vi.fn<typeof ipcMain.handle>();
  registerContentIpc(
    {
      nodeUpdates: side.runtime.contentUpdates(),
      store: side.cache,
      assets: side.runtime.assets,
      contentState: side.runtime.contentState,
      views: side.runtime.views,
      requireSession: side.runtime.requireSession.bind(side.runtime),
      findSession: side.runtime.findSession.bind(side.runtime),
      databaseForEvent: () => ({ db: side.db, name: side.name }),
      changed: side.runtime.changed.bind(side.runtime),
      removeView: vi.fn(),
      acknowledgeFreeze: vi.fn(),
      presenceSnapshot: vi.fn(),
      user: () => ({ id: "local", nickname: "本机" }),
    },
    localContentCommands,
    registered
  );
  const handlers = new Map(registered.mock.calls);
  const request = async <T>(name: string, ...args: unknown[]): Promise<T> => {
    host.directory = side.directory;
    const handler = handlers.get("local-content:history-" + name);
    if (!handler) throw new Error("history handler missing");
    return handler({ sender: {} } as IpcMainInvokeEvent, session.info.id, ...args) as Promise<T>;
  };
  return {
    list: () => request<DocumentHistoryEntry[]>("list"),
    preview: (sequence: number) => request<DocumentHistoryPreview>("preview", sequence),
    apply: (action: DocumentHistoryAction) => request<void>("apply", action),
  };
}
const text = (doc: Y.Doc) =>
  String(
    readNodeDocument(doc)
      .content[1]?.children?.map(node => String(node.text ?? ""))
      .join("")
  );
function candidate(session: RuntimeSession, file?: string, mark = "") {
  const doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(session.doc));
  const tree = new NodeTree(doc);
  try {
    const value = readNodeDocument(doc);
    if (file !== undefined)
      tree.setProperties(String(value.content[0]?.collabId), { url: file }, "user");
    if (mark) tree.insertText(String(value.content[1]?.collabId), 0, mark, "user");
    return Y.encodeStateAsUpdate(doc);
  } finally {
    tree.dispose();
    doc.destroy();
  }
}
async function edit(side: Peer, session: RuntimeSession, file?: string, mark = "") {
  host.directory = side.directory;
  await side.runtime.acceptUpdates(session, candidate(session, file, mark), () => undefined);
}
async function prepared(side: Peer, contentId: number) {
  host.directory = side.directory;
  const result = await side.runtime.prepareContent({ db: side.db, name: side.name }, contentId);
  expect(result).toMatchObject({ status: "prepared", pending: false });
}
const versionId = (side: Peer, document: string, sequence: number) =>
  JSON.stringify([document, new LibraryHistory(side.db).versionKey(document, sequence)]);
function archiveBytes(side: Peer) {
  return side.db
    .prepare(
      "SELECT id,checkpoint,metadata,state,retired FROM content_history_versions ORDER BY id"
    )
    .all();
}

it("同路径附件覆盖后各历史版本仍读到当时字节，迟到文件不阻塞正文且恢复沿原基线合并", async () => {
  const path = resolve("../../output/replica-business/history-resource-runtime", randomUUID());
  mkdirSync(path, { recursive: true });
  const relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
  cleanup.push(() => relay.close());
  const provider = new LoopbackReplicaProvider(relay.url, relay.token),
    left = await peer(path, "left", provider),
    checkpoint = left.store.checkpoint();
  let delayed = true;
  const receiver: ReplicaObjectProvider = {
    get: name =>
      name.includes("/resources/chunks/") && delayed
        ? Promise.resolve(undefined)
        : provider.get(name),
    putImmutable: provider.putImmutable.bind(provider),
    list: provider.list.bind(provider),
  };
  const right = await peer(path, "right", receiver, checkpoint),
    oracle = await peer(path, "oracle", provider, checkpoint, true);
  const { card, session } = await create(left, "https://example.com/initial.png"),
    original = session.doc,
    identity = readDocumentIdentity(session.doc),
    api = history(left, session);
  await prepared(left, card.contentId);
  const file = join(left.directory, "resources", "同路径.bin"),
    bytesA = Buffer.from("第一版原图".repeat(10000)),
    bytesB = Buffer.from("第二版不同原图".repeat(12000));
  writeFileSync(file, bytesA);
  await edit(left, session, file, "[A]".repeat(1000));
  const referenceA = String(readNodeDocument(session.doc).content[0]?.url);
  resourceReferenceId(referenceA);
  const first = (await api.list()).find(entry => entry.kind === "edit");
  if (!first) throw new Error("first edit missing");
  const previewA = await api.preview(first.sequence);
  expect(readFileSync(String(previewA.value.content[0]?.url))).toEqual(bytesA);
  const localId = localContentHistoryId(session.info.source);
  if (!localId) throw new Error("history source missing");
  const journal = left.cache.history.replay(localId, 1);
  try {
    expect(String(readNodeDocument(journal).content[0]?.url)).toBe(referenceA);
  } finally {
    journal.destroy();
  }
  await prepared(left, card.contentId);
  const document = documentId(left, card.contentId),
    firstId = versionId(left, document, first.sequence),
    before = archiveBytes(left);
  writeFileSync(file, bytesB);
  await edit(left, session, file, "[B]");
  const referenceB = String(readNodeDocument(session.doc).content[0]?.url);
  expect(referenceB).not.toBe(referenceA);
  const second = (await api.list()).find(
    entry => entry.kind === "edit" && entry.versionKey !== first.versionKey
  );
  if (!second) throw new Error("second edit missing");
  await api.preview(second.sequence);
  await prepared(left, card.contentId);
  for (const row of before) expect(archiveBytes(left)).toContainEqual(row);
  const sets = new HistoryResourceSets(left.db);
  const proof = sets.verify(firstId),
    frames = left.store.frames().map(hash),
    state = left.db
      .prepare("SELECT state FROM content_history_versions WHERE id=?")
      .pluck()
      .get(firstId) as Buffer,
    compressed = await compressHistoryPayload(state);
  if (!compressed) throw new Error("historical edit fixture should compress");
  left.store.write(db =>
    db
      .prepare("UPDATE content_history_versions SET state=?,payload_codec='gzip-v1' WHERE id=?")
      .run(compressed, firstId)
  );
  expect(left.store.frames().map(hash)).toEqual(frames);
  expect(sets.verify(firstId)).toEqual(proof);
  expect(proof.resources).toEqual([resourceReferenceId(referenceA)]);
  await left.sync.start();
  await right.sync.start();
  const opened = await right.runtime.open(
      { db: right.db, name: right.name },
      { contentId: localContent(right, document) }
    ),
    remote = right.runtime.requireSession(opened.documentId),
    remoteDoc = remote.doc,
    remoteApi = history(right, remote);
  const remoteFirst = (await remoteApi.list()).find(entry => entry.versionKey === first.versionKey);
  if (!remoteFirst) throw new Error("remote first edit missing");
  const waiting = await remoteApi.preview(remoteFirst.sequence);
  expect(waiting.pendingResourceCount).toBeGreaterThan(0);
  expect(waiting.value.content[0]?.url).toBe("");
  expect(JSON.stringify(waiting.value.content)).toContain("[A]");
  expect(text(remoteDoc)).toContain("[B]");
  delayed = false;
  await right.sync.flush();
  const received = await remoteApi.preview(remoteFirst.sequence);
  expect(received.pendingResourceCount).toBe(0);
  expect(readFileSync(String(received.value.content[0]?.url))).toEqual(bytesA);
  await edit(right, remote, undefined, "[右端保留]");
  const remoteSecond = (await remoteApi.list()).find(
    entry => entry.versionKey === second.versionKey
  );
  if (!remoteSecond) throw new Error("remote second edit missing");
  await remoteApi.apply({
    kind: "undo",
    operationId: randomUUID(),
    sequence: remoteSecond.sequence,
    versionKey: remoteSecond.versionKey,
  });
  expect(text(remoteDoc)).toContain("[右端保留]");
  expect(text(remoteDoc)).not.toContain("[B]");
  const restoring = await remoteApi.preview(remoteFirst.sequence);
  const restoreAction: DocumentHistoryAction = {
    kind: "restore",
    operationId: randomUUID(),
    sequence: remoteFirst.sequence,
    versionKey: remoteFirst.versionKey,
    expectedRevision: restoring.headRevision,
  };
  await remoteApi.apply(restoreAction);
  expect(remote.doc).toBe(remoteDoc);
  expect(readDocumentIdentity(remote.doc)).toEqual(identity);
  expect(String(readNodeDocument(remote.doc).content[0]?.url)).toBe(referenceA);
  await prepared(right, localContent(right, document));
  const retire = (key: string) =>
    right.store.write(db =>
      db
        .prepare(
          "INSERT OR IGNORE INTO content_history_retirements(version_id,document_id,version_key)VALUES(?,?,?)"
        )
        .run(JSON.stringify([document, key]), document, key)
    );
  retire(String(remoteFirst.versionKey));
  const acceptedState = Y.encodeStateAsUpdate(remote.doc),
    acceptedFrames = right.store.frames().map(hash);
  await remoteApi.apply(restoreAction);
  expect(Y.encodeStateAsUpdate(remote.doc)).toEqual(acceptedState);
  expect(right.store.frames().map(hash)).toEqual(acceptedFrames);
  await expect(remoteApi.apply({ ...restoreAction, operationId: randomUUID() })).rejects.toThrow(
    "历史版本不存在"
  );
  await edit(right, remote, undefined, "[C]");
  const local = localContentHistoryId(remote.info.source);
  if (!local) throw new Error("remote history scope missing");
  const operation = right.cache.history.list(local)[0]?.operationId;
  const inserted = (await remoteApi.list()).find(entry => entry.operationId === operation);
  if (!inserted) throw new Error("new edit not archived");
  const preceding = new LibraryHistory(right.db).previousVersion(document, inserted.sequence);
  retire(preceding.versionKey);
  expect((await remoteApi.preview(inserted.sequence)).canUndo).toBe(true);
  await expect(remoteApi.preview(preceding.sequence)).rejects.toThrow("历史版本不存在");
  await remoteApi.apply({
    kind: "undo",
    operationId: randomUUID(),
    sequence: inserted.sequence,
    versionKey: inserted.versionKey,
  });
  expect(text(remote.doc)).not.toContain("[C]");
  expect(text(remote.doc)).toContain("[A]");
  await prepared(right, localContent(right, document));
  const stale = await remoteApi.preview(inserted.sequence),
    rejectedOperation = randomUUID(),
    beforeRace = Y.encodeStateAsUpdate(remote.doc);
  const pending = remoteApi.apply({
    kind: "restore",
    operationId: rejectedOperation,
    sequence: inserted.sequence,
    versionKey: inserted.versionKey,
    expectedRevision: stale.headRevision,
  });
  retire(String(inserted.versionKey));
  await expect(pending).rejects.toThrow("历史版本不存在");
  expect(Y.encodeStateAsUpdate(remote.doc)).toEqual(beforeRace);
  expect(right.cache.history.operation(local, rejectedOperation)).toBeUndefined();
  for (let pass = 0; pass < 2; pass++) for (const side of [left, right]) await side.sync.flush();
  await left.runtime.refreshReplicaContent({ db: left.db, name: left.name });
  expect(session.doc).toBe(original);
  expect(String(readNodeDocument(session.doc).content[0]?.url)).toBe(referenceA);
  for (const side of [left, right, oracle]) {
    if (side === oracle) {
      await side.sync.start();
      await side.sync.flush();
    }
    expect(canonicalJson(side.store.logicalRows())).toBe(canonicalJson(left.store.logicalRows()));
    expect(side.store.outcomes().every(row => row.status === "applied")).toBe(true);
    for (const id of side.db
      .prepare("SELECT version_id FROM content_history_resources")
      .pluck()
      .all() as string[])
      new HistoryResourceSets(side.db).verify(id);
    expect(side.db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(side.db.pragma("foreign_key_check")).toEqual([]);
  }
  const report = {
    path,
    referenceA,
    referenceB,
    sha256A: hash(bytesA),
    sha256B: hash(bytesB),
    samePathOverwrite: true,
    archivedBytesPreserved: true,
    latePreview: true,
    fullReplay: true,
    events: left.store.frames().length,
    fullObjectiveComplete: false,
  };
  writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
  writeFileSync(
    "../../output/replica-business/history-resource-runtime-latest.json",
    JSON.stringify(report, null, 2)
  );
}, 90000);

it("旧历史本机路径不借用今天的文件，预览保留文字并拒绝把未证明附件恢复进正文", async () => {
  const path = resolve("../../output/replica-business/history-resource-legacy", randomUUID());
  mkdirSync(path, { recursive: true });
  const provider: ReplicaObjectProvider = {
    get: async () => undefined,
    putImmutable: async () => undefined,
    list: async () => ({ names: [] }),
  };
  const file = join(path, "legacy", "resources", "旧同路径.bin");
  mkdirSync(join(path, "legacy", "resources"), { recursive: true });
  writeFileSync(file, "今天的文件不属于旧版本");
  const { image, paragraph } = await contracts();
  let card: ReturnType<typeof CardTable.createCard> | undefined;
  const left = await peer(path, "legacy", provider, undefined, false, db => {
    const nodes = [
      {
        type: "image",
        collabId: "image",
        tauContract: image.id,
        url: file,
        children: [{ type: "formatted", text: "" }],
      },
      {
        type: "paragraph",
        collabId: "paragraph",
        tauContract: paragraph.id,
        children: [{ type: "formatted", text: "共同正文" }],
      },
    ];
    card = CardTable.createCard(db, {
      tags: [],
      isTop: false,
      count: 0,
      content: nodes as import("slate").Descendant[],
      contracts: { [image.id]: image.contract, [paragraph.id]: paragraph.contract },
    });
  });
  if (!card) throw new Error("legacy card missing");
  host.directory = left.directory;
  const opened = await left.runtime.open(
      { db: left.db, name: left.name },
      { contentId: card.contentId }
    ),
    session = left.runtime.requireSession(opened.documentId),
    api = history(left, session);
  // 旧日志在规范资源协议接管前已经提交；不能从当前同路径文件倒推当时的字节。
  host.databases.delete(left.name);
  await left.runtime.acceptUpdates(
    session,
    candidate(session, undefined, "[旧历史文字]"),
    () => undefined
  );
  host.databases.set(left.name, left.db);
  const entry = (await api.list()).find(row => row.kind === "edit");
  if (!entry) throw new Error("legacy edit missing");
  const before = archiveBytes(left),
    imports = vi.spyOn(left.files, "importFile"),
    preview = await api.preview(entry.sequence);
  expect(preview.unavailableResourceCount).toBeGreaterThan(0);
  expect(preview.canRestore).toBe(false);
  expect(preview.canUndo).toBe(false);
  expect(preview.value.content[0]?.url).toBe("");
  expect(JSON.stringify(preview.value.content)).toContain("[旧历史文字]");
  expect(imports).not.toHaveBeenCalled();
  const state = Y.encodeStateAsUpdate(session.doc);
  for (const kind of ["restore", "undo"] as const)
    await expect(
      api.apply({
        kind,
        operationId: randomUUID(),
        sequence: entry.sequence,
        versionKey: entry.versionKey,
        expectedRevision: preview.headRevision,
      })
    ).rejects.toThrow("可验证的历史副本");
  expect(Y.encodeStateAsUpdate(session.doc)).toEqual(state);
  for (const row of before) {
    const current = archiveBytes(left).find(
      value => (value as { id: string }).id === (row as { id: string }).id
    ) as { state: Buffer };
    expect(current.state).toEqual((row as { state: Buffer }).state);
  }
  await prepared(left, card.contentId);
});

it("附件导入、日志和清单事务失败不确认输入，换连接取消后重试不会污染历史原件", async () => {
  const path = resolve("../../output/replica-business/history-resource-recovery", randomUUID());
  mkdirSync(path, { recursive: true });
  const provider: ReplicaObjectProvider = {
      get: async () => undefined,
      putImmutable: async () => undefined,
      list: async () => ({ names: [] }),
    },
    left = await peer(path, "recovery", provider),
    { session, card } = await create(left, "https://example.com/initial.png"),
    api = history(left, session);
  await prepared(left, card.contentId);
  const file = join(left.directory, "resources", "故障.bin");
  writeFileSync(file, "故障前原件");
  const state = Y.encodeStateAsUpdate(session.doc),
    rows = archiveBytes(left),
    native = () =>
      left.cache.db.prepare("SELECT * FROM document_history_entries ORDER BY sequence").all(),
    initial = native();
  for (const method of ["importFile", "append"] as const) {
    const fault =
      method === "importFile"
        ? vi
            .spyOn(left.files, "importFile")
            .mockRejectedValueOnce(new Error("history resource fault"))
        : vi.spyOn(left.cache, "append").mockImplementationOnce(() => {
            throw new Error("history resource fault");
          });
    try {
      await expect(edit(left, session, file, "[失败]")).rejects.toThrow("history resource fault");
    } finally {
      fault.mockRestore();
    }
    expect(Y.encodeStateAsUpdate(session.doc)).toEqual(state);
    expect(native()).toEqual(initial);
    expect(archiveBytes(left)).toEqual(rows);
  }
  const original = left.files.importFile.bind(left.files),
    replacement = new Database(":memory:"),
    fault = vi.spyOn(left.files, "importFile").mockImplementationOnce(async (...args) => {
      const ref = await original(...args);
      host.databases.set(left.name, replacement);
      return ref;
    });
  try {
    await expect(edit(left, session, file, "[取消]")).rejects.toThrow("来源已变化");
  } finally {
    fault.mockRestore();
    host.databases.set(left.name, left.db);
    replacement.close();
  }
  expect(Y.encodeStateAsUpdate(session.doc)).toEqual(state);
  expect(native()).toEqual(initial);
  await edit(left, session, file, "[成功]");
  const entry = (await api.list()).find(row => row.kind === "edit");
  if (!entry) throw new Error("edit missing");
  left.db.exec(
    "CREATE TEMP TRIGGER fail_history_resources BEFORE INSERT ON content_history_resources BEGIN SELECT RAISE(ABORT,'inventory fault'); END"
  );
  try {
    await expect(api.preview(entry.sequence)).rejects.toThrow("inventory fault");
  } finally {
    left.db.exec("DROP TRIGGER fail_history_resources");
  }
  expect(left.db.prepare("SELECT 1 FROM content_history_resources").get()).toBeUndefined();
  const preview = await api.preview(entry.sequence);
  expect(readFileSync(String(preview.value.content[0]?.url))).toEqual(Buffer.from("故障前原件"));
  await prepared(left, card.contentId);
  const document = documentId(left, card.contentId),
    id = versionId(left, document, entry.sequence),
    sets = new HistoryResourceSets(left.db),
    saved = sets.verify(id);
  // 通过底层连接模拟损坏，不发布篡改事实；原始历史必须保持不变并在读取时拒绝。
  left.store.driver.db
    .prepare("UPDATE content_history_resources SET data=? WHERE version_id=?")
    .run(canonicalJson({ ...saved, stateHash: "0".repeat(64) }), id);
  expect(() => sets.verify(id)).toThrow("原版本不一致");
  expect(() => new HistoryResourceSets(left.store.driver.db).prepareVersion(id)).toThrow(
    "资源清单矛盾"
  );
  await expect(api.preview(entry.sequence)).rejects.toThrow("未进入复制事务的写入");
});

it("历史资源清单按持久缺口分页，重开后继续且最后一页前不发布正文范围", async () => {
  const path = resolve("../../output/replica-business/history-resource-pagination", randomUUID());
  mkdirSync(path, { recursive: true });
  const relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
  cleanup.push(() => relay.close());
  const provider = new LoopbackReplicaProvider(relay.url, relay.token);
  let side = await peer(path, "pagination", provider);
  const checkpoint = side.store.checkpoint(),
    right = await peer(path, "right", provider, checkpoint),
    oracle = await peer(path, "oracle", provider, checkpoint, true);
  const file = join(side.directory, "resources", "retained-history.bin"),
    bytes = Buffer.from("retained original attachment".repeat(2048));
  writeFileSync(file, bytes);
  const { session, card } = await create(side, file),
    localId = localContentHistoryId(session.info.source);
  const reference = String(readNodeDocument(session.doc).content[0]?.url);
  resourceReferenceId(reference);
  if (!localId) throw new Error("local history identity missing");
  for (let index = 0; index < 110; index++) {
    await edit(side, session, undefined, `[${index}]`);
    side.cache.history.seal(localId);
  }
  const prepare = async () => {
    host.directory = side.directory;
    return side.runtime.prepareContent({ db: side.db, name: side.name }, card.contentId);
  };
  expect(await prepare()).toMatchObject({ status: "prepared", pending: true });
  expect(side.store.flushPublications().pending).toBe(true);
  const missing = () =>
    Number(
      side.db
        .prepare(
          "SELECT count(*) FROM content_history_versions v LEFT JOIN content_history_resources r ON r.version_id=v.id WHERE r.version_id IS NULL"
        )
        .pluck()
        .get()
    );
  const remaining = missing();
  expect(remaining).toBeGreaterThan(16);
  await side.close();
  side = await peer(path, "pagination", provider);
  expect(missing()).toBe(remaining);
  expect(await prepare()).toMatchObject({ status: "prepared", pending: true });
  expect(missing()).toBe(remaining - 16);
  expect(side.store.flushPublications().pending).toBe(true);
  while (missing()) await prepare();
  expect(await prepare()).toMatchObject({ status: "prepared", pending: false });
  expect(missing()).toBe(0);
  expect(side.store.flushPublications().pending).toBe(false);
  const original = archiveBytes(side);
  expect(retainLibraryHistory(side.db)).toMatchObject({ deferred: false, processed: false });
  expect(archiveBytes(side)).toEqual(original);
  const reader = new LibraryHistory(side.db);
  expect(reader.list(documentId(side, card.contentId))).toHaveLength(50);
  expect(
    side.db.prepare("SELECT count(*) FROM content_history_retirements").pluck().get()
  ).toBeGreaterThan(0);
  for (const id of side.db
    .prepare("SELECT version_id FROM content_history_resources")
    .pluck()
    .all() as string[])
    new HistoryResourceSets(side.db).verify(id);
  for (const target of [side, right, oracle]) await target.sync.start();
  for (let round = 0; round < 2; round++)
    for (const target of [side, right, oracle]) await target.sync.flush();
  const markers = side.db
    .prepare("SELECT * FROM content_history_retirements ORDER BY version_id")
    .all();
  const doc = documentId(side, card.contentId);
  for (const target of [side, right, oracle]) {
    expect(
      target.db.prepare("SELECT * FROM content_history_retirements ORDER BY version_id").all()
    ).toEqual(markers);
    expect(canonicalJson(target.store.logicalRows())).toBe(canonicalJson(side.store.logicalRows()));
    const reader = new LibraryHistory(target.db),
      first = reader.list(doc),
      second = reader.list(doc, first.at(-1)?.sequence);
    expect([...first, ...second]).toHaveLength(100);
    for (const row of [...first, ...second]) {
      const replay = reader.replay(doc, row.sequence);
      replay.destroy();
    }
    for (const id of target.db
      .prepare("SELECT version_id FROM content_history_resources")
      .pluck()
      .all() as string[])
      new HistoryResourceSets(target.db).verify(id);
    const resolved = await target.files.resolve(reference);
    if (!resolved) throw new Error("retained attachment missing");
    expect(readFileSync(resolved)).toEqual(bytes);
  }
  expect(() => side.store.write(db => db.exec("DELETE FROM content_history_retirements"))).toThrow(
    "只追加"
  );
  const oldFrames = side.store.frames();
  CardTable.deleteCard(side.db, card.id);
  for (let round = 0; round < 2; round++)
    for (const target of [side, right, oracle]) await target.sync.flush();
  for (const target of [side, right, oracle]) {
    for (const frame of oldFrames) await target.store.receive(frame);
    target.store.reconcile();
    expect(target.db.prepare("SELECT id FROM content_history_versions").all()).toEqual([]);
    expect(
      target.db.prepare("SELECT * FROM content_history_retirements ORDER BY version_id").all()
    ).toEqual(markers);
    expect(target.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
  }
  const late = await peer(path, "late", provider, side.store.checkpoint());
  await late.sync.start();
  await late.sync.flush();
  expect(late.db.prepare("SELECT id FROM content_history_versions").all()).toEqual([]);
  expect(
    late.db.prepare("SELECT * FROM content_history_retirements ORDER BY version_id").all()
  ).toEqual(markers);
  expect(canonicalJson(late.store.logicalRows())).toBe(canonicalJson(side.store.logicalRows()));
  const report = {
    directory: path,
    edits: 110,
    actors: 4,
    retirements: markers.length,
    retainedVersions: 100,
    originalResourcesVerified: true,
    retirementBeforePublication: true,
    reopen: true,
    parentDeletion: true,
    oldFramesDoNotRevive: true,
    attachmentBytesEqual: true,
    checkpointAfterParentDeletion: true,
    immutableMarkers: true,
    physicalReclamationComplete: false,
    fullObjectiveComplete: false,
  };
  writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
  writeFileSync(
    resolve("../../output/replica-business/history-retirement-resources-latest.json"),
    JSON.stringify(report, null, 2)
  );
}, 120000);
