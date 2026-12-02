import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  bytesToBase64,
  base64ToBytes,
  createInitialNodeDocument,
  NodeTree,
  readNodeDocument,
  readDocumentIdentity,
  type ContentNode,
} from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { ContentSaveSnapshot, normalizeContentStateRead } from "../content-document-state";
import { LocalContentPreparation, prepareLocalContent } from "../content-preparation";
import { LocalContentCheckpoint } from "../local-content-checkpoint";
import { registerContentWriter } from "../contentWriteCoordinator";
import { localContentCacheId } from "../load-local-content";
import { localContentNative } from "./content-state-native";
import type { ContentDetailResponse } from "../../types";
import type { CachedContentSession, LocalCachePreparationEntry } from "../tauri";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { LocalDatabaseBackground } from "../../app/LocalDatabaseBackground";
import { writeFileSync } from "node:fs";
import {
  prepareHistoryCachePrefix,
  type ContentCacheReceipt,
} from "../content-history-preparation";

const native = localContentNative();
type Cache = {
  metadata: CachedContentSession;
  state: string;
  updates: string[];
  revision: string;
  inputDrafts: unknown[];
  documentDrafts?: unknown[];
};
const io = vi.hoisted(() => ({
  active: true,
  caches: new Map<string, Cache>(),
  beforeRead: undefined as (() => void | Promise<void>) | undefined,
  afterSave: undefined as (() => void) | undefined,
  beforeSave: undefined as ((id: number) => void) | undefined,
  page: vi.fn(),
  cachePage: vi.fn(),
  beforeConfirm: undefined as (() => void) | undefined,
  history: vi.fn(),
}));
const context = { database: "library", generation: "generation", version: 0 };
const cleanup: (() => void)[] = [];
// 协同投影模块的冷加载属于夹具准备，避免超时任务越过下一用例的状态重置。
beforeAll(async () => {
  await import("@tau/editor-collab");
});
function required<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("测试夹具缺少必要状态");
  return value;
}
function deferred() {
  let resolve: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve: () => resolve() };
}
vi.mock("../content-write-context", () => ({
  captureContentWriteContext: async () => {
    if (!io.active) throw new Error("DATABASE_REPLACED: changed");
    return { database: "library", generation: "generation", version: 0 };
  },
  assertContentWriteContext: () => {
    if (!io.active) throw new Error("DATABASE_REPLACED: changed");
  },
}));
vi.mock("../tauri", () => ({
  prepareContentHistory: (...args: unknown[]) => io.history(...args),
  prepareOperationBackgroundPage: async () => ({
    phase: "idle",
    afterId: "0",
    hasMore: false,
    prepared: 0,
    recovered: 0,
  }),
  getContentDetail: (id: number) => native.load(id),
  readContentState: (detail: ContentDetailResponse) => native.read(detail),
  updateContent: async (...args: Parameters<typeof native.save>) => {
    io.beforeSave?.(args[0].contentId);
    const result = await native.save(...args);
    io.afterSave?.();
    return result;
  },
  readContentPreparationPage: (...args: unknown[]) => io.page(...args),
  readLocalCachePreparationPage: (...args: unknown[]) => io.cachePage(...args),
  confirmPreparedContentCache: async (
    _context: unknown,
    detail: ContentDetailResponse,
    receipt: ContentCacheReceipt
  ) => {
    io.beforeConfirm?.();
    const stored = native.cacheReceipts.get(receipt.cacheId),
      cache = io.caches.get(receipt.cacheId),
      head = await native.load(detail.contentId);
    if (
      !cache ||
      cache.revision !== receipt.cacheRevision ||
      stored?.cacheRevision !== receipt.cacheRevision ||
      stored.stateHash !== detail.stateHash ||
      head.stateHash !== detail.stateHash ||
      cache.inputDrafts.length ||
      cache.documentDrafts?.length
    )
      return false;
    if (cache.metadata.pending) {
      cache.metadata.pending = false;
      cache.revision += "-confirmed";
    }
    return true;
  },
  collabReadCache: async (id: string) => {
    await io.beforeRead?.();
    return structuredClone(io.caches.get(id) ?? null);
  },
  collabWriteCache: async (payload: { documentId: string } & Cache) => {
    io.caches.set(payload.documentId, payload);
    return "changed";
  },
  collabDiscardCache: async (id: string) => {
    io.caches.delete(id);
  },
}));

beforeEach(() => {
  native.reset();
  io.active = true;
  io.caches.clear();
  io.beforeRead = undefined;
  io.afterSave = undefined;
  io.beforeSave = undefined;
  io.page.mockReset();
  io.cachePage.mockReset();
  io.cachePage.mockResolvedValue({ entries: [], after: "", hasMore: false });
  io.beforeConfirm = undefined;
  io.history.mockReset().mockResolvedValue({ phase: "prepared", prepared: true });
});
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function fixture(id = 7, initial = false, install = true) {
  const entry = await prepareContentContract("fixture.paragraph", {
    type: "paragraph",
    kind: "block",
    dataVersion: 1,
  });
  const contracts = { [entry.id]: entry.contract };
  const content: ContentNode[] = [
    {
      type: "paragraph",
      collabId: "p",
      tauContract: entry.id,
      children: [{ type: "formatted", text: "原文" }],
    },
  ];
  let head: ContentDetailResponse = {
    contentId: id,
    createTime: 1,
    updateTime: 1,
    count: 2,
    card: null,
    documentId: `document-${id}`,
    librarySourceId: "source",
    revision: "original",
    contracts,
    content: content as ContentDetailResponse["content"],
    documentTitle: "原始标题",
  };
  const doc = await createInitialNodeDocument(
    { sourceId: "source", documentId: required(head.documentId), revision: "original" },
    { title: "原始标题", content, bannerBg: "", bannerPosition: "center" },
    contracts
  );
  cleanup.push(() => doc.destroy());
  await native.read(head);
  if (initial) {
    const baseHash = `initial:${JSON.stringify(["source", head.documentId])}`;
    const state = await normalizeContentStateRead(
      {
        initial: {
          id: id.toString(16).padStart(32, "0"),
          baseHash,
          kind: "initial",
          payload: JSON.stringify({
            sourceId: "source",
            documentId: head.documentId,
            revision: head.revision,
            title: "原始标题",
            content,
            contracts,
          }),
        },
        intents: [
          {
            id: (id + 100).toString(16).padStart(32, "0"),
            baseHash,
            kind: "title",
            payload: JSON.stringify({ before: "原始标题", after: "后台标题", time: 1 }),
          },
        ],
      },
      { sourceId: "source", documentId: required(head.documentId) }
    );
    head = {
      ...head,
      documentTitle: "后台标题",
      stateIntent: (id + 100).toString(16).padStart(32, "0"),
    };
    native.stageInitial(head, required(state));
  } else if (install) {
    const snapshot = ContentSaveSnapshot.capture(doc, head, context),
      prepared = await snapshot.prepare();
    head = await native.save({ ...prepared, snapshot, writeContext: context, count: 2 });
  }
  return { doc, head };
}
function cache(doc: Y.Doc, head: ContentDetailResponse) {
  const identity = readDocumentIdentity(doc),
    id = localContentCacheId(head, context);
  const metadata: CachedContentSession = {
    id,
    mode: "local",
    title: doc.getText("title").toString(),
    ownerId: "local",
    role: "owner",
    status: "active",
    members: [],
    updatedAt: 1,
    serverUrl: "",
    connection: "connected",
    pending: true,
    leaving: false,
    baselineId: identity.baselineId,
    epoch: identity.epoch,
    source: {
      databaseName: "library",
      contentId: head.contentId,
      contentCreatedAt: 1,
      librarySourceId: "source",
      contentDocumentId: required(head.documentId),
      projectionRevision: required(head.revision),
      generation: context.generation,
    },
  };
  io.caches.set(id, {
    metadata,
    state: bytesToBase64(Y.encodeStateAsUpdate(doc)),
    updates: [],
    revision: "cache-1",
    inputDrafts: [],
  });
  return id;
}

function cacheEntry(id: string): LocalCachePreparationEntry {
  const source = required(required(io.caches.get(id)).metadata.source);
  return {
    cacheId: id,
    contentId: source.contentId,
    librarySourceId: required(source.librarySourceId),
    documentId: required(source.contentDocumentId),
    createdAt: source.contentCreatedAt,
  };
}

function expectCachePayloadsPreserved(before: Map<string, Cache>) {
  expect(io.caches.size).toBe(before.size);
  for (const [id, value] of before) {
    const after = required(io.caches.get(id));
    expect({
      ...after,
      revision: value.revision,
      metadata: { ...after.metadata, pending: value.metadata.pending },
    }).toEqual(value);
  }
}
async function savedText(id = 7) {
  const head = await native.load(id),
    state = await native.read(head);
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, base64ToBytes(required(state).state));
    return {
      text: readNodeDocument(doc).content[0].children?.[0].text,
      title: doc.getText("title").toString(),
    };
  } finally {
    doc.destroy();
  }
}

it("首次后台意图无页面完成转换，保留同基线缓存输入且仅确认已保存提示", async () => {
  const { doc, head } = await fixture(7, true),
    tree = new NodeTree(doc);
  tree.insertText("p", 0, "缓存输入", {});
  tree.dispose();
  cache(doc, head);
  const before = structuredClone(io.caches);
  expect(await prepareLocalContent(7, context)).toMatchObject({
    status: "prepared",
    pending: false,
  });
  expect(await savedText()).toEqual({ text: "缓存输入原文", title: "后台标题" });
  expectCachePayloadsPreserved(before);
  expect(required(io.caches.get(localContentCacheId(head, context))).metadata.pending).toBe(false);
  expect((await native.load(7)).stateIntent).toBeNull();
});

it("从未建立检查点的新正文可直接准备，后台不创建一份竞争缓存", async () => {
  const { doc } = await fixture(7, false, false);
  expect(await prepareLocalContent(7, context)).toMatchObject({
    status: "prepared",
    pending: false,
  });
  const saved = required(await native.read(await native.load(7)));
  expect(base64ToBytes(saved.state)).toEqual(Y.encodeStateAsUpdate(doc));
  expect(io.caches.size).toBe(0);
});

it("正文已保存但历史水位等待时保留待处理提示，历史提交失败后可按原正文重试", async () => {
  const { doc, head } = await fixture();
  cache(doc, head);
  io.history.mockResolvedValueOnce({ phase: "pending", prepared: false });
  expect(await prepareLocalContent(7, context)).toMatchObject({
    status: "prepared",
    pending: true,
  });
  const saved = await native.load(7),
    before = structuredClone(io.caches);
  io.history.mockRejectedValueOnce(new Error("history transaction interrupted"));
  await expect(prepareLocalContent(7, context)).rejects.toThrow("history transaction interrupted");
  expect(await native.load(7)).toEqual(saved);
  expectCachePayloadsPreserved(before);
  expect(await prepareLocalContent(7, context)).toMatchObject({
    status: "prepared",
    pending: false,
  });
});

it("历史前缀证明包含仅删除输入，旧主库不能确认未保存的删除而合入后保留准确缓存修订", async () => {
  const { doc, head } = await fixture(),
    id = cache(doc, head);
  const cached = required(io.caches.get(id)),
    before = required(await native.read(head)),
    tree = new NodeTree(doc),
    vector = Y.encodeStateVector(doc);
  tree.deleteText("p", 0, 1, {});
  tree.dispose();
  cached.updates.push(bytesToBase64(Y.encodeStateAsUpdate(doc, vector)));
  cached.revision = "delete-prefix";
  const access = {
    readState: async () => before,
    readCache: async () => cached,
    check: () => undefined,
  };
  expect(await prepareHistoryCachePrefix(head, context, access)).toBeUndefined();
  const snapshot = ContentSaveSnapshot.capture(doc, head, context, { base: before }),
    saved = await native.save({
      snapshot,
      writeContext: context,
      count: 0,
      ...(await snapshot.prepare()),
    });
  const state = required(await native.read(saved));
  expect(
    await prepareHistoryCachePrefix(saved, context, { ...access, readState: async () => state })
  ).toEqual({ cacheId: id, cacheRevision: "delete-prefix" });
  expect(cached.updates).toHaveLength(1);
  const changed = {
    ...cached,
    metadata: {
      ...cached.metadata,
      source: { ...cached.metadata.source, generation: "previous-generation" },
    },
  };
  await expect(
    prepareHistoryCachePrefix(saved, context, {
      ...access,
      readState: async () => state,
      readCache: async () => changed,
    })
  ).rejects.toThrow("缓存来源已变化");
});

it("活跃编辑器使用已有写入者冲刷，后到输入仍显示待保存", async () => {
  const { doc, head } = await fixture();
  const tree = new NodeTree(doc);
  cleanup.push(() => tree.dispose());
  let dirty = true;
  cleanup.push(
    registerContentWriter("source", required(head.documentId), {
      flush: async () => {
        const snapshot = ContentSaveSnapshot.capture(doc, await native.load(7), context, {
            base: (await native.read(await native.load(7))) ?? undefined,
          }),
          prepared = await snapshot.prepare();
        await native.save({ ...prepared, snapshot, writeContext: context, count: 2 });
        tree.insertText("p", 0, "晚到", {});
        return true;
      },
      clean: () => !dirty,
    })
  );
  tree.insertText("p", 0, "已捕获", {});
  expect(await prepareLocalContent(7, context)).toMatchObject({
    status: "prepared",
    pending: true,
  });
  expect((await savedText()).text).toBe("已捕获原文");
  expect(readNodeDocument(doc).content[0].children?.[0].text).toBe("晚到已捕获原文");
  dirty = false;
});

it("活跃文档先原位接纳后台标题，再保存未投影输入，不等页面重载", async () => {
  const { doc, head } = await fixture(7, true);
  const tree = new NodeTree(doc);
  const check = () => {
    if (!io.active) throw new Error("DATABASE_REPLACED");
  };
  const checkpoint = new LocalContentCheckpoint(
    doc,
    { ...head, documentTitle: "原始标题", stateIntent: null },
    null,
    context,
    {
      assertActive: check,
      load: () => native.load(7),
      read: detail => native.read(detail),
      flush: async () => {
        check();
      },
      observed: async () => {
        check();
      },
    }
  );
  cleanup.push(() => {
    checkpoint.dispose();
    tree.dispose();
  });
  cleanup.push(
    registerContentWriter("source", required(head.documentId), {
      receive: async detail => {
        await checkpoint.receive(detail);
        return true;
      },
      flush: async () => {
        await checkpoint.save(native.save);
        return !checkpoint.dirty;
      },
      clean: () => !checkpoint.dirty,
    })
  );
  tree.insertText("p", 0, "尚未保存", {});
  expect(await prepareLocalContent(7, context)).toMatchObject({
    status: "prepared",
    pending: false,
  });
  expect(await savedText()).toEqual({ text: "尚未保存原文", title: "后台标题" });
  expect(doc.getText("title").toString()).toBe("后台标题");
  expect(readNodeDocument(doc).content[0].children?.[0].text).toBe("尚未保存原文");
});

it.each([false, true])(
  "不明旧缓存保持原样，后台不代替用户丢弃或重种，首次状态：%s",
  async initial => {
    const { doc, head } = await fixture(7, initial),
      id = cache(doc, head);
    required(required(io.caches.get(id)).metadata.source).contentDocumentId = "old-document";
    const before = structuredClone(io.caches);
    await expect(prepareLocalContent(7, context)).rejects.toThrow();
    expect(io.caches).toEqual(before);
    expect(await native.load(7)).toEqual(head);
  }
);

it("读取期间新视图接管时停止后台候选，原检查点和缓存保持不变", async () => {
  const { doc, head } = await fixture();
  cache(doc, head);
  const before = structuredClone(io.caches);
  io.beforeRead = () => {
    cleanup.push(
      registerContentWriter("source", required(head.documentId), {
        flush: async () => true,
        clean: () => true,
      })
    );
  };
  await expect(prepareLocalContent(7, context)).rejects.toThrow();
  expect(await native.load(7)).toEqual(head);
  expect(io.caches).toEqual(before);
});

it("丢失提交回执后可重新读取准备，不重复正文或确认缓存草稿", async () => {
  const { doc, head } = await fixture(7, true),
    id = cache(doc, head);
  required(io.caches.get(id)).inputDrafts.push({ value: "未完成输入" });
  const before = structuredClone(io.caches);
  io.afterSave = () => {
    io.afterSave = undefined;
    throw new Error("receipt lost");
  };
  await expect(prepareLocalContent(7, context)).rejects.toThrow("receipt lost");
  const committed = await native.load(7);
  expect(await prepareLocalContent(7, context)).toMatchObject({
    status: "prepared",
    pending: true,
  });
  expect(await native.load(7)).toEqual(committed);
  expect(io.caches).toEqual(before);
});

it("只有缓存输入的关闭正文也会被发现，保存后退出待处理队列", async () => {
  const { doc, head } = await fixture(),
    tree = new NodeTree(doc);
  tree.insertText("p", 0, "离线", {});
  tree.dispose();
  const id = cache(doc, head);
  io.page.mockResolvedValue({ contentIds: [], after: 0, hasMore: false });
  io.cachePage.mockImplementation(async () => ({
    entries: required(io.caches.get(id)).metadata.pending ? [cacheEntry(id)] : [],
    after: id,
    hasMore: false,
  }));
  const worker = new LocalContentPreparation();
  expect(await worker.flush(context)).toMatchObject([
    { contentId: 7, cacheId: id, status: "prepared", pending: false },
  ]);
  expect(await savedText()).toEqual({ text: "离线原文", title: "原始标题" });
  expect(await worker.flush(context)).toEqual([]);
});

it("无内容变化也能耐久记录缓存前缀，丢确认后重试不重复正文", async () => {
  const { doc, head } = await fixture(),
    id = cache(doc, head);
  io.afterSave = () => {
    io.afterSave = undefined;
    throw new Error("receipt lost");
  };
  await expect(prepareLocalContent(7, context)).rejects.toThrow("receipt lost");
  expect(native.cacheReceipts.get(id)).toMatchObject({
    cacheRevision: "cache-1",
    stateHash: head.stateHash,
  });
  expect(required(io.caches.get(id)).metadata.pending).toBe(true);
  expect(await prepareLocalContent(7, context)).toMatchObject({ pending: false });
  expect(await native.load(7)).toEqual(head);
  expect(required(io.caches.get(id)).metadata.pending).toBe(false);
});

it.each(["update", "input", "document"])("确认前后到的 %s 不会被旧缓存前缀确认", async kind => {
  const { doc, head } = await fixture(),
    id = cache(doc, head);
  let before: Cache | undefined;
  io.beforeConfirm = () => {
    io.beforeConfirm = undefined;
    const current = required(io.caches.get(id));
    if (kind === "update") {
      const tree = new NodeTree(doc);
      tree.insertText("p", 0, "后来", {});
      tree.dispose();
      current.updates.push(bytesToBase64(Y.encodeStateAsUpdate(doc)));
      current.revision = "cache-2";
    } else if (kind === "input") current.inputDrafts.push({ value: "未完成输入" });
    else current.documentDrafts = [{ state: "未完成结构编辑" }];
    before = structuredClone(current);
  };
  expect(await prepareLocalContent(7, context)).toMatchObject({ pending: true });
  expect(required(io.caches.get(id))).toEqual(before);
  expect((await savedText()).text).toBe("原文");
  if (kind === "update") {
    expect(await prepareLocalContent(7, context)).toMatchObject({ pending: false });
    expect((await savedText()).text).toBe("后来原文");
  }
});

it("同轮重复工作只保存一次，错误缓存身份不隐藏同正文的异常项", async () => {
  const { doc, head } = await fixture(7, true),
    id = cache(doc, head);
  const wrong = { ...cacheEntry(id), cacheId: "alternate-cache" };
  io.page.mockResolvedValue({ contentIds: [7], after: 7, hasMore: false });
  io.cachePage.mockResolvedValue({
    entries: [cacheEntry(id), wrong],
    after: wrong.cacheId,
    hasMore: false,
  });
  let saves = 0;
  io.beforeSave = () => {
    saves++;
  };
  expect(await new LocalContentPreparation().flush(context)).toMatchObject([
    { contentId: 7, cacheId: id, status: "prepared" },
    {
      contentId: 7,
      cacheId: wrong.cacheId,
      status: "failed",
      error: expect.stringContaining("CONTENT_SOURCE_CONFLICT"),
    },
  ]);
  expect(saves).toBe(1);
});

it("单篇损坏不阻断后续项，停止批次不消费尚未提交的意图", async () => {
  const first = await fixture(7, true);
  const second = await fixture(8, true);
  cache(first.doc, first.head);
  cache(second.doc, second.head);
  required(io.caches.get(localContentCacheId(first.head, context))).state = "invalid";
  io.page.mockResolvedValue({ contentIds: [7, 8], after: 8, hasMore: false });
  const worker = new LocalContentPreparation();
  expect(await worker.flush(context)).toMatchObject([
    { contentId: 7, status: "failed" },
    { contentId: 8, status: "prepared" },
  ]);
  expect((await native.load(7)).stateIntent).toBe(first.head.stateIntent);
  expect((await native.load(8)).stateIntent).toBeNull();
  io.beforeRead = () => {
    worker.stop();
  };
  await expect(worker.flush(context)).rejects.toThrow();
  expect((await native.load(7)).stateIntent).toBe(first.head.stateIntent);
});

it("切换资料库取消在途读取，不向新资料库提交旧候选", async () => {
  const { doc, head } = await fixture(7, true);
  cache(doc, head);
  const before = structuredClone(io.caches);
  io.beforeRead = () => {
    io.active = false;
  };
  await expect(prepareLocalContent(7, context)).rejects.toThrow("DATABASE_REPLACED");
  expect(await native.load(7)).toEqual(head);
  expect(io.caches).toEqual(before);
});

it("应用后台暂停处理，返回前台后无需页面就处理持久队列", async () => {
  await fixture(7, true);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  io.page.mockResolvedValue({ contentIds: [7], after: 7, hasMore: false });
  vi.useFakeTimers();
  const host = document.createElement("div"),
    root = createRoot(host);
  try {
    await act(async () => {
      root.render(createElement(LocalDatabaseBackground, { database: "library" }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect((await native.load(7)).stateHash).toBeUndefined();
    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await vi.waitFor(async () => expect((await native.load(7)).stateIntent).toBeNull());
    });
    expect(await savedText()).toEqual({ text: "原文", title: "后台标题" });
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

it.runIf(process.env.TAU_CONTENT_STRESS === "1")(
  "移动后台准备压力保留缓存、仅删除与故障意图，重建任务后完成独立文档",
  async () => {
    const ids = Array.from({ length: 64 }, (_, index) => index + 7),
      expected = new Map<number, string>();
    for (const id of ids) {
      const { doc, head } = await fixture(id, id % 2 === 1),
        tree = new NodeTree(doc);
      if (id % 3 === 0) {
        tree.deleteText("p", 0, 1, {});
        expected.set(id, "文");
      } else {
        const prefix = `[${id}]👩‍💻`;
        tree.insertText("p", 0, prefix, {});
        expected.set(id, `${prefix}原文`);
      }
      tree.dispose();
      cache(doc, head);
    }
    const before = structuredClone(io.caches),
      entered = deferred(),
      release = deferred();
    let first = true;
    io.page.mockImplementation(async (_context, options) => {
      if (first) {
        first = false;
        entered.resolve();
        await release.promise;
      }
      const pending: number[] = [];
      for (const id of ids)
        if ((await native.load(id)).stateIntent && id > options.after) pending.push(id);
      return {
        contentIds: pending.slice(0, options.limit),
        after: pending.slice(0, options.limit).at(-1) ?? options.after,
        hasMore: pending.length > options.limit,
      };
    });
    io.cachePage.mockImplementation(async (_context, options) => {
      const pending = [...io.caches.entries()]
        .filter(([id, value]) => value.metadata.pending && id > options.after)
        .map(([id]) => id)
        .sort();
      const selected = pending.slice(0, options.limit);
      return {
        entries: selected.map(cacheEntry),
        after: selected.at(-1) ?? options.after,
        hasMore: pending.length > options.limit,
      };
    });
    io.beforeSave = id => {
      if (id === 13) throw new Error("storage temporarily unavailable");
    };
    let worker = new LocalContentPreparation();
    const firstFlush = worker.flush(context),
      secondFlush = worker.flush(context);
    await entered.promise;
    let finished = false;
    void secondFlush.then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    release.resolve();
    await Promise.all([firstFlush, secondFlush]);
    for (let pass = 0; pass < 24; pass++) {
      if (pass === 2) {
        worker.stop();
        worker = new LocalContentPreparation();
      }
      await worker.flush(context);
      const ready = await Promise.all(
        ids
          .filter(id => id !== 13)
          .map(async id => {
            const head = await native.load(id);
            return (
              !head.stateIntent &&
              !required(io.caches.get(localContentCacheId(head, context))).metadata.pending
            );
          })
      );
      if (ready.every(Boolean)) break;
    }
    expect((await native.load(13)).stateHash).toBeUndefined();
    expect((await native.load(13)).stateIntent).not.toBeNull();
    for (const id of ids.filter(id => id !== 13))
      expect(
        required(io.caches.get(localContentCacheId(await native.load(id), context))).metadata
          .pending
      ).toBe(false);
    io.beforeSave = undefined;
    worker.stop();
    worker = new LocalContentPreparation();
    expect(await worker.flush(context)).toMatchObject([
      { contentId: 13, status: "prepared", pending: false },
    ]);
    for (const id of ids) {
      expect(await savedText(id)).toEqual({
        text: expected.get(id),
        title: id % 2 === 1 ? "后台标题" : "原始标题",
      });
      const committed = await native.load(id);
      expect(await prepareLocalContent(id, context)).toMatchObject({
        status: "prepared",
        stateHash: committed.stateHash,
        pending: false,
      });
      expect(await native.load(id)).toEqual(committed);
    }
    expectCachePayloadsPreserved(before);
    writeFileSync(
      "../../output/replica-business/cache-prefix-pressure-summary.json",
      JSON.stringify(
        {
          documents: ids.length,
          cacheOnlyDocuments: ids.filter(id => id % 2 === 0).length,
          deletionOnlyDocuments: ids.filter(id => id % 3 === 0).length,
          isolatedPrecommitFailure: 13,
          workerRecreations: 2,
          cachePayloadsUnchanged: true,
          onlyConfirmedPendingHintsChanged: true,
          scope:
            "actual Yjs and mobile preparation; simulated IPC persistence, not phone or native write acceptance",
          fullObjectiveComplete: false,
        },
        null,
        2
      )
    );
  },
  120000
);
