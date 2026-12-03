// @vitest-environment node
import { listArchivesForUrls } from "../browser-companion/clip-archives";
import {
  validateClipStartParams,
  validateClipUploadImageParams,
} from "../browser-companion/clip-input";
import { EventEmitter } from "node:events";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const env = vi.hoisted(() => ({
  window: null as {
    isDestroyed: () => boolean;
    webContents: EventEmitter & { id: number; send: (channel: string, payload: unknown) => void };
  } | null,
  db: null as Database.Database | null,
  other: null as Database.Database | null,
  current: "A",
  directory: "",
  preparation: undefined as Promise<void> | undefined,
}));
vi.mock("../../services/library-storage/host", () => ({
  libraryExecution: { optionalPaths: () => undefined },
  libraryRegistry: {
    location: () => ({
      root: env.directory,
      name: "A",
      locationId: "location",
      historicalRoots: [],
    }),
  },
}));
vi.mock("../../services/content-execution", () => ({
  contentExecutor: {
    execute: async (request: { input: { nodes: unknown } }) => {
      await env.preparation;
      return { content: request.input.nodes };
    },
  },
}));
vi.mock("../vibe-learning-index-queue", () => ({
  default: { addTask: vi.fn(() => ({ accepted: true, reason: "queued_new" })) },
}));
vi.mock("electron");
vi.mock("../../windows/main-window", () => ({
  getMainWindows: () => (env.window ? [env.window] : []),
}));
vi.mock("../user-setting", () => ({ default: { getSettingSnapshot: async () => ({}) } }));
vi.mock("../../services/library-storage/request", () => ({
  fileContextForEvent: () => ({
    databaseName: env.current,
    connectionId: "original",
    locationId: "location",
    directory: env.directory,
    home: "/home",
  }),
}));
vi.mock("../database", () => ({
  default: {
    getCurrentDatabase: () => (env.current === "A" ? env.db : env.other),
    notifyExternalWrite: vi.fn(),
    getDatabase: (name: string) => (name === "B" ? env.other : env.db),
    commandConnection: () => ({ connectionId: "original" }),
  },
}));
vi.mock("../video-note-index-queue");
import {
  ClipRendererBridge,
  assertClipTarget,
  taskDatabase,
  type ClipTask,
} from "../browser-companion/clip";
import { prepareClipTask, saveClipTask } from "../browser-companion/clip-save";
import ResourceTable from "../tables/vibe-learning-resource";
import ContentTable from "../tables/content";
import WebPageTable from "../tables/web-page";
import type { ClipStartParams } from "@tau/shared/browser-companion";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(schema);
  env.db = db;
  env.other = new Database(":memory:");
  env.other.exec(schema);
  env.current = "A";
  env.preparation = undefined;
  env.directory = mkdtempSync(join(tmpdir(), "tau-clip-test-"));
});
afterEach(() => {
  db.close();
  env.other?.close();
  rmSync(env.directory, { recursive: true, force: true });
});
const params: ClipStartParams = {
  contextId: "context",
  taskId: "task",
  url: "https://page.test/a",
  title: "Page",
  html: "<p>body</p>",
  target: "card",
  engine: "smart",
};

it("删除或不存在的归档端点不会进入已剪藏列表、详情和站点统计", () => {
  WebPageTable.touch(db, params.url, "Page");
  db.prepare(
    "INSERT INTO entity_lineage (src_kind,src_id,dst_kind,dst_id,relation,create_time) VALUES ('web-page',?,'article','999','clipped_from',1)"
  ).run(params.url);
  expect(
    WebPageTable.listPages(db, { sort: "recent", offset: 0, limit: 50, archived: true }).items
  ).toEqual([]);
  expect(listArchivesForUrls(db, [params.url]).get(params.url)).toBeUndefined();
  expect(WebPageTable.listSites(db)).toEqual([]);
});

it("仅相关且存活的归档允许更新，目录必须位于所选项目树", () => {
  db.prepare(
    "INSERT INTO project(id,title,children,create_time,update_time) VALUES (1,'A','[]',1,1)"
  ).run();
  expect(() => assertClipTarget(db, { ...params, updateEntityId: 1 })).toThrow("不属于本页");
  expect(() =>
    assertClipTarget(db, { ...params, target: "project", projectId: 1, parentProjectItemId: 77 })
  ).toThrow("不属于该项目");
});

it("非法笔记和伪造图片在业务写入前拒绝，原连接被替换后任务失效", () => {
  expect(() =>
    validateClipStartParams({ ...params, noteNodes: [{ text: "invalid root" }] })
  ).toThrow("顶层必须是元素");
  expect(() =>
    validateClipUploadImageParams({
      contextId: "scope",
      dataBase64: "not base64!",
      mimeType: "image/png",
      fileName: "x.html",
    })
  ).toThrow();
  const task = { context: { databaseName: "A", connectionId: "replaced" } } as ClipTask;
  expect(() => taskDatabase(task)).toThrow("原资料库连接已失效");
  expect(db.prepare("SELECT COUNT(*) FROM cards").pluck().get()).toBe(0);
});

const paragraph = (text: string) => [
  { type: "paragraph", children: [{ type: "formatted", text }] },
];
const taskFor = (target: ClipStartParams["target"], updateEntityId?: number): ClipTask => ({
  owner: "owner",
  senderId: 1,
  time: 1,
  notify: () => undefined,
  context: {
    databaseName: "A",
    connectionId: "original",
    locationId: "location",
    directory: env.directory,
    home: tmpdir(),
  },
  params: {
    ...params,
    taskId: crypto.randomUUID(),
    target,
    projectId: target === "project" ? 1 : undefined,
    notebookId: target === "notebook" ? 1 : undefined,
    updateEntityId,
  },
});

it.each(["article", "card", "project", "notebook"] as const)(
  "%s 剪藏准备期间切库仍只提交原库，更新沿用原实体",
  async target => {
    if (target === "project")
      db.prepare(
        "INSERT INTO project(id,title,children,create_time,update_time) VALUES (1,'A','[]',1,1)"
      ).run();
    if (target === "notebook")
      db.prepare(
        "INSERT INTO vibe_learning_project(id,title,create_time,update_time) VALUES (1,'N',1,1)"
      ).run();
    const task = taskFor(target);
    await prepareClipTask(task, []);
    let release!: () => void;
    env.preparation = new Promise<void>(resolve => {
      release = resolve;
    });
    const saving = saveClipTask(task, paragraph("first"), "first");
    env.current = "B";
    release();
    const archive = await saving;
    expect(archive.target).toBe(target);
    if (!env.other) throw new Error("missing second library");
    expect(listArchivesForUrls(env.other, [params.url]).size).toBe(0);
    env.preparation = undefined;
    const update = taskFor(target, archive.entityId);
    await prepareClipTask(update, []);
    const updated = await saveClipTask(update, paragraph("updated"), "updated");
    expect(updated.entityId).toBe(archive.entityId);
    if (target === "notebook") {
      const resource = ResourceTable.getResourceById(db, archive.entityId);
      if (!resource?.markdownPath) throw new Error("missing saved markdown");
      expect(readFileSync(join(env.directory, resource.markdownPath), "utf8")).toBe("updated");
      expect(resource.originalPath).toBe(`~/.editor/${resource.markdownPath}`);
    } else {
      const contentId = update.contentId;
      if (!contentId) throw new Error("missing updated content");
      expect(ContentTable.getContentById(db, contentId)?.content).toEqual(paragraph("updated"));
    }
    const deleteSql =
      target === "article"
        ? "UPDATE articles SET is_delete = 1 WHERE id = ?"
        : target === "card"
          ? "DELETE FROM cards WHERE id = ?"
          : target === "project"
            ? "DELETE FROM project_item WHERE id = ?"
            : "DELETE FROM vibe_learning_resources WHERE id = ?";
    db.prepare(deleteSql).run(archive.entityId);
    expect(
      WebPageTable.listPages(db, { sort: "recent", offset: 0, limit: 50, archived: true }).items
    ).toEqual([]);
    expect(listArchivesForUrls(db, [params.url]).get(params.url)).toBeUndefined();
    expect(WebPageTable.listSites(db)).toEqual([]);
  }
);

it("更新目标在生成期间删除时不复活、不另建且不写入其他库", async () => {
  const created = taskFor("card");
  await prepareClipTask(created, []);
  const archive = await saveClipTask(created, paragraph("old"), "old");
  const update = taskFor("card", archive.entityId);
  await prepareClipTask(update, []);
  db.prepare("DELETE FROM cards WHERE id = ?").run(archive.entityId);
  await expect(saveClipTask(update, paragraph("new"), "new")).rejects.toThrow("已删除");
  expect(db.prepare("SELECT COUNT(*) FROM cards").pluck().get()).toBe(0);
});

it("任务受理后主窗口重载会拒绝等待项并发送唯一失败终态，旧窗口回包无效", async () => {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  env.window = {
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), {
      id: 9,
      send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
    }),
  };
  const bridge = new ClipRendererBridge();
  const targets = await bridge.targets({ url: params.url }, "owner");
  const events: unknown[] = [];
  const started = bridge.startClip({ ...params, contextId: targets.contextId }, "owner", event =>
    events.push(event)
  );
  const outcome = started.catch(error => error as Error);
  const request = sent[0]?.payload as { requestId: string };
  bridge.resolveResult(
    request.requestId,
    { status: "running", taskId: params.taskId },
    undefined,
    99
  );
  env.window.webContents.emit("did-start-navigation", {}, "file:///reload", false, true);
  expect(await outcome).toBeInstanceOf(Error);
  expect(events).toEqual([
    {
      taskId: params.taskId,
      url: params.url,
      type: "error",
      error: "Tau 主窗口已重载，请重新剪藏",
    },
  ]);
  bridge.emitEvent({ taskId: params.taskId, url: params.url, type: "progress", chars: 20 }, 9);
  expect(events).toHaveLength(1);
});

it("图片依据实际格式规范 MIME 和扩展名，SVG 不作为主动文档落盘", async () => {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  env.window = {
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), {
      id: 9,
      send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
    }),
  };
  const bridge = new ClipRendererBridge();
  const targets = await bridge.targets({ url: params.url }, "owner");
  const uploading = bridge.uploadImage(
    validateClipUploadImageParams({
      contextId: targets.contextId,
      dataBase64:
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6wXsAAAAASUVORK5CYII=",
      mimeType: "image/svg+xml",
      fileName: "evil.html",
    }),
    "owner"
  );
  await vi.waitFor(() =>
    expect(sent.some(item => item.channel === "browser-bridge:clip-upload-image")).toBe(true)
  );
  const request = sent.find(item => item.channel === "browser-bridge:clip-upload-image")
    ?.payload as { requestId: string; params: { mimeType: string; fileName: string } };
  expect(request.params.mimeType).toBe("image/png");
  expect(request.params.fileName.endsWith(".png")).toBe(true);
  bridge.resolveResult(request.requestId, { url: "~/.editor/resources/image.png" }, undefined, 9);
  expect(await uploading).toEqual({ url: "~/.editor/resources/image.png" });
  await expect(
    bridge.uploadImage(
      validateClipUploadImageParams({
        contextId: targets.contextId,
        dataBase64: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" onload="alert(1)"/>'
        ).toString("base64"),
        mimeType: "image/png",
        fileName: "image.png",
      }),
      "owner"
    )
  ).rejects.toThrow("图片格式不支持");
});

it("受理超时会取消渲染任务，迟到的回包和事件不能恢复已失败任务", async () => {
  vi.useFakeTimers();
  try {
    const sent: Array<{ channel: string; payload: unknown }> = [];
    env.window = {
      isDestroyed: () => false,
      webContents: Object.assign(new EventEmitter(), {
        id: 9,
        send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
      }),
    };
    const bridge = new ClipRendererBridge();
    const targets = await bridge.targets({ url: params.url }, "owner");
    const events: unknown[] = [];
    const outcome = bridge
      .startClip({ ...params, contextId: targets.contextId }, "owner", event => events.push(event))
      .catch(error => error as Error);
    const request = sent[0]?.payload as { requestId: string };
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await outcome).toBeInstanceOf(Error);
    expect(sent.find(item => item.channel === "browser-bridge:clip-cancel")?.payload).toEqual({
      taskId: params.taskId,
    });
    expect(events).toEqual([expect.objectContaining({ type: "error", taskId: params.taskId })]);
    bridge.resolveResult(
      request.requestId,
      { status: "running", taskId: params.taskId },
      undefined,
      9
    );
    bridge.emitEvent({ taskId: params.taskId, url: params.url, type: "progress", chars: 20 }, 9);
    expect(() => bridge.task(params.taskId, 9)).toThrow("已结束或失效");
    expect(events).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
  } finally {
    vi.useRealTimers();
  }
});
