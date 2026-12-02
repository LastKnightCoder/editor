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
import { dirname, join, resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { readNodeDocument } from "@tau/collaboration";
import { resourceReferenceId, canonicalJson } from "@tau/db-schema/replication";
import { resourceInputFixture } from "./resource-input-fixture";
import { prepareReplicaContentInput } from "../../main/modules/content-runtime/resource-input";
import CardTable from "../../main/modules/tables/card";
import ContentTable from "../../main/modules/tables/content";
import { executeDatabaseCommand } from "../../main/modules/database-command";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import type { ReplicaObjectProvider } from "@tau/database-replication/transport";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  host.databases.clear();
  host.resources.clear();
  vi.restoreAllMocks();
});
const { peer, input, create, stored, write, prepareAndClose, localContent, hash } =
  resourceInputFixture(host, cleanup);
type Peer = Awaited<ReturnType<typeof peer>>;
const noNetwork: ReplicaObjectProvider = {
  get: async () => undefined,
  putImmutable: async () => undefined,
  list: async () => ({ names: [] }),
};
const pathFor = (name: string) => {
  const path = resolve(`../../output/replica-business/${name}`, randomUUID());
  mkdirSync(path, { recursive: true });
  return path;
};
const facts = (side: Peer) =>
  Object.fromEntries(
    [
      "contents",
      "cards",
      "content_documents",
      "document_history_entries",
      "document_history_payloads",
      "content_history_versions",
    ].map(table => [table, side.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()])
  );

it("正式新建和关闭正文后的替换在提交前保全附件，覆盖同路径并重开后三端历史仍读到各版原件", async () => {
  const path = pathFor("resource-input-runtime"),
    relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
  cleanup.push(() => relay.close());
  const provider = new LoopbackReplicaProvider(relay.url, relay.token);
  let left = await peer(path, "left", provider);
  const checkpoint = left.store.checkpoint(),
    right = await peer(path, "right", provider, checkpoint),
    oracle = await peer(path, "oracle", provider, checkpoint, true);
  const file = join(left.directory, "resources", "同路径.bin"),
    versions = [
      Buffer.from("创建时原件".repeat(8000)),
      Buffer.from("第一次关闭写入原件".repeat(9000)),
      Buffer.from("第二次关闭写入原件".repeat(10000)),
    ];
  writeFileSync(file, versions[0] ?? Buffer.alloc(0));
  const importFile = left.files.importFile.bind(left.files),
    lockObservations: boolean[] = [];
  const observed = vi.spyOn(left.files, "importFile").mockImplementation(async (...args) => {
    lockObservations.push(left.db.inTransaction);
    return importFile(...args);
  });
  const owner = await create(left, file),
    references = [String(stored(left, owner.contentId).content[0]?.url)];
  resourceReferenceId(references[0] ?? "");
  await prepareAndClose(left, owner.contentId);
  for (let at = 1; at < versions.length; at++) {
    writeFileSync(file, versions[at] ?? Buffer.alloc(0));
    await write(left, owner.contentId, file, `[冷写${at}]`);
    references.push(String(stored(left, owner.contentId).content[0]?.url));
    await prepareAndClose(left, owner.contentId);
  }
  expect(new Set(references).size).toBe(versions.length);
  expect(lockObservations).toEqual([false, false, false]);
  observed.mockRestore();
  const archive = left.db
    .prepare("SELECT id,metadata,state FROM content_history_versions ORDER BY id")
    .all();
  await left.close();
  left = await peer(path, "left", provider);
  for (const side of [left, right, oracle]) await side.sync.start();
  for (let pass = 0; pass < 2; pass++)
    for (const side of [left, right, oracle]) await side.sync.flush();
  for (const side of [left, right, oracle]) {
    expect(
      side.db.prepare("SELECT id,metadata,state FROM content_history_versions ORDER BY id").all()
    ).toEqual(archive);
    const found = new Set<string>();
    for (const row of side.db.prepare("SELECT id,sequence FROM content_history_versions").all() as {
      id: string;
      sequence: number;
    }[]) {
      const inventory = new HistoryResourceSets(side.db).verify(row.id);
      expect(inventory.unresolved).toEqual([]);
      const doc = new LibraryHistory(side.db).replay(owner.document, row.sequence);
      try {
        const reference = String(readNodeDocument(doc).content[0]?.url),
          index = references.indexOf(reference);
        expect(index).toBeGreaterThanOrEqual(0);
        found.add(reference);
        const local = await side.files.resolve(reference);
        if (!local) throw new Error("cold historical file missing");
        expect(readFileSync(local)).toEqual(versions[index]);
      } finally {
        doc.destroy();
      }
    }
    expect([...found].sort()).toEqual([...references].sort());
    expect(canonicalJson(side.store.logicalRows())).toBe(canonicalJson(left.store.logicalRows()));
    expect(side.db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(side.db.pragma("foreign_key_check")).toEqual([]);
    const contentId = localContent(side, owner.document);
    expect(JSON.stringify(stored(side, contentId).content)).toContain("[冷写1][冷写2]");
  }
  const report = {
    path,
    references,
    bytes: versions.map(bytes => ({ hash: hash(bytes), size: bytes.length })),
    peers: 3,
    historicalVersions: archive.length,
    events: left.store.frames().length,
    createdBeforeHistory: true,
    coldWrites: 2,
    reopenedBeforeUpload: true,
    noFileReadUnderWriteLock: true,
    fullReplay: true,
    fullObjectiveComplete: false,
  };
  writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
  writeFileSync(
    "../../output/replica-business/resource-input-runtime-latest.json",
    JSON.stringify(report, null, 2)
  );
}, 90000);

it("导入、连接或业务事务失败时不创建半份正文，未准备的同步直写被拒绝且原处可重试", async () => {
  const path = pathFor("resource-input-recovery"),
    side = await peer(path, "recovery", noNetwork);
  host.directory = side.directory;
  const file = join(side.directory, "resources", "原件.bin");
  writeFileSync(file, "创建原件");
  const raw = await input(file),
    before = facts(side),
    handler = CardTable.getListenEvents()["create-card"];
  expect(() => side.db.transaction(() => CardTable.createCard(side.db, raw))()).toThrow(
    "附件尚未保全"
  );
  expect(() => CardTable.createCard(side.db, { ...raw, contracts: undefined })).toThrow(
    "契约尚未准备"
  );
  expect(facts(side)).toEqual(before);
  const imports = vi
    .spyOn(side.files, "importFile")
    .mockRejectedValueOnce(new Error("cold import fault"));
  try {
    await expect(executeDatabaseCommand(side.db, handler, side.db, raw)).rejects.toThrow(
      "cold import fault"
    );
  } finally {
    imports.mockRestore();
  }
  expect(facts(side)).toEqual(before);
  const replacement = new Database(":memory:"),
    original = side.files.importFile.bind(side.files),
    changed = vi.spyOn(side.files, "importFile").mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      host.databases.set(side.name, replacement);
      return result;
    });
  try {
    await expect(executeDatabaseCommand(side.db, handler, side.db, raw)).rejects.toThrow(
      "来源已变化"
    );
  } finally {
    changed.mockRestore();
    host.databases.set(side.name, side.db);
    replacement.close();
  }
  expect(facts(side)).toEqual(before);
  side.db.exec(
    "CREATE TEMP TRIGGER fail_resource_owner BEFORE INSERT ON cards BEGIN SELECT RAISE(ABORT,'cold owner fault');END"
  );
  try {
    await expect(executeDatabaseCommand(side.db, handler, side.db, raw)).rejects.toThrow(
      "cold owner fault"
    );
  } finally {
    side.db.exec("DROP TRIGGER fail_resource_owner");
  }
  expect(facts(side)).toEqual(before);
  const card = await executeDatabaseCommand(side.db, handler, side.db, raw);
  await prepareAndClose(side, card.contentId);
  const snapshot = facts(side),
    current = stored(side, card.contentId),
    next = structuredClone(current.content);
  if (!next[0]) throw new Error("image missing");
  next[0].url = file;
  expect(() =>
    ContentTable.updateContent(side.db, card.contentId, {
      content: next as import("slate").Descendant[],
      contracts: current.contracts,
      expectedRevision: current.revision,
    })
  ).toThrow("附件尚未保全");
  expect(facts(side)).toEqual(snapshot);
  const prepared = prepareReplicaContentInput(side.db, raw);
  const inputLeaf = raw.content[1]?.children[0];
  if (!inputLeaf) throw new Error("mutable input leaf missing");
  inputLeaf.text = "调用方后来修改";
  const fixed = await prepared;
  expect(JSON.stringify(fixed.content)).not.toContain("调用方后来修改");
});

it("两个库的同名托管附件按发起连接解析，活动库改变不串库，旧位置预览拒绝导入", async () => {
  const path = pathFor("resource-library-isolation"),
    left = await peer(path, "left", noNetwork),
    right = await peer(path, "right", noNetwork);
  const filename = "same.png",
    leftBytes = Buffer.from("left original"),
    rightBytes = Buffer.from("right original");
  writeFileSync(join(left.directory, "resources", filename), leftBytes);
  writeFileSync(join(right.directory, "resources", filename), rightBytes);
  host.directory = right.directory;
  const leftInput = await prepareReplicaContentInput(
    left.db,
    await input("~/.editor/resources/" + filename)
  );
  host.directory = left.directory;
  const rightInput = await prepareReplicaContentInput(
    right.db,
    await input("http://localhost:24678/libraries/right/resources/" + filename)
  );
  const leftRef = String(leftInput.content[0]?.url),
    rightRef = String(rightInput.content[0]?.url);
  expect(leftRef).not.toBe(rightRef);
  const leftFile = await left.files.resolve(leftRef),
    rightFile = await right.files.resolve(rightRef);
  if (!leftFile || !rightFile) throw new Error("isolated resource missing");
  expect(readFileSync(leftFile)).toEqual(leftBytes);
  expect(readFileSync(rightFile)).toEqual(rightBytes);
  await expect(
    prepareReplicaContentInput(
      left.db,
      await input("http://localhost:24678/libraries/right/resources/" + filename)
    )
  ).rejects.toThrow("所属数据库或位置已更改");
});

it("冷写准备期间另一笔提交或打开编辑器会拒绝旧候选，嵌套资源按准确契约导入", async () => {
  const path = pathFor("resource-input-conflicts"),
    side = await peer(path, "conflicts", noNetwork);
  host.directory = side.directory;
  const file = join(side.directory, "resources", "候选.bin");
  writeFileSync(file, "原件");
  const owner = await create(side, file);
  await prepareAndClose(side, owner.contentId);
  const original = side.files.importFile.bind(side.files),
    changed = vi.spyOn(side.files, "importFile").mockImplementationOnce(async (...args) => {
      const ref = await original(...args),
        current = stored(side, owner.contentId),
        content = structuredClone(current.content);
      const leaf = content[1]?.children?.[0];
      if (!leaf) throw new Error("concurrent text leaf missing");
      leaf.text = "并发提交保留";
      ContentTable.updateContent(side.db, owner.contentId, {
        content: content as import("slate").Descendant[],
        contracts: current.contracts,
        expectedRevision: current.revision,
      });
      return ref;
    });
  try {
    await expect(write(side, owner.contentId, file, "旧候选")).rejects.toThrow("修订冲突");
  } finally {
    changed.mockRestore();
  }
  expect(JSON.stringify(stored(side, owner.contentId).content)).toContain("并发提交保留");
  expect(JSON.stringify(stored(side, owner.contentId).content)).not.toContain("旧候选");
  const open = vi.spyOn(side.files, "importFile").mockImplementationOnce(async (...args) => {
    const ref = await original(...args);
    await side.runtime.open({ db: side.db, name: side.name }, { contentId: owner.contentId });
    return ref;
  });
  try {
    await expect(write(side, owner.contentId, file, "迟到覆盖")).rejects.toThrow("会话已变化");
  } finally {
    open.mockRestore();
  }
  const custom = await prepareContentContract("host.gallery", {
      type: "gallery",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [{ path: "files[].source", kind: "image", preview: "small" }],
    }),
    preview = join(side.directory, "resources", "预览.bin");
  writeFileSync(preview, "预览原件");
  const value = {
    content: [
      {
        type: "gallery",
        collabId: "gallery",
        tauContract: custom.id,
        url: file,
        files: [{ source: file, small: preview }],
        children: [{ type: "formatted", text: "" }],
      },
    ],
    contracts: { [custom.id]: custom.contract },
  };
  const mapped = await prepareReplicaContentInput(
    side.db,
    value as unknown as { content: import("slate").Descendant[]; contracts: typeof value.contracts }
  );
  const node = mapped.content[0] as unknown as (typeof value.content)[0];
  expect(node.url).toBe(file);
  expect(node.files[0]?.source).toMatch(/^tau-resource:/);
  expect(node.files[0]?.small).toMatch(/^tau-resource:/);
  for (const reference of [node.files[0]?.source, node.files[0]?.small]) {
    if (!reference) throw new Error("nested reference missing");
    const local = await side.files.resolve(reference);
    if (!local) throw new Error("nested file missing");
    expect(["原件", "预览原件"]).toContain(readFileSync(local, "utf8"));
  }
});
