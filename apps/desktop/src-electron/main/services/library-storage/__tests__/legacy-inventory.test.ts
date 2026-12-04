// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import Database from "better-sqlite3";
import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import {
  createNodeDocument,
  DocumentHistoryStore,
  documentHistorySchema,
  WhiteboardModel,
  readDocumentIdentity,
  validateNodeDocument,
} from "@tau/collaboration";
import {
  prepareContentContract,
  prepareWhiteboardContract,
} from "@tau/db-schema/content-contracts";
import collaborationSql from "@tau/db-schema/schema/collaboration.sql?raw";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import { libraryDatabaseFiles } from "../database-files";
import { LibraryRegistry } from "../registry";
import { collectLegacyLibraryInventory } from "../legacy-inventory";
import { LibraryMigration } from "../migration";
import { adaptLibraryMetadata } from "../metadata";
import { fingerprintLibraryTree, verifyLibraryTree } from "../tree";
import { LibraryResourceReferences, scanSqliteResourceReferences } from "../resource-inventory";
import { extractLegacyLibraryState } from "../legacy-state";
import { compressHistoryPayload } from "../../../modules/history-payload";
import { sourceDraftKey } from "../../../modules/collaboration/content-local-state";
import { RuntimeAssets } from "../../runtime-assets";
import { ImportHistory } from "../../import-history";
import { CollaborationLocalStore } from "../../../modules/collaboration/local-store";

let root: string;
let source: string;
let registry: LibraryRegistry;
let a: LibraryLocation;
let b: LibraryLocation;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const image = async (url: string) => {
  const contract = await prepareContentContract("test.image", {
    type: "image",
    dataVersion: 1,
    kind: "block",
    isVoid: true,
    resources: [{ path: "url", kind: "image" }],
  });
  return createNodeDocument(
    { documentId: randomUUID(), baselineId: randomUUID(), epoch: 0 },
    {
      title: "",
      content: [
        {
          collabId: randomUUID(),
          tauContract: contract.id,
          type: "image",
          url,
          children: [{ text: "" }],
        },
      ],
      bannerBg: "",
      bannerPosition: "center",
    },
    { [contract.id]: contract.contract },
    { allowLocalResources: true }
  );
};
const resource = async (name: string, bytes = name) => {
  const filename = path.join(source, name);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, bytes);
};
const changeMain = (location: LibraryLocation, value: unknown) => {
  const db = new Database(path.join(source, location.name));
  try {
    db.prepare(
      "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES(1,1,?,1,1)"
    ).run(JSON.stringify(value));
  } finally {
    db.close();
  }
};
const stateFile = () => path.join(source, "local-content", "content.db");

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-legacy-"));
  source = path.join(root, "app");
  await fs.mkdir(source);
  registry = new LibraryRegistry({
    profileDirectory: () => path.join(root, "profile"),
    appDirectory: () => source,
  });
  for (const name of ["甲.db", "乙.db"]) {
    const identity = await libraryDatabaseFiles.create(path.join(source, name));
    await registry.registerLegacy([{ name, sourceId: identity.sourceId }]);
  }
  a = registry.location("甲");
  b = registry.location("乙");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-legacy-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe("旧共享资源的按库引用闭包与保全", () => {
  it("历史工具结果与状态表中的文件指纹不阻断扫描，真实附件仍进入迁移清单", async () => {
    // PDF 工具结果曾把路径、大小和修改时间拼成指纹，历史对话扫描将它误认成附件。
    const pdf = path.join(a.root, "remote-resources", "document.pdf");
    const fingerprint = `${pdf}:17:123456`;
    await resource("remote-resources/document.pdf", "pdf attachment");
    await resource("resources/attachment.png", "image attachment");
    await resource(
      "sessions/甲/session.jsonl",
      JSON.stringify({
        type: "message",
        message: {
          role: "toolResult",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                filePath: pdf,
                indexStatus: { fingerprint },
                attachment: { url: "~/.editor/resources/attachment.png" },
              }),
            },
          ],
        },
      })
    );
    const db = new Database(path.join(source, a.name));
    try {
      db.exec("CREATE TABLE resource_metadata (fingerprint TEXT, file_path TEXT)");
      db.prepare("INSERT INTO resource_metadata VALUES (?, ?)").run(fingerprint, pdf);
    } finally {
      db.close();
    }

    const inventory = await collectLegacyLibraryInventory(a);
    expect(inventory.missing).toEqual([]);
    expect(inventory.tree.files.map(file => file.relative.replaceAll("\\", "/"))).toEqual(
      expect.arrayContaining(["remote-resources/document.pdf", "resources/attachment.png"])
    );
  });

  it.each(["~/.editor/resources/../data.db", "~/.editor/resources/document.pdf:17:123456"])(
    "文件指纹旁的明确资源引用仍执行路径校验：%s",
    reference => {
      const references = new LibraryResourceReferences();
      references.add({
        indexStatus: { fingerprint: "/library/document.pdf:17:123456" },
        attachment: { url: reference },
      });
      expect(references.values).toContain(reference);
      expect(() =>
        resolveLibraryResourcePath(reference, {
          directory: a.root,
          home: os.homedir(),
          locationId: a.locationId,
        })
      ).toThrow();
    }
  );

  it("正文中的地址示例不整段入选，纯URL、明确引用与带空格的本地附件仍保留", () => {
    const references = new LibraryResourceReferences();
    const prose = "http://external.test 向 http://another.test 发起请求";
    references.add({
      content: [
        { text: prose },
        { text: "https://assets.test/standalone.png" },
        { text: "![图片](https://assets.test/markdown.png)" },
        { html: '<img src="https://assets.test/html.png">' },
        { url: "~/.editor/resources/本地 图片.png" },
        { url: String.raw`C:\资料库\resources\本地 图片.png` },
      ],
    });
    expect(references.values).not.toContain(prose);
    expect([...references.values]).toEqual(
      expect.arrayContaining([
        "https://assets.test/standalone.png",
        "https://assets.test/markdown.png",
        "https://assets.test/html.png",
        "~/.editor/resources/本地 图片.png",
        String.raw`C:\资料库\resources\本地 图片.png`,
      ])
    );
  });

  it("渲染端明确关联本库的审阅恢复材料与独有附件一起复制，其他提案与源文件保留", async () => {
    const recovery = "cache/content-edit/proposals/proposal_owned.json";
    await resource(
      recovery,
      JSON.stringify({ markdown: "![旧图](~/.editor/resources/proposal-only.png)" })
    );
    await resource(
      "cache/content-edit/checkpoints/checkpoint_other.json",
      JSON.stringify({ content: "![他库](~/.editor/resources/other-only.png)" })
    );
    await resource("resources/proposal-only.png", "recoverable proposal attachment");
    await resource("resources/other-only.png", "other attachment");
    const target = path.join(root, "review-moved");
    await new LibraryMigration({
      registry,
      database: libraryDatabaseFiles,
      transactionsDirectory: () => path.join(root, "transactions"),
      exclusive: async () => async () => undefined,
      adaptCandidate: async () => undefined,
      legacyInventory: { recoveryCacheFiles: [recovery] },
    }).move({ id: randomUUID(), name: a.name, locationId: a.locationId, target });
    expect(JSON.parse(await fs.readFile(path.join(target, recovery), "utf8"))).toEqual({
      markdown: "![旧图](~/.editor/resources/proposal-only.png)",
    });
    expect(await fs.readFile(path.join(target, "resources/proposal-only.png"), "utf8")).toBe(
      "recoverable proposal attachment"
    );
    expect(
      await fs
        .stat(path.join(target, "cache/content-edit/checkpoints/checkpoint_other.json"))
        .catch(() => null)
    ).toBeNull();
    expect(
      await fs.stat(path.join(target, "resources/other-only.png")).catch(() => null)
    ).toBeNull();
    expect(await fs.readFile(path.join(source, "resources/other-only.png"), "utf8")).toBe(
      "other attachment"
    );
  });

  it.each(["raw", "gzip-v1"])(
    "旧历史缓存未升级时仍能迁移%s历史独有附件，原缓存保持不变",
    async codec => {
      // 旧缓存尚未发生历史写入升级，迁移预检也必须能读取其中的原始载荷。
      const history = await image("~/.editor/resources/legacy-history.png"),
        current = await image("~/.editor/resources/current.png");
      const encode = async (bytes: Uint8Array) => {
        if (codec === "raw") return Buffer.from(bytes);
        const compressed = await compressHistoryPayload(bytes);
        if (!compressed) throw new Error("历史夹具应产生真实压缩载荷");
        return compressed;
      };
      history.getText("title").insert(0, "旧历史".repeat(500));
      const checkpoint = await encode(Y.encodeStateAsUpdate(history));
      const vector = Y.encodeStateVector(history);
      history.getText("title").insert(0, "后续编辑".repeat(500));
      const update = await encode(Y.encodeStateAsUpdate(history, vector));
      await resource("resources/legacy-history.png", "history attachment");
      await resource("resources/current.png");
      await fs.mkdir(path.dirname(stateFile()));
      const db = new Database(stateFile());
      try {
        db.exec(collaborationSql);
        db.pragma("user_version=3");
        db.exec(`CREATE TABLE library_history_backup(
        cache_id TEXT NOT NULL,sequence INTEGER NOT NULL,version_key TEXT NOT NULL,
        previous_key TEXT,target_key TEXT,checkpoint INTEGER NOT NULL,metadata TEXT NOT NULL,
        state BLOB NOT NULL${codec === "raw" ? "" : ",payload_codec TEXT NOT NULL DEFAULT 'gzip-v1'"},PRIMARY KEY(cache_id,version_key))`);
        const bytes = Buffer.from(Y.encodeStateAsUpdate(current));
        db.prepare("INSERT INTO sessions VALUES(?,?,?,?)").run(
          "own-history",
          JSON.stringify({ id: "own-history", source: { databaseName: a.name } }),
          bytes,
          sha(bytes)
        );
        const insert = db.prepare(
          "INSERT INTO library_history_backup(cache_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,state) VALUES(?,?,?,?,NULL,?,?,?)"
        );
        insert.run("own-history", 0, "base", null, 1, "{}", checkpoint);
        insert.run("own-history", 1, "edit", "base", 0, "{}", update);
      } finally {
        db.close();
        history.destroy();
        current.destroy();
      }
      const before = await fingerprintLibraryTree(source);
      const target = path.join(root, "legacy-history-moved");
      await new LibraryMigration({
        registry,
        database: libraryDatabaseFiles,
        transactionsDirectory: () => path.join(root, "transactions"),
        exclusive: async () => async () => undefined,
        adaptCandidate: async (location, candidate, destination) => {
          await adaptLibraryMetadata(location, candidate, destination);
        },
      }).move({ id: randomUUID(), name: a.name, locationId: a.locationId, target });
      expect(await fs.readFile(path.join(target, "resources/legacy-history.png"), "utf8")).toBe(
        "history attachment"
      );
      const installed = new Database(path.join(target, "local-content/content.db"), {
        readonly: true,
      });
      try {
        expect(
          installed
            .prepare("SELECT state FROM library_history_backup WHERE cache_id=? ORDER BY sequence")
            .pluck()
            .all("own-history")
        ).toEqual([checkpoint, update]);
      } finally {
        installed.close();
      }
      await verifyLibraryTree(source, before, true);
    },
    30_000
  );

  it("同步保全历史按cache身份提取，相同sequence的不同分支按版本键分别回放并读取压缩载荷", async () => {
    const db = new Database(":memory:");
    const first = await image("~/.editor/resources/saved-first.png"),
      second = await image("~/.editor/resources/saved-second.png"),
      foreign = await image("~/.editor/resources/saved-foreign.png");
    try {
      db.exec(
        "CREATE TABLE library_history_backup(cache_id TEXT,sequence INTEGER,version_key TEXT,previous_key TEXT,checkpoint INTEGER,state BLOB,payload_codec TEXT,retired INTEGER,PRIMARY KEY(cache_id,version_key))"
      );
      const insert = db.prepare(
        "INSERT INTO library_history_backup VALUES(?,0,?,NULL,1,?,'gzip-v1',0)"
      );
      for (const [id, key, doc] of [
        ["own-history", "first", first],
        ["own-history", "second", second],
        ["other-history", "foreign", foreign],
      ] as const) {
        doc.getText("title").insert(0, "压缩历史夹具".repeat(1000));
        const payload = await compressHistoryPayload(Y.encodeStateAsUpdate(doc));
        if (!payload) throw new Error("历史夹具应产生真实压缩载荷");
        insert.run(id, key, payload);
      }
      extractLegacyLibraryState(db, { location: a, documents: new Set(["own-history"]) });
      expect(
        db
          .prepare("SELECT version_key FROM library_history_backup ORDER BY version_key")
          .pluck()
          .all()
      ).toEqual(["first", "second"]);
      const references = new LibraryResourceReferences();
      scanSqliteResourceReferences(db, references);
      expect([...references.values]).toContain("~/.editor/resources/saved-first.png");
      expect([...references.values]).toContain("~/.editor/resources/saved-second.png");
      expect([...references.values]).not.toContain("~/.editor/resources/saved-foreign.png");
      db.prepare("UPDATE library_history_backup SET state=x'00' WHERE version_key='first'").run();
      expect(() => scanSqliteResourceReferences(db, new LibraryResourceReferences())).toThrow(
        /HISTORY_PAYLOAD_INVALID/
      );
    } finally {
      first.destroy();
      second.destroy();
      foreign.destroy();
      db.close();
    }
  });
  it("未绑定主库的共享房间按应用离线材料保全，不伪造来源且迁后无网络也能读缓存与草稿", async () => {
    const doc = await image("tau-collab-asset:common-offline");
    const directory = path.join(source, "collaboration");
    const store = new CollaborationLocalStore(directory);
    const bytes = Buffer.from(Y.encodeStateAsUpdate(doc));
    const identity = readDocumentIdentity(doc);
    const metadata = {
      id: identity.documentId,
      title: "离线共享房间",
      ownerId: "other-device",
      role: "editor",
      members: [],
      updatedAt: 1,
      mode: "shared",
      serverUrl: "https://collaboration.test",
      status: "active",
      pending: false,
      leaving: false,
    };
    try {
      store.db
        .prepare("INSERT INTO sessions VALUES(?,?,?,?)")
        .run(metadata.id, JSON.stringify(metadata), bytes, sha(bytes));
      store.db
        .prepare("INSERT INTO resources VALUES(?,?,?,?,?,?)")
        .run(
          "common-offline",
          metadata.id,
          "common-offline.png",
          "image/png",
          "~/.editor/resources/common-offline.png",
          1
        );
      store.db
        .prepare("INSERT INTO input_drafts VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(
          "application",
          metadata.id,
          "baseline",
          0,
          "view",
          "node",
          "text",
          JSON.stringify({ url: "~/.editor/resources/common-draft.png" }),
          "revision",
          1,
          0,
          1
        );
    } finally {
      store.db.close();
      doc.destroy();
    }
    await resource("resources/common-offline.png", "common cached image");
    await resource("resources/common-draft.png", "common draft image");
    const inventory = await collectLegacyLibraryInventory(a);
    expect(inventory.tree.files.map(file => file.relative)).toContain(
      path.normalize("resources/common-draft.png")
    );
    const target = path.join(root, "common-offline-moved");
    await new LibraryMigration({
      registry,
      database: libraryDatabaseFiles,
      transactionsDirectory: () => path.join(root, "transactions"),
      exclusive: async () => async () => undefined,
      adaptCandidate: async () => undefined,
    }).move({ id: randomUUID(), name: a.name, locationId: a.locationId, target });
    const copied = new CollaborationLocalStore(path.join(target, "collaboration"));
    try {
      expect(copied.list()[0]).toEqual(metadata);
      const loaded = copied.load(metadata.id);
      try {
        await validateNodeDocument(loaded.doc, identity);
        expect(Buffer.from(Y.encodeStateAsUpdate(loaded.doc))).toEqual(bytes);
      } finally {
        loaded.doc.destroy();
      }
      expect(copied.db.prepare("SELECT workspace_id,value FROM input_drafts").get()).toEqual({
        workspace_id: "application",
        value: JSON.stringify({ url: "~/.editor/resources/common-draft.png" }),
      });
    } finally {
      copied.db.close();
    }
    expect(await fs.readFile(path.join(target, "resources/common-offline.png"), "utf8")).toBe(
      "common cached image"
    );
    expect(await fs.readFile(path.join(target, "resources/common-draft.png"), "utf8")).toBe(
      "common draft image"
    );
    const other = await collectLegacyLibraryInventory(b);
    expect(other.tree.files.map(file => file.relative)).toContain(
      path.normalize("resources/common-offline.png")
    );
  });

  it("白板远端待提交及被拒分支独有资源均收集，按远端文档身份筛选分支和回执", async () => {
    const doc = new Y.Doc({ gc: false }),
      board = new WhiteboardModel(doc),
      db = new Database(":memory:");
    try {
      const contract = await prepareWhiteboardContract("test", {
        type: "plugin.image",
        dataVersion: 1,
        resources: [{ path: "image", kind: "image" }],
      });
      await board.installContracts({ [contract.id]: contract.contract });
      const page = board.submit([{ type: "create_page", title: "page" }], "test").createdIds[0];
      const baseline = Buffer.from(Y.encodeStateAsUpdate(doc)),
        vector = Y.encodeStateVector(doc);
      const add = (image: string) =>
        board.submit(
          [
            {
              type: "create",
              contractId: contract.id,
              parent: { kind: "page", id: page },
              geometry: { x: 0, y: 0, width: 10, height: 10, rotation: 0 },
              data: { image },
            },
          ],
          "test"
        );
      add("~/.editor/resources/remote-pending.png");
      const pending = Buffer.from(Y.encodeStateAsUpdate(doc, vector));
      const secondVector = Y.encodeStateVector(doc);
      add("~/.editor/resources/remote-rejected.png");
      const rejected = Buffer.from(Y.encodeStateAsUpdate(doc, secondVector));
      const encoded = (bytes: Uint8Array) => ({ $bytes: Buffer.from(bytes).toString("base64") });
      const confirmed = { state: encoded(baseline), protocol: { revision: sha(baseline) } };
      const operation = (bytes: Buffer) => ({
        request: { updateHash: sha(bytes) },
        update: encoded(bytes),
      });
      const branch = JSON.stringify({
        confirmed,
        pending: [operation(pending)],
        rejected: [
          {
            baseline: confirmed,
            operations: [operation(pending), operation(rejected)],
            state: encoded(Y.encodeStateAsUpdate(doc)),
          },
        ],
        blocked: true,
      });
      const own = JSON.stringify(["https://server.test", "device", "own-board"]),
        other = JSON.stringify(["https://server.test", "device", "other-board"]);
      db.exec(
        "CREATE TABLE remote_branches(scope TEXT PRIMARY KEY,value TEXT,hash TEXT); CREATE TABLE remote_receipts(scope TEXT,operation_id TEXT,value TEXT,hash TEXT)"
      );
      for (const scope of [own, other]) {
        db.prepare("INSERT INTO remote_branches VALUES(?,?,?)").run(
          scope,
          branch,
          sha(Buffer.from(branch))
        );
        db.prepare("INSERT INTO remote_receipts VALUES(?,?,?,?)").run(
          scope,
          "op",
          "{}",
          sha(Buffer.from("{}"))
        );
      }
      extractLegacyLibraryState(db, { location: a, documents: new Set(["own-board"]) });
      expect(db.prepare("SELECT scope FROM remote_branches").pluck().all()).toEqual([own]);
      expect(db.prepare("SELECT scope FROM remote_receipts").pluck().all()).toEqual([own]);
      const references = new LibraryResourceReferences();
      scanSqliteResourceReferences(db, references);
      expect([...references.values]).toContain("~/.editor/resources/remote-pending.png");
      expect([...references.values]).toContain("~/.editor/resources/remote-rejected.png");
      db.prepare("UPDATE remote_branches SET hash=?").run("0".repeat(64));
      expect(() => scanSqliteResourceReferences(db, new LibraryResourceReferences())).toThrow(
        /摘要不匹配/
      );
    } finally {
      board.dispose();
      doc.destroy();
      db.close();
    }
  });
  it("共享附件分别复制，远程缓存按引用与本地直引选子集，不带其他库和无归属文件", async () => {
    const remote = "https://assets.test/image.png?signature=%252F";
    const other = "https://assets.test/other.png";
    for (const name of [
      "resources/shared.png",
      "resources/甲 专用.png",
      "resources/乙.png",
      "resources/unknown.bin",
      "remote-resources/a.png",
      "remote-resources/b.png",
      "remote-resources/direct.png",
    ])
      await resource(name);
    changeMain(a, {
      blocks: [
        { text: "http://external.test 向 http://another.test 发起请求" },
        { text: source },
        { url: "~/.editor/resources/shared.png" },
        { url: "~/.editor/resources/甲 专用.png" },
      ],
      remote,
      attachment: "~/.editor/remote-resources/direct.png",
    });
    changeMain(b, {
      blocks: [{ url: "~/.editor/resources/shared.png" }, { url: "~/.editor/resources/乙.png" }],
      remote: other,
    });
    await resource(
      "remote_local_map.json",
      JSON.stringify({
        [remote]: path.join(source, "remote-resources/a.png"),
        [other]: "~/.editor/remote-resources/b.png",
        "https://assets.test/direct": "~/.editor/remote-resources/direct.png",
      })
    );
    await resource(
      "remote-image-cache.json",
      JSON.stringify({
        version: 7,
        entries: {
          a: {
            url: remote,
            localPath: path.join(source, "remote-resources/a.png"),
            title: "离线副本",
          },
          b: { url: other, localPath: "~/.editor/remote-resources/b.png" },
        },
      })
    );
    await resource(
      "sessions/甲/current.jsonl",
      JSON.stringify({ attachment: "~/.editor/resources/甲 专用.png" }) + "\n"
    );
    await resource("sessions/乙/other.jsonl", "{}\n");
    const before = await fingerprintLibraryTree(source);
    const migration = new LibraryMigration({
      registry,
      transactionsDirectory: () => path.join(root, "transactions"),
      database: libraryDatabaseFiles,
      exclusive: async () => async () => undefined,
      adaptCandidate: async (location, candidate, target) => {
        await adaptLibraryMetadata(location, candidate, target);
      },
    });
    const destinationA = path.join(root, "甲的新位置");
    const moved = await migration.move({
      id: randomUUID(),
      name: a.name,
      locationId: a.locationId,
      target: destinationA,
    });
    expect(moved.retainedSource).toEqual([source]);
    await verifyLibraryTree(source, before, true);
    const selected = await fingerprintLibraryTree(destinationA);
    const paths = selected.files.map(file => file.relative.replace(/\\/g, "/"));
    expect(paths).toEqual(
      expect.arrayContaining([
        "甲.db",
        "resources/shared.png",
        "resources/甲 专用.png",
        "remote-resources/a.png",
        "remote-resources/direct.png",
        "sessions/甲/current.jsonl",
      ])
    );
    expect(paths).not.toEqual(expect.arrayContaining(["乙.db"]));
    expect(paths.some(name => /(?:unknown|乙|remote-resources\/b)/.test(name))).toBe(false);
    expect(
      JSON.parse(await fs.readFile(path.join(destinationA, "remote_local_map.json"), "utf8"))
    ).toEqual({
      [remote]: path.join(destinationA, "remote-resources/a.png").replace(/\\/g, "/"),
      "https://assets.test/direct": path
        .join(destinationA, "remote-resources/direct.png")
        .replace(/\\/g, "/"),
    });
    const destinationB = path.join(root, "乙的新位置");
    await migration.move({
      id: randomUUID(),
      name: b.name,
      locationId: b.locationId,
      target: destinationB,
    });
    expect(await fs.readFile(path.join(destinationA, "resources/shared.png"))).toEqual(
      await fs.readFile(path.join(destinationB, "resources/shared.png"))
    );
    await verifyLibraryTree(source, before, true);
  });

  it("缓存二进制、历史独有附件、草稿和待上传状态随所属库提取，其他库状态不混入", async () => {
    const historyUrl = "~/.editor/resources/history-only.png";
    const draftUrl = "~/.editor/resources/draft-only.png";
    const stateUrl = "~/.editor/resources/session-only.png";
    for (const name of ["history-only", "draft-only", "session-only", "other"])
      await resource(`resources/${name}.png`);
    const historyDoc = await image(historyUrl),
      draft = await image(draftUrl),
      state = await image(stateUrl),
      other = await image("~/.editor/resources/other.png");
    await fs.mkdir(path.dirname(stateFile()));
    const db = new Database(stateFile());
    try {
      db.exec(collaborationSql);
      db.exec(documentHistorySchema);
      db.pragma("user_version=3");
      const create = (id: string, name: string, doc: Y.Doc) => {
        const bytes = Buffer.from(Y.encodeStateAsUpdate(doc));
        db.prepare("INSERT INTO sessions VALUES(?,?,?,?)").run(
          id,
          JSON.stringify({ id, source: { databaseName: name } }),
          bytes,
          sha(bytes)
        );
      };
      create("own-session", a.name, state);
      create("other-session", b.name, other);
      const history = new DocumentHistoryStore({
        exec: (sql, ...args) => {
          db.prepare(sql).run(...args);
        },
        all: <Row>(sql: string, ...args: (string | number | Uint8Array)[]) =>
          db.prepare(sql).all(...args) as Row[],
      });
      const bytes = Y.encodeStateAsUpdate(historyDoc);
      history.append("own-session", {
        operationId: randomUUID(),
        actor: { actorId: "test", actorName: "test" },
        previousRevision: sha(bytes),
        revision: "a".repeat(64),
        update: bytes,
        before: () => bytes,
        after: () => bytes,
      });
      const draftBytes = Buffer.from(Y.encodeStateAsUpdate(draft));
      db.prepare("INSERT INTO document_drafts VALUES(?,?,?,?,?,?,?,?,0)").run(
        "view",
        "甲",
        "own-session",
        "baseline",
        0,
        draftBytes,
        sha(draftBytes),
        1
      );
      db.prepare("INSERT INTO input_drafts VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(
        "甲",
        "own-session",
        "baseline",
        0,
        "view",
        "node",
        "url",
        draftUrl,
        "revision",
        1,
        0,
        123
      );
      db.prepare("INSERT INTO settings VALUES(?,?)").run(
        sourceDraftKey("view", "node", "url"),
        JSON.stringify({ value: "baseline-value", revision: "baseline-revision" })
      );
      db.prepare("INSERT INTO resources VALUES(?,?,?,?,?,?)").run(
        "pending-file",
        "own-session",
        "保留",
        "image/png",
        "~/.editor/resources/draft-only.png",
        0
      );
      db.prepare("INSERT INTO resources VALUES(?,?,?,?,?,?)").run(
        "other-file",
        "other-session",
        "其他库",
        "image/png",
        "~/.editor/resources/other.png",
        1
      );
      db.prepare("INSERT INTO settings VALUES(?,?)").run(
        "identity:https://server.test",
        JSON.stringify("private-shared-identity")
      );
      db.prepare("INSERT INTO settings VALUES(?,?)").run(
        "owner-images:own-session",
        JSON.stringify({ ref: historyUrl })
      );
    } finally {
      db.close();
      for (const doc of [historyDoc, draft, state, other]) doc.destroy();
    }
    const before = await fingerprintLibraryTree(source);
    const inventory = await collectLegacyLibraryInventory(a);
    const paths = inventory.tree.files.map(file => file.relative.replace(/\\/g, "/"));
    expect(paths).toEqual(
      expect.arrayContaining([
        "resources/history-only.png",
        "resources/draft-only.png",
        "resources/session-only.png",
      ])
    );
    expect(paths).not.toContain("resources/other.png");
    const destination = path.join(root, "installed");
    await new LibraryMigration({
      registry,
      database: libraryDatabaseFiles,
      transactionsDirectory: () => path.join(root, "transactions"),
      exclusive: async () => async () => undefined,
      adaptCandidate: async (location, candidate, target) => {
        await adaptLibraryMetadata(location, candidate, target);
      },
    }).move({ id: randomUUID(), name: a.name, locationId: a.locationId, target: destination });
    const installed = new Database(path.join(destination, "local-content/content.db"), {
      readonly: true,
    });
    try {
      expect(installed.prepare("SELECT id FROM sessions").pluck().all()).toEqual(["own-session"]);
      expect(installed.prepare("SELECT id,uploaded FROM resources").all()).toEqual([
        { id: "pending-file", uploaded: 0 },
      ]);
      expect(installed.prepare("SELECT key FROM settings ORDER BY key").pluck().all()).toEqual(
        [sourceDraftKey("view", "node", "url"), "owner-images:own-session"].sort()
      );
      expect(installed.prepare("SELECT state FROM document_drafts").pluck().get()).toBeInstanceOf(
        Buffer
      );
    } finally {
      installed.close();
    }
    await verifyLibraryTree(source, before, true);
  });

  it("缓存映射损坏或托管附件缺失时不提交，修复后同一请求可以重试", async () => {
    changeMain(a, { url: "~/.editor/resources/required.png" });
    const input = {
      id: randomUUID(),
      name: a.name,
      locationId: a.locationId,
      target: path.join(root, "installed"),
    };
    const migration = new LibraryMigration({
      registry,
      database: libraryDatabaseFiles,
      transactionsDirectory: () => path.join(root, "transactions"),
      exclusive: async () => async () => undefined,
      adaptCandidate: async () => undefined,
    });
    await expect(migration.move(input)).rejects.toThrow(/不可读取/);
    expect(registry.location(a.name).root).toBe(source);
    await resource("resources/required.png");
    await resource("remote_local_map.json", "{bad");
    await expect(migration.move(input)).rejects.toThrow();
    expect(registry.location(a.name).root).toBe(source);
    await resource("remote_local_map.json", "{}");
    await migration.move(input);
    expect(await fs.readFile(path.join(input.target, "resources/required.png"), "utf8")).toBe(
      "resources/required.png"
    );
  });

  it("在线视频按提供方的缓存身份拆分，同提供方的其他视频不复制且不下载", async () => {
    const db = new Database(path.join(source, a.name));
    try {
      db.prepare("INSERT INTO video_notes(create_time,update_time,meta_info) VALUES(1,1,?)").run(
        JSON.stringify({ type: "plugin.video", id: "own", quality: "high" })
      );
    } finally {
      db.close();
    }
    await resource("online-video-cache/own.mp4");
    await resource("online-video-cache/other.mp4");
    await resource(
      "online-video-cache.json",
      JSON.stringify({
        "own-key": {
          providerId: "plugin.video",
          localPath: path.join(source, "online-video-cache/own.mp4"),
          title: "own",
        },
        "other-key": {
          providerId: "plugin.video",
          localPath: path.join(source, "online-video-cache/other.mp4"),
          title: "other",
        },
      })
    );
    vi.stubGlobal("fetch", () => {
      throw new Error("迁移不能重新下载缓存");
    });
    await expect(collectLegacyLibraryInventory(a)).rejects.toThrow(/确认缓存身份/);
    const inventory = await collectLegacyLibraryInventory(a, {
      videoCacheId: async target => {
        expect(target).toEqual({ providerId: "plugin.video", ref: { id: "own", quality: "high" } });
        return "own-key";
      },
    });
    const paths = inventory.tree.files.map(file => file.relative.replace(/\\/g, "/"));
    expect(paths).toContain("online-video-cache/own.mp4");
    expect(paths).not.toContain("online-video-cache/other.mp4");
    expect(Object.keys(inventory.cacheFiles["online-video-cache.json"] as object)).toEqual([
      "own-key",
    ]);
  });

  it("无法归属的非空状态表阻止提取，事务回滚保留所有行", () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE future_state(payload BLOB); INSERT INTO future_state VALUES(x'00ff');");
      expect(() => extractLegacyLibraryState(db, { location: a, documents: new Set() })).toThrow(
        /尚无归属/
      );
      expect(db.prepare("SELECT hex(payload) FROM future_state").pluck().get()).toBe("00FF");
    } finally {
      db.close();
    }
  });

  it("旧默认模型复制到本库，自选外部模型保持原地址且其他库的默认模型仍在", async () => {
    const oldModels = registry.modelDirectory(a.name, "transcription");
    await fs.mkdir(path.join(oldModels, "runtime-packages", "whisper"), { recursive: true });
    await fs.writeFile(
      path.join(oldModels, "runtime-packages", "whisper", "main.exe"),
      "downloaded-runtime"
    );
    await fs.writeFile(path.join(oldModels, "ggml-model.bin"), "original-weights");
    const external = path.join(root, "shared-custom-embedding");
    await fs.mkdir(external);
    await fs.writeFile(path.join(external, "weights.bin"), "external-weights");
    await registry.setModelDirectory(a.name, a.locationId, "embedding", null, external);
    const target = path.join(root, "installed");
    await new LibraryMigration({
      registry,
      database: libraryDatabaseFiles,
      transactionsDirectory: () => path.join(root, "transactions"),
      exclusive: async () => async () => undefined,
      adaptCandidate: async () => undefined,
    }).move({ id: randomUUID(), name: a.name, locationId: a.locationId, target });
    expect(await fs.readFile(path.join(target, "models", "ggml-model.bin"), "utf8")).toBe(
      "original-weights"
    );
    expect(
      await fs.readFile(
        path.join(target, "models", "runtime-packages", "whisper", "main.exe"),
        "utf8"
      )
    ).toBe("downloaded-runtime");
    expect(registry.modelDirectory(a.name, "transcription")).toBe(path.join(target, "models"));
    expect(registry.modelDirectory(a.name, "embedding")).toBe(external);
    expect(registry.modelDirectory(b.name, "transcription")).toBe(oldModels);
    expect(await fs.readFile(path.join(oldModels, "ggml-model.bin"), "utf8")).toBe(
      "original-weights"
    );
    expect(await fs.readFile(path.join(external, "weights.bin"), "utf8")).toBe("external-weights");
    expect(registry.sessionDatabasePath(a.name)).toBe(path.join(source, a.name));
  });

  it("发布候选后原模型继续更新，重试保全旧候选并复制新模型", async () => {
    const oldModels = registry.modelDirectory(a.name, "transcription");
    await fs.mkdir(oldModels, { recursive: true });
    await fs.writeFile(path.join(oldModels, "weights.bin"), "v1");
    const input = {
      id: randomUUID(),
      name: a.name,
      locationId: a.locationId,
      target: path.join(root, "installed"),
    };
    const migrate = () =>
      new LibraryMigration({
        registry,
        database: libraryDatabaseFiles,
        transactionsDirectory: () => path.join(root, "transactions"),
        exclusive: async () => async () => undefined,
        adaptCandidate: async () => undefined,
      });
    const fail = vi
      .spyOn(registry, "commitMove")
      .mockRejectedValueOnce(new Error("registry unavailable"));
    await expect(migrate().move(input)).rejects.toThrow("registry unavailable");
    fail.mockRestore();
    await fs.writeFile(path.join(oldModels, "weights.bin"), "v2-newer-model");
    const moved = await migrate().move(input);
    expect(await fs.readFile(path.join(input.target, "models", "weights.bin"), "utf8")).toBe(
      "v2-newer-model"
    );
    expect(moved.retainedCandidates.length).toBeGreaterThan(0);
    expect(
      await fs.readFile(path.join(moved.retainedCandidates[0], "models", "weights.bin"), "utf8")
    ).toBe("v1");
    expect(await fs.readFile(path.join(oldModels, "weights.bin"), "utf8")).toBe("v2-newer-model");
  });

  it.each([false, true])(
    "迁库复制旧共用运行包，离线自选模型盘=%s，失败后程序更新可重新复制",
    async offlineOverride => {
      const bin = path.join(root, "profile", "bin");
      await fs.mkdir(path.join(bin, "Faster-Whisper-XXL"), { recursive: true });
      await fs.writeFile(path.join(bin, "faster-whisper.exe"), "cpu-before");
      await fs.writeFile(
        path.join(bin, "Faster-Whisper-XXL/faster-whisper-xxl.exe"),
        "gpu-program"
      );
      await fs.writeFile(path.join(bin, "Faster-Whisper-XXL/dependency.dll"), "gpu-dependency");
      await fs.writeFile(path.join(bin, "ffmpeg.exe"), "shared-program");
      const external = path.join(root, "offline-custom-models");
      if (offlineOverride) {
        await fs.mkdir(external);
        await registry.setModelDirectory(a.name, a.locationId, "transcription", null, external);
        await fs.rename(external, external + "-disconnected");
      }
      const request = {
        id: randomUUID(),
        name: a.name,
        locationId: a.locationId,
        target: path.join(root, "runtime-moved"),
      };
      const migrate = () =>
        new LibraryMigration({
          registry,
          database: libraryDatabaseFiles,
          transactionsDirectory: () => path.join(root, "transactions"),
          exclusive: async () => async () => undefined,
          adaptCandidate: async () => undefined,
        });
      const fault = vi
        .spyOn(registry, "commitMove")
        .mockRejectedValueOnce(new Error("registry unavailable"));
      await expect(migrate().move(request)).rejects.toThrow("registry unavailable");
      fault.mockRestore();
      await fs.writeFile(path.join(bin, "faster-whisper.exe"), "cpu-updated");
      const moved = await migrate().move(request);
      const assets = new RuntimeAssets(registry);
      const configured = registry.modelDirectory(a.name, "transcription");
      expect(configured).toBe(offlineOverride ? external : path.join(request.target, "models"));
      expect(
        await fs.readFile(
          assets.executable(moved.location, configured, "faster-whisper-cpu", "faster-whisper.exe"),
          "utf8"
        )
      ).toBe("cpu-updated");
      expect(
        await fs.readFile(
          assets.executable(
            moved.location,
            configured,
            "faster-whisper-xxl",
            "Faster-Whisper-XXL/faster-whisper-xxl.exe"
          ),
          "utf8"
        )
      ).toBe("gpu-program");
      expect(
        await fs.readFile(
          path.join(
            request.target,
            "models/runtime-packages/faster-whisper-xxl/Faster-Whisper-XXL/dependency.dll"
          ),
          "utf8"
        )
      ).toBe("gpu-dependency");
      expect(
        await fs.readFile(
          path.join(
            moved.retainedCandidates[0],
            "models/runtime-packages/faster-whisper-cpu/faster-whisper.exe"
          ),
          "utf8"
        )
      ).toBe("cpu-before");
      expect(await fs.readFile(path.join(bin, "ffmpeg.exe"), "utf8")).toBe("shared-program");
      expect(await fs.stat(external).catch(() => null)).toBeNull();
    }
  );

  it("归档压缩历史仍按可恢复版本收集资源，损坏摘要会失败", async () => {
    const doc = await image("~/.editor/resources/archived.png");
    const db = new Database(":memory:");
    try {
      db.exec(
        "CREATE TABLE content_history_versions(document_id TEXT,sequence INTEGER,version_key TEXT,previous_key TEXT,checkpoint INTEGER,payload BLOB,payload_codec TEXT,retired INTEGER)"
      );
      const bytes = Buffer.from(Y.encodeStateAsUpdate(doc));
      const compressed = await compressHistoryPayload(bytes);
      db.prepare("INSERT INTO content_history_versions VALUES('doc',0,'key',NULL,1,?,?,0)").run(
        compressed ?? bytes,
        compressed ? "gzip-v1" : "raw"
      );
      const references = new LibraryResourceReferences();
      scanSqliteResourceReferences(db, references);
      expect(references.values.has("~/.editor/resources/archived.png")).toBe(true);
      db.prepare("UPDATE content_history_versions SET payload=x'00',payload_codec='gzip-v1'").run();
      expect(() => scanSqliteResourceReferences(db, new LibraryResourceReferences())).toThrow(
        /HISTORY_PAYLOAD_INVALID/
      );
    } finally {
      doc.destroy();
      db.close();
    }
  });

  it("本机白板没有共享meta时仍扫描已删除元素，未完成安装候选独有资源也被保留", async () => {
    const doc = new Y.Doc({ gc: false }),
      board = new WhiteboardModel(doc),
      db = new Database(":memory:");
    try {
      const contract = await prepareWhiteboardContract("test", {
        type: "plugin.image",
        dataVersion: 1,
        resources: [{ path: "image", kind: "image" }],
      });
      await board.installContracts({ [contract.id]: contract.contract });
      const page = board.submit([{ type: "create_page", title: "本机页" }], "test").createdIds[0];
      const id = board.submit(
        [
          {
            type: "create",
            contractId: contract.id,
            parent: { kind: "page", id: page },
            geometry: { x: 0, y: 0, width: 100, height: 100, rotation: 0 },
            data: { image: "~/.editor/resources/deleted-board.png" },
          },
        ],
        "test"
      ).createdIds[0];
      board.submit([{ type: "remove_nodes", ids: [id] }], "test");
      expect(doc.share.has("meta")).toBe(false);
      const bytes = Buffer.from(Y.encodeStateAsUpdate(doc));
      db.exec(
        "CREATE TABLE whiteboard_documents(state BLOB); CREATE TABLE migrations(record TEXT)"
      );
      db.prepare("INSERT INTO whiteboard_documents VALUES(?)").run(bytes);
      db.prepare("INSERT INTO migrations VALUES(?)").run(
        JSON.stringify({
          plan: {
            kind: "whiteboard",
            prepared: { candidate: bytes.toString("base64") },
            fingerprint: { candidateHash: sha(bytes) },
          },
        })
      );
      const references = new LibraryResourceReferences();
      scanSqliteResourceReferences(db, references);
      expect(references.values.has("~/.editor/resources/deleted-board.png")).toBe(true);
      db.prepare(
        "UPDATE migrations SET record=json_set(record,'$.plan.fingerprint.candidateHash',?)"
      ).run("0".repeat(64));
      expect(() => scanSqliteResourceReferences(db, new LibraryResourceReferences())).toThrow(
        /摘要不匹配/
      );
    } finally {
      board.dispose();
      doc.destroy();
      db.close();
    }
  });
});

it("旧共享导入账本按来源分别提取，其他库与原账本仍可继续撤销", async () => {
  const history = new ImportHistory(path.join(source, "import-history.sqlite"));
  let migrated: ImportHistory | undefined;
  try {
    for (const [location, run, id] of [
      [a, "run-a", 1],
      [b, "run-b", 2],
    ] as const) {
      if (!location.sourceId) throw new Error("fixture source missing");
      history.begin(run, location.sourceId);
      history.add(run, { kind: "article", id, sourceId: location.sourceId, createdAt: 1 });
    }
    const target = path.join(root, "with-import-history");
    await new LibraryMigration({
      registry,
      database: libraryDatabaseFiles,
      transactionsDirectory: () => path.join(root, "transactions"),
      exclusive: async () => async () => undefined,
      adaptCandidate: async (...args) => {
        await adaptLibraryMetadata(...args);
      },
    }).move({ id: randomUUID(), name: a.name, locationId: a.locationId, target });
    migrated = new ImportHistory(path.join(target, "import-history.sqlite"));
    if (!a.sourceId || !b.sourceId) throw new Error("fixture source missing");
    expect(migrated.page("run-a", a.sourceId, 0).map(row => row.receipt.id)).toEqual([1]);
    expect(() => migrated?.count("run-b", b.sourceId ?? "")).toThrow("另一份");
    expect(history.count("run-a", a.sourceId)).toBe(1);
    expect(history.count("run-b", b.sourceId)).toBe(1);
  } finally {
    migrated?.close();
    history.close();
  }
});
