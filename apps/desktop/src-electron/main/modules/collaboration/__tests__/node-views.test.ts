// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import { createNodeDocument } from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { CollaborationLocalStore } from "../local-store";
import { CollaborationAssetService } from "../asset-service";
import { ContentLocalState } from "../content-local-state";
import { registerCollaborationIpc } from "../ipc-controller";
import type { CollaborationIpcContext, RuntimeSession } from "../types";
import { must } from "../../../test-support";

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>());
vi.mock("electron", () => ({
  ipcMain: {
    handle: (key: string, handler: (...args: any[]) => any) => handlers.set(key, handler),
  },
  BrowserWindow: {
    fromWebContents: (sender: { id: number }) => ({ ...sender, isDestroyed: () => false }),
  },
  app: {},
}));
const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach(run => run());
  handlers.clear();
});

it("本机视图经真实 IPC 和协作库保存，重开保留且不产生文档增量", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-node-view-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  let cache = new CollaborationLocalStore(directory),
    state = new ContentLocalState(cache.db);
  cleanup.push(() => cache.db.close());
  const definition = await prepareContentContract("tau.tabs", {
    type: "tabs",
    kind: "block",
    dataVersion: 1,
  });
  const doc = await createNodeDocument(
    { documentId: "stable", baselineId: "base", epoch: 1 },
    {
      title: "",
      bannerBg: "",
      bannerPosition: "center",
      content: [
        { type: "tabs", collabId: "tabs", tauContract: definition.id, children: [{ text: "" }] },
      ],
    },
    { [definition.id]: definition.contract }
  );
  const awareness = new Awareness(doc);
  cleanup.push(() => {
    awareness.destroy();
    doc.destroy();
  });
  const session = {
    doc,
    awareness,
    info: {
      id: "room",
      mode: "local",
      source: { databaseName: "library", contentDocumentId: "stable" },
    },
  } as RuntimeSession;
  const context = {
    store: cache,
    contentState: state,
    views: new Map(),
    requireSession: () => session,
    databaseForEvent: () => ({ name: "library" }),
    state: () => ({ nickname: "作者", deviceId: "device" }),
    presenceSnapshot: (current: RuntimeSession) =>
      encodeAwarenessUpdate(current.awareness, [...current.awareness.getStates().keys()]),
  } as unknown as CollaborationIpcContext;
  registerCollaborationIpc(context);
  const event = { sender: { id: 1 } };
  const snapshot = await must(
    handlers.get("collaboration:subscribe"),
    "handlers.get('collaboration:subscribe')"
  )(event, "room", "view");
  expect(snapshot.documentIdentity).toEqual({
    documentId: "stable",
    baselineId: "base",
    epoch: 1,
  });
  expect(snapshot.session.id).toBe("room");
  const before = Y.encodeStateAsUpdate(doc);
  expect(handlers.has("collaboration:private-node")).toBe(false);
  expect(handlers.has("collaboration:set-tab-active")).toBe(false);
  expect(
    must(handlers.get("collaboration:node-view"), "handlers.get('collaboration:node-view')")(
      event,
      "view",
      "tabs",
      { activeKey: "second" }
    )
  ).toEqual({ activeKey: "second" });
  expect(() =>
    must(handlers.get("collaboration:node-view"), "handlers.get('collaboration:node-view')")(
      { sender: { id: 2 } },
      "view",
      "tabs",
      {
        activeKey: "other",
      }
    )
  ).toThrow("视图");
  expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  cache.db.close();
  cache = new CollaborationLocalStore(directory);
  state = new ContentLocalState(cache.db);
  context.store = cache;
  context.contentState = state;
  registerCollaborationIpc(context);
  expect(
    (
      await must(
        handlers.get("collaboration:subscribe"),
        "handlers.get('collaboration:subscribe')"
      )(event, "room", "next")
    ).nodeViews
  ).toEqual({
    tabs: { activeKey: "second" },
  });
});

it("共享资源转换绑定视图，公网地址不触发上传，本地资产排队且迟到结果不放行", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-content-resource-"));
  const store = new CollaborationLocalStore(join(directory, "collaboration"));
  cleanup.push(() => {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const assets = new CollaborationAssetService(store, directory, async () => {
    throw new Error("资源登记不能联网");
  });
  const resourceDirectory = join(directory, "resources");
  mkdirSync(resourceDirectory);
  const session = {
    info: {
      id: "room",
      mode: "shared",
      role: "owner",
      serverUrl: "https://collab.test",
      status: "active",
    },
    provider: { detach: vi.fn() },
  } as unknown as RuntimeSession;
  const view = { documentId: "room", windowId: 1 };
  const flushResources = vi.fn(async () => {});
  const context = {
    store: {},
    views: new Map([["view", view]]),
    requireSession: () => session,
    findSession: () => session,
    assets,
    changed: vi.fn(),
    flushResources,
  } as unknown as CollaborationIpcContext;
  registerCollaborationIpc(context);
  expect(handlers.has("collaboration:upload-resource")).toBe(false);
  const prepare = must(
    handlers.get("collaboration:prepare-resource"),
    "handlers.get('collaboration:prepare-resource')"
  );
  const event = { sender: { id: 1 } };
  const remote = "https://images.test/compressed.webp";
  await expect(prepare({ sender: { id: 2 } }, "view", remote)).rejects.toThrow("视图");
  await expect(prepare(event, "view", remote)).resolves.toBe(remote);
  expect(flushResources).not.toHaveBeenCalled();
  expect(must(session.provider, "session.provider").detach).not.toHaveBeenCalled();

  const local = join(resourceDirectory, "compressed.webp");
  writeFileSync(local, "SAVED_IMAGE");
  await expect(prepare(event, "view", local)).resolves.toMatch(/^tau-collab-asset:/);
  expect(must(session.provider, "session.provider").detach).toHaveBeenCalledTimes(1);
  expect(flushResources).toHaveBeenCalledTimes(1);

  session.info.role = "editor";
  await expect(prepare(event, "view", remote)).resolves.toBe(remote);
  // 正文的视频与大附件都不能因协作附件配额阻止插入。
  const size = 25 * 1024 * 1024 + 1;
  for (const name of ["clip.mp4", "recording.wav"]) {
    const path = join(resourceDirectory, name);
    writeFileSync(path, "SAVED_MEDIA");
    truncateSync(path, size);
    const reference = await prepare(event, "view", path);
    expect(reference).toMatch(/^tau-collab-local:/);
    expect(statSync(await assets.resolveReference("", "room", reference)).size).toBe(size);
  }

  vi.spyOn(assets, "prepareReference").mockImplementationOnce(async () => {
    context.views.delete("view");
    return "tau-collab-asset:late";
  });
  await expect(prepare(event, "view", local)).rejects.toThrow("会话已变化");
});

it("粘贴中的本地文件必须属于真实来源正文，不能借图片契约读取私有路径", async () => {
  const image = await prepareContentContract("tau.image", {
    type: "image",
    dataVersion: 1,
    kind: "block",
    isVoid: true,
    resources: [{ path: "url", kind: "image" }],
  });
  const shareDocument = vi.fn();
  const session = { info: { id: "target", mode: "shared", serverUrl: "https://test" } };
  const context = {
    store: {},
    views: new Map([["view", { documentId: "target", windowId: 1 }]]),
    requireSession: () => session,
    findSession: () => undefined,
    assets: { shareDocument },
  } as unknown as CollaborationIpcContext;
  registerCollaborationIpc(context);
  await expect(
    must(
      handlers.get("collaboration:prepare-fragment"),
      "handlers.get('collaboration:prepare-fragment')"
    )(
      { sender: { id: 1 } },
      "view",
      "forged-source",
      [
        {
          type: "image",
          collabId: "image",
          tauContract: image.id,
          url: "~/.editor/setting.json",
          children: [{ text: "" }],
        },
      ],
      { [image.id]: image.contract }
    )
  ).rejects.toThrow("原文档");
  expect(shareDocument).not.toHaveBeenCalled();
});
