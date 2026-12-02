import {
  prepareWhiteboardContract,
  prepareContentContract,
} from "@tau/db-schema/content-contracts";
import { ContentDocumentTable } from "../../tables/content-document";
// @vitest-environment node
import Database from "better-sqlite3";
import * as Y from "yjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { WhiteboardModel, createWhiteboardDocument } from "@tau/collaboration";
import { CollaborationAssetService } from "../../collaboration/asset-service";
import { CollaborationLocalStore } from "../../collaboration/local-store";
import { ContentIdentityTable } from "../../tables/content-identity";
import { must } from "../../../test-support";
const state = vi.hoisted(() => ({
  dir: "",
  assets: null as CollaborationAssetService | null,
  assetStore: null as CollaborationLocalStore | null,
  databases: new Map<string, Database.Database>(),
  windowToDatabase: new Map<number, string>(),
  handlers: new Map<string, (...args: any[]) => any>(),
  windows: [] as any[],
  sent: [] as { owner: number; channel: string; data: any }[],
}));
// 此处验证耐久 HTTP 编排；真实推送连接由 realtime.test.ts 覆盖。
vi.mock("../realtime", () => ({
  WhiteboardRealtime: class {
    publishDocument() {}
    presence() {}
    dispose() {}
  },
}));
vi.mock("electron", () => ({
  app: { on: vi.fn(), off: vi.fn() },
  ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => state.handlers.set(name, fn) },
  BrowserWindow: {
    getAllWindows: () => state.windows,
    fromId: (id: number) => state.windows.find(w => w.id === id),
    fromWebContents: (sender: unknown) => state.windows.find(w => w.webContents === sender),
  },
}));
vi.mock("../local-state", () => ({
  openWhiteboardState: () => ({
    store: must(state.assetStore, "state.assetStore"),
    assets: must(state.assets, "state.assets"),
  }),
}));
vi.mock("../../../module-init/ModuleInitManager", () => ({
  default: { initModule: async () => ({ success: true }) },
}));
vi.mock("../../collaboration", () => ({
  default: {
    documentClient: vi.fn(),
  },
}));
vi.mock("../../database", () => ({
  default: {
    databases: state.databases,
    windowToDatabase: state.windowToDatabase,
    getDatabase: (name: string) => state.databases.get(name),
    onDatabaseConnected: vi.fn(() => vi.fn()),
    formatDatabaseName: (name: string) => name.replace(/\.db$/, ""),
  },
}));
vi.mock("../../../utils/PathUtil", () => ({ default: { getAppDir: () => state.dir } }));
vi.mock("../../tables/data-table", () => ({
  default: { incrementRefCount: vi.fn(), remove: vi.fn() },
}));
vi.mock("../../tables/white-board-content", () => ({
  default: { incrementRefCount: vi.fn(), deleteWhiteboard: vi.fn() },
}));
let service: import("../index").WhiteboardDocumentsModule | undefined;
let source: Y.Doc;
beforeEach(async () => {
  vi.resetModules();
  state.dir = mkdtempSync(join(tmpdir(), "whiteboard-ipc-"));
  state.assetStore = new CollaborationLocalStore(join(state.dir, "asset-store"));
  state.assets = new CollaborationAssetService(state.assetStore, state.dir, async () => {
    throw new Error("测试不允许联网");
  });
  state.handlers.clear();
  state.sent = [];
  state.windowToDatabase.clear();
  state.databases.clear();
  const db = new Database(":memory:");
  db.exec(schema);
  ContentIdentityTable.establishBaseline(db);
  state.databases.set("A", db);
  state.windows = [1, 2].map(id => ({
    id,
    isDestroyed: () => false,
    once: vi.fn(),
    webContents: {
      isDestroyed: () => false,
      on: vi.fn(),
      send: (channel: string, data: unknown) => state.sent.push({ owner: id, channel, data }),
    },
  }));
  state.windowToDatabase.set(1, "A");
  state.windowToDatabase.set(2, "A");
  const { WhiteboardDocumentsModule } = await import("../index");
  service = new WhiteboardDocumentsModule();
  await service.init();
  source = new Y.Doc();
  const model = new WhiteboardModel(source);
  model.submit([{ type: "create_page", title: "页" }], null);
});
afterEach(() => {
  service?.shutdown();
  source?.destroy();
  state.databases.forEach(db => db.close());
  if (state.assetStore?.db.open) state.assetStore.db.close();
  rmSync(state.dir, { recursive: true, force: true });
});
const event = (owner: number) => ({ sender: state.windows.find(w => w.id === owner).webContents });
const call = (name: string, owner: number, ...args: unknown[]) =>
  must(
    state.handlers.get(`whiteboard-document:${name}`),
    "state.handlers.get(`whiteboard-document:${nam..."
  )(event(owner), ...args);
const resourceBytes = async (owner: number, leaseId: string, reference: string) => {
  const file = await call("resource-info", owner, leaseId, reference);
  return call("resource-read", owner, leaseId, reference, {
    offset: 0,
    length: file.size,
    version: file.version,
  });
};
function savedFile(name: string, bytes: Uint8Array) {
  const directory = join(state.dir, "resources");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  writeFileSync(path, bytes);
  return path;
}
async function opened() {
  const created = await call("create", 1, "A", "doc", Y.encodeStateAsUpdate(source), "board");
  return Promise.all([
    call("open", 1, "A", created.contentIds[0], "a"),
    call("open", 2, "A", created.contentIds[0], "b"),
  ]);
}
const requests = () => state.sent.filter(event => event.channel === "whiteboard-document:drain");

it("未打开文档的历史持有尚未建立时保守阻止实体回收", async () => {
  const created = await call("create", 1, "A", "doc", Y.encodeStateAsUpdate(source), "board");
  const { hasDurableEntityHold } = await import("../../durable-entity-holds");
  const db = must(state.databases.get("A"), "state.databases.get('A')");
  expect(hasDurableEntityHold(db, "whiteboard-content", 900)).toBe(true);
  await call("open", 1, "A", created.contentIds[0], "a");
  expect(hasDurableEntityHold(db, "whiteboard-content", 900)).toBe(false);
});

it("共享候选按标题检索整块白板，已共享的不再列出", async () => {
  const created = await call("create", 1, "A", "doc", Y.encodeStateAsUpdate(source), "board");
  must(state.databases.get("A"), "state.databases")
    .prepare("UPDATE white_boards SET title=? WHERE id=?")
    .run("产品路线图", created.boardId);
  expect(call("share-candidates", 1, "A", "路线")).toEqual([
    {
      boardId: created.boardId,
      title: "产品路线图",
      documentId: "doc",
      contentId: created.contentIds[0],
      pages: 1,
    },
  ]);
  expect(call("share-candidates", 1, "A", "")).toHaveLength(1);
  // LIKE 通配符按字面匹配
  expect(call("share-candidates", 1, "A", "%")).toEqual([]);
  must(state.assetStore, "state.assetStore").set("whiteboard-binding:A:doc", {
    serverUrl: "https://collab.test",
    documentId: "room",
  });
  expect(call("share-candidates", 1, "A", "路线")).toEqual([]);
});
it("切库屏障阻止新打开，全部持有者确认后才释放旧租约", async () => {
  const [a, b] = await opened();
  const { prepareDurableDocuments } = await import("../../durable-document-lifecycle");
  const pending = prepareDurableDocuments({ databaseName: "A", reason: "database-change" });
  await expect(call("open", 1, "A", 1, "late")).rejects.toThrow("关闭或切库");
  await vi.waitFor(() => expect(requests()).toHaveLength(2));
  for (const request of requests()) await call("drained", request.owner, request.data.requestId);
  const drain = await pending;
  drain.commit();
  expect(() => call("snapshot", 1, a.leaseId)).toThrow("视图不属于");
  expect(() => call("snapshot", 2, b.leaseId)).toThrow("视图不属于");
});
it.each(["failed", "aborted"] as const)(
  "保存 %s 后迟到的成功回执不能再次封住活跃视图",
  async mode => {
    const [, b] = await opened();
    const { prepareDurableDocuments } = await import("../../durable-document-lifecycle");
    const controller = new AbortController();
    const pending = prepareDurableDocuments({
      databaseName: "A",
      reason: "database-change",
      signal: controller.signal,
    });
    const failed = expect(pending).rejects.toThrow(
      mode === "failed" ? "DURABLE_DOCUMENT_FAILED: 保存失败" : "保存已取消"
    );
    await vi.waitFor(() => expect(requests()).toHaveLength(2));
    const [first, second] = requests();
    if (mode === "failed") await call("drained", first.owner, first.data.requestId, "保存失败");
    else controller.abort(new Error("保存已取消"));
    await failed;
    await call("drained", second.owner, second.data.requestId);
    const client = new Y.Doc();
    Y.applyUpdate(client, b.state);
    const model = new WhiteboardModel(client),
      updates: Uint8Array[] = [];
    client.on("update", update => updates.push(update));
    model.submit([{ type: "edit_title", edit: { offset: 0, remove: 0, text: "继续" } }], {});
    await expect(
      call("append", 2, b.leaseId, "after-cancel", Y.mergeUpdates(updates))
    ).resolves.toMatchObject({ revision: 1 });
    client.destroy();
  }
);
it("窗口不能提交、关闭或确认另一窗口的租约", async () => {
  const [, b] = await opened();
  expect(() => call("release", 1, b.leaseId)).toThrow("不属于");
  const { prepareDurableDocuments } = await import("../../durable-document-lifecycle");
  const pending = prepareDurableDocuments({ windowId: 2, reason: "window-close" });
  await vi.waitFor(() => expect(requests()).toHaveLength(1));
  const request = requests()[0];
  await call("drained", 1, request.data.requestId);
  expect(call("snapshot", 2, b.leaseId).leaseId).toBe(b.leaseId);
  await call("drained", 2, request.data.requestId);
  const drain = await pending;
  drain.rollback();
  expect(call("snapshot", 2, b.leaseId).leaseId).toBe(b.leaseId);
});
it("未绑定共享基线的本机白板不能隐式打开远端房间", async () => {
  const [a] = await opened();
  await expect(call("remote-open", 1, a.leaseId, "https://collab.example")).rejects.toThrow(
    "首次发布"
  );
});
it("远端接口复用窗口持有，旧本机代次不能以新代次发送", async () => {
  const doc = await createWhiteboardDocument(
    { documentId: "remote", baselineId: "base", epoch: 0 },
    Y.encodeStateAsUpdate(source)
  );
  const created = await call("create", 1, "A", "local", Y.encodeStateAsUpdate(doc), "board");
  const local = await call("open", 1, "A", created.contentIds[0], "a");
  const client = (await import("../../collaboration")).default.documentClient;
  vi.mocked(client).mockReturnValue({
    serverTime: () => Date.now(),
    identity: async () => ({ id: "actor" }),
  } as any);
  const remote = await import("../remote");
  let epoch = 0;
  const session = {
    snapshot: () => ({
      rejected: [],
      pending: [],
      blocked: false,
      confirmed: {
        state: Y.encodeStateAsUpdate(doc),
        protocol: { id: "remote", baselineId: "base", epoch, version: 3 },
      },
    }),
    stage: vi.fn(async () => "operation"),
    flush: vi.fn(async () => {}),
    synchronize: vi.fn(async () => {}),
  };
  vi.spyOn(remote, "openWhiteboardRemoteSession").mockResolvedValue(session as any);
  try {
    await call("remote-open", 1, local.leaseId, "https://collab.example");
    await expect(call("remote-sync", 2, local.leaseId)).rejects.toThrow("不属于");
    expect(state.handlers.has("whiteboard-document:remote-stage")).toBe(false);
    expect(state.handlers.has("whiteboard-document:remote-cancel")).toBe(false);
    epoch = 1;
    expect((await call("remote-sync", 1, local.leaseId)).requiresRebind).toBe(true);
    expect(session.stage).not.toHaveBeenCalled();
    expect(call("snapshot", 1, local.leaseId).state).toEqual(local.state);
  } finally {
    vi.restoreAllMocks();
    doc.destroy();
  }
});

it("稳定外部引用只解析当前来源，不能误读本机同号实体或跨窗口切库", () => {
  must(state.databases.get("A"), "state.databases")
    .prepare("INSERT INTO articles(id,create_time,update_time,title) VALUES(9,1,1,'文章')")
    .run();
  const reference = call("reference-entity", 1, "A", "article", 9);
  expect(call("resolve-entity", 1, "A", reference)).toBe(9);
  expect(call("resolve-entity", 1, "A", { ...reference, sourceId: "another-source" })).toBeNull();
  state.windowToDatabase.set(2, "B");
  expect(() => call("resolve-entity", 2, "A", reference)).toThrow("旧资料库");
});
it("已存储的媒体按文档登记为不透明引用，错误窗口和已关闭租约不能读取", async () => {
  const created = await call(
    "create",
    1,
    "A",
    "resource-board",
    Y.encodeStateAsUpdate(source),
    "board"
  );
  const view = await call("open", 1, "A", created.contentIds[0], "resource-view");
  const bytes = new Uint8Array([1, 2, 3]);
  const path = savedFile("photo.png", bytes);
  const reference = await call("resource-prepare", 1, view.leaseId, path);
  expect(reference).toMatch(/^tau-collab-local:/);
  expect(await resourceBytes(1, view.leaseId, reference)).toEqual(bytes);
  await expect(resourceBytes(2, view.leaseId, reference)).rejects.toThrow("窗口");
  await expect(call("resource-resolve", 1, view.leaseId, "/private/file")).rejects.toThrow(
    "资源标识"
  );
  await call("release", 1, view.leaseId);
  await expect(resourceBytes(1, view.leaseId, reference)).rejects.toThrow();
});
it.each([false, true])("大于协作附件限额的视频仍可在白板登记和复制（共享=%s）", async shared => {
  // 用户反馈：未共享白板插入大视频被协作配额拒绝，且没有失败提示。
  const [left] = await opened();
  const created = await call("create", 1, "A", "target", Y.encodeStateAsUpdate(source), "board");
  const right = await call("open", 1, "A", created.contentIds[0], "target");
  if (shared)
    must(state.assetStore, "state.assetStore").set(
      `whiteboard-binding:A:${left.identity.documentId}`,
      { serverUrl: "https://collab.test", documentId: "room" }
    );
  const path = savedFile("video.mp4", new Uint8Array([1, 2, 3]));
  const size = 25 * 1024 * 1024 + 1;
  truncateSync(path, size);
  const reference = await call("resource-prepare", 1, left.leaseId, path);
  expect(await call("resource-resolve", 1, left.leaseId, reference)).toBe(path);
  const copied = await call(
    "resource-import",
    1,
    right.leaseId,
    left.identity.documentId,
    reference
  );
  expect(statSync(await call("resource-resolve", 1, right.leaseId, copied)).size).toBe(size);
  const file = await call("resource-info", 1, left.leaseId, reference);
  expect(file.size).toBe(size);
  expect(
    await call("resource-read", 1, left.leaseId, reference, {
      offset: 0,
      length: 3,
      version: file.version,
    })
  ).toEqual(new Uint8Array([1, 2, 3]));
  expect(
    await call("resource-read", 1, left.leaseId, reference, {
      offset: size - 1,
      length: 1,
      version: file.version,
    })
  ).toEqual(new Uint8Array([0]));
});
it("导出分块拒绝越界、文件变化和切库后的旧租约", async () => {
  const [view] = await opened();
  const path = savedFile("original.bin", new Uint8Array([1, 2, 3]));
  const reference = await call("resource-prepare", 1, view.leaseId, path);
  const file = await call("resource-info", 1, view.leaseId, reference);
  const range = { offset: 0, length: 3, version: file.version };
  await expect(call("resource-read", 2, view.leaseId, reference, range)).rejects.toThrow("窗口");
  await expect(
    call("resource-read", 1, view.leaseId, reference, { ...range, offset: 2 })
  ).rejects.toThrow("越界");
  await expect(
    call("resource-read", 1, view.leaseId, reference, { ...range, length: 2 * 1024 * 1024 })
  ).rejects.toThrow("范围");
  writeFileSync(path, new Uint8Array([4, 5, 6, 7]));
  await expect(call("resource-read", 1, view.leaseId, reference, range)).rejects.toThrow("变化");
  state.windowToDatabase.set(1, "B");
  await expect(call("resource-read", 1, view.leaseId, reference, range)).rejects.toThrow(
    "旧资料库"
  );
});
it("外部存储地址保持原地址，不能登记私有文件或带凭据的地址", async () => {
  const [view] = await opened();
  const external = "https://storage.test/video.mp4";
  expect(await call("resource-prepare", 1, view.leaseId, external)).toBe(external);
  const privateFile = join(state.dir, "setting.json");
  writeFileSync(privateFile, "PRIVATE_FIXTURE");
  await expect(call("resource-prepare", 1, view.leaseId, privateFile)).rejects.toThrow("资源目录");
  await expect(
    call("resource-prepare", 1, view.leaseId, "https://user:password@storage.test/video.mp4")
  ).rejects.toThrow();
});
it("跨文档复制资产重新登记，源不可访问时目标文档保持原样", async () => {
  const first = await call(
    "create",
    1,
    "A",
    "asset-source",
    Y.encodeStateAsUpdate(source),
    "board"
  );
  const second = await call(
    "create",
    1,
    "A",
    "asset-target",
    Y.encodeStateAsUpdate(source),
    "board"
  );
  const left = await call("open", 1, "A", first.contentIds[0], "left");
  const right = await call("open", 1, "A", second.contentIds[0], "right");
  const bytes = new Uint8Array([9, 8, 7]);
  const original = await call("resource-prepare", 1, left.leaseId, savedFile("photo.png", bytes));
  const copy = await call("resource-import", 1, right.leaseId, left.identity.documentId, original);
  expect(copy).not.toBe(original);
  expect(await resourceBytes(1, right.leaseId, copy)).toEqual(bytes);
  await expect(resourceBytes(1, right.leaseId, original)).rejects.toThrow();
  const before = await call("snapshot", 1, right.leaseId);
  await expect(
    call("resource-import", 1, right.leaseId, "unopened-source", original)
  ).rejects.toThrow("有权访问");
  expect((await call("snapshot", 1, right.leaseId)).state).toEqual(before.state);
});

it("显式复制板内正文创建独立身份和契约，不改写原正文或扩大引用权限", async () => {
  const model = new WhiteboardModel(source);
  const contract = await prepareWhiteboardContract("host.whiteboard", {
    type: "richtext",
    dataVersion: 1,
    structure: { text: "richtext" },
  });
  const paragraph = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const [id] = model.submit(
    [
      {
        type: "create",
        contractId: contract.id,
        geometry: { x: 0, y: 0, width: 100, height: 60, rotation: 0 },
        data: {},
        body: [{ type: "paragraph", tauContract: paragraph.id, children: [{ text: "板内正文" }] }],
        parent: { kind: "page", id: model.read().pages[0].id },
      },
    ],
    null,
    [contract, paragraph]
  ).createdIds;
  const before = model.read();
  const created = await call("create", 1, "A", "body-copy", Y.encodeStateAsUpdate(source), "board");
  const view = await call("open", 1, "A", created.contentIds[0], "body-view");
  const contentId = await call("copy-content", 1, view.leaseId, id);
  const db = must(state.databases.get("A"), "state.databases.get('A')"),
    copy = must(
      ContentDocumentTable.read(db, contentId),
      "ContentDocumentTable.read(db, contentId)"
    );
  expect(copy.content[0].children?.[0].text).toBe("板内正文");
  expect(copy.content[0].collabId).not.toBe(
    (before.pages[0].children[0].body as { collabId: string }[])[0].collabId
  );
  expect(copy.contracts[String(copy.content[0].tauContract)]).toBeTruthy();
  expect(db.prepare("SELECT ref_count FROM contents WHERE id=?").get(contentId)).toEqual({
    ref_count: 0,
  });
  expect(model.read()).toEqual(before);
  model.dispose();
});
