// @vitest-environment node
import Database from "better-sqlite3";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { promises as fs } from "node:fs";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LibraryExecutionContext } from "../../../services/library-storage/context";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";

const env = vi.hoisted(() => ({
  db: null as Database.Database | null,
  root: "",
  locationId: "location",
  execution: null as LibraryExecutionContext | null,
  preparation: undefined as Promise<void> | undefined,
  resolution: undefined as Promise<unknown> | undefined,
  ready: true,
  resolving: false,
  matched: true,
  windows: [] as { webContents: { send: ReturnType<typeof vi.fn> } }[],
  writes: [] as string[],
}));
vi.mock("electron");
vi.mock("../../video-note-index-queue");
vi.mock("../../database", () => ({
  default: {
    getCurrentDatabase: () => env.db,
    commandConnection: (name: string) => ({ connectionId: name }),
    notifyExternalWrite: (name: string) => env.writes.push(name),
  },
}));
vi.mock("../../database-notifications", () => ({ broadcastDatabaseChange: vi.fn() }));
vi.mock("../../../windows/main-window", () => ({
  getMainWindows: () => env.windows,
  showOrCreateMainWindow: vi.fn(),
}));
const location = (name: string, id?: string) => {
  if (id !== undefined && id !== env.locationId) throw new Error("数据库位置已更改");
  return { name, root: env.root, locationId: env.locationId };
};
vi.mock("../../../services/library-storage/host", () => ({
  get libraryExecution() {
    return env.execution;
  },
  libraryRegistry: { location: (name: string, id?: string) => location(name, id) },
}));
vi.mock("../../../services/content-execution", () => ({
  contentExecutor: {
    execute: async (request: { input: { nodes: unknown } }) => {
      await env.preparation;
      return { content: request.input.nodes };
    },
  },
}));
vi.mock("../../../services/plugin-video", () => ({
  pluginVideoRelay: {
    providers: () => ({
      ready: env.ready,
      providers: [{ id: "tau-plugin-bilibili", name: "Bilibili" }],
    }),
    waitUntilReady: async () => {
      if (!env.ready) throw new Error("视频插件尚未就绪");
      return { ready: true, providers: [{ id: "tau-plugin-bilibili", name: "Bilibili" }] };
    },
    call: async (request: { kind: string; url: string }) => {
      if (request.kind === "match") return env.matched ? "tau-plugin-bilibili" : null;
      env.resolving = true;
      if (env.resolution) return env.resolution;
      const part = new URL(request.url).searchParams.get("p") ?? "1";
      return {
        title: "视频",
        variants: [{ ref: { bvid: "BV1xx411c7mD", cid: part === "2" ? "200" : "100" } }],
      };
    },
  },
}));
import { importPdf, importVideo, inspectVideo, openPlugins } from "../handoff";
import { handoffNavigation } from "../handoff-navigation";
import { broadcastDatabaseChange } from "../../database-notifications";

let db: Database.Database;
const createDatabase = (name: string) => {
  const connection = new Database(join(env.root, name));
  connection.exec(schema);
  return connection;
};
const project = () =>
  db
    .prepare(
      "INSERT INTO project(id,create_time,update_time,title,children) VALUES(1,1,1,'项目','[]')"
    )
    .run();
const pdf = () => ({
  url: "https://a.com/paper.pdf",
  connectionId: basename(db.name),
  mode: "upload",
  dataBase64: Buffer.from("%PDF-1.7 test").toString("base64"),
});
const video = () => ({
  url: "https://a.com/video.mp4",
  projectId: 1,
  connectionId: basename(db.name),
});
const execution = () => {
  if (!env.execution) throw new Error("资料库执行上下文未初始化");
  return env.execution;
};
const count = (table: string) => db.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
const addVideo = (id: number, meta: object) => {
  db.prepare("INSERT INTO video_notes(id,create_time,update_time,meta_info) VALUES(?,?,?,?)").run(
    id,
    id,
    id,
    JSON.stringify(meta)
  );
  db.prepare(
    "INSERT INTO project_item(id,create_time,update_time,title,children,parents,projects,ref_type,ref_id,project_item_type) VALUES(?,?,?,'视频','[]','[]','[1]','video-note',?,'video-note')"
  ).run(id, id, id, id);
};
beforeEach(() => {
  env.root = mkdtempSync(join(tmpdir(), "tau-handoff-test-"));
  env.locationId = "location";
  env.preparation = undefined;
  env.resolution = undefined;
  env.resolving = false;
  env.ready = true;
  env.matched = true;
  env.writes = [];
  env.windows = [];
  env.execution = new LibraryExecutionContext({ location } as never);
  db = createDatabase("A.db");
  env.db = db;
});
afterEach(() => {
  for (const pending of handoffNavigation.pending()) handoffNavigation.acknowledge(pending.id);
  db.close();
  rmSync(env.root, { recursive: true, force: true });
});

it("PDF 流水失败时回滚建档并清理上传文件，重试后副本仍可读取", async () => {
  db.exec(
    "CREATE TEMP TRIGGER reject_pdf BEFORE INSERT ON operation WHEN NEW.operation_content_type='pdf' BEGIN SELECT RAISE(ABORT,'流水故障'); END"
  );
  await expect(importPdf(pdf())).rejects.toThrow("流水故障");
  expect(count("pdfs")).toBe(0);
  expect(readdirSync(join(env.root, "resources"))).toEqual([]);
  db.exec("DROP TRIGGER reject_pdf");
  const result = await importPdf(pdf());
  const row = db.prepare("SELECT file_path,remote_url FROM pdfs WHERE id=?").get(result.pdfId) as {
    file_path: string;
    remote_url: string;
  };
  const absolute = resolveLibraryResourcePath(row.file_path, {
    directory: env.root,
    home: tmpdir(),
    locationId: env.locationId,
  });
  expect(readFileSync(absolute).toString()).toBe("%PDF-1.7 test");
  expect(row.remote_url).toBe(pdf().url);
  expect(broadcastDatabaseChange).toHaveBeenCalledWith("pdf:updated", "A.db", {
    pdfId: result.pdfId,
  });
});

it("PDF 部分写盘失败后不留文件或记录，非 PDF 内容不会进入资源目录", async () => {
  const write = fs.writeFile.bind(fs);
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (filename, data) => {
    await write(filename, data);
    throw new Error("磁盘写入失败");
  });
  await expect(importPdf(pdf())).rejects.toThrow("磁盘写入失败");
  expect(count("pdfs")).toBe(0);
  expect(readdirSync(join(env.root, "resources"))).toEqual([]);
  await expect(
    importPdf({ ...pdf(), dataBase64: Buffer.from("<html>login</html>").toString("base64") })
  ).rejects.toThrow("不是有效的 PDF");
  expect(readdirSync(join(env.root, "resources"))).toEqual([]);
});

it("检查后切库即使目标编号相同，也拒绝 PDF 和视频写入", async () => {
  project();
  const pdfParams = pdf(),
    videoParams = video();
  const other = createDatabase("B.db");
  other
    .prepare(
      "INSERT INTO project(id,create_time,update_time,title,children) VALUES(1,1,1,'另一个项目','[]')"
    )
    .run();
  env.db = other;
  try {
    await expect(importPdf(pdfParams)).rejects.toThrow("资料库已切换");
    await expect(importVideo(videoParams)).rejects.toThrow("资料库已切换");
    for (const connection of [db, other]) {
      expect(connection.prepare("SELECT count(*) FROM pdfs").pluck().get()).toBe(0);
      expect(connection.prepare("SELECT count(*) FROM video_notes").pluck().get()).toBe(0);
    }
  } finally {
    other.close();
  }
});

it("上传执行期间阻止资料库迁移交接，位置代次变化后回收文件", async () => {
  const write = fs.writeFile.bind(fs);
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (filename, data) => {
    await write(filename, data);
    entered.resolve();
    await release.promise;
  });
  const saving = importPdf(pdf());
  await entered.promise;
  expect(() => execution().pauseForRestart()).toThrow("任务未结束");
  env.locationId = "moved";
  release.resolve();
  await expect(saving).rejects.toThrow("位置已更改");
  expect(count("pdfs")).toBe(0);
  expect(readdirSync(join(env.root, "resources"))).toEqual([]);
});

it("不同分 P 不互相命中，标题或其他 URL 中的指纹子串不构成身份", async () => {
  project();
  addVideo(1, { type: "tau-plugin-bilibili", bvid: "BV1xx411c7mD", cid: "100" });
  addVideo(2, { type: "remote", url: "https://a.com/other.mp4", title: "BV1xx411c7mD" });
  expect(
    (await inspectVideo({ url: "https://www.bilibili.com/video/BV1xx411c7mD?p=2" })).existing
  ).toEqual([]);
  expect(
    (await inspectVideo({ url: "https://www.bilibili.com/video/BV1xx411c7mD" })).existing.map(
      item => item.videoNoteId
    )
  ).toEqual([1]);
  env.matched = false;
  addVideo(5, { type: "url-provider", url: "https://www.bilibili.com/video/BV1xx411c7mD?p=3" });
  expect(
    (await inspectVideo({ url: "https://www.bilibili.com/video/BV1xx411c7mD?p=2" })).existing
  ).toEqual([]);
  expect(
    (await inspectVideo({ url: "https://www.bilibili.com/video/BV1xx411c7mD?p=3" })).existing.map(
      item => item.videoNoteId
    )
  ).toEqual([5]);
  addVideo(3, { type: "youtube", url: "https://www.youtube.com/watch?v=abcXYZ" });
  addVideo(4, { type: "youtube", url: "https://www.youtube.com/watch?v=abc" });
  expect(
    (await inspectVideo({ url: "https://www.youtube.com/watch?v=abc" })).existing.map(
      item => item.videoNoteId
    )
  ).toEqual([4]);
});

it("旧笔记即使不在最近两百条中仍可由精确谱系找到", async () => {
  project();
  for (let id = 1; id <= 201; id++)
    addVideo(id, { type: "remote", url: `https://a.com/${id}.mp4` });
  db.prepare(
    "INSERT INTO entity_lineage(src_kind,src_id,src_anchor,dst_kind,dst_id,relation,create_time) VALUES('web-page',?,NULL,'video-note','1','saved_from',1)"
  ).run("https://a.com/original.mp4");
  expect(
    (await inspectVideo({ url: "https://a.com/original.mp4" })).existing.map(
      item => item.videoNoteId
    )
  ).toEqual([1]);
});

it("准备视频正文期间项目被删除时拒绝提交，不产生半份视频笔记", async () => {
  project();
  const pending = Promise.withResolvers<void>();
  env.preparation = pending.promise;
  const saving = importVideo({
    ...video(),
    noteNodes: [{ type: "paragraph", children: [{ type: "formatted", text: "正文" }] }],
  });
  await vi.waitFor(() => expect(() => execution().pauseForRestart()).toThrow("任务未结束"));
  db.prepare("DELETE FROM project WHERE id=1").run();
  pending.resolve();
  await expect(saving).rejects.toThrow("项目已不存在");
  for (const table of [
    "video_notes",
    "project_item",
    "video_note_item",
    "contents",
    "entity_lineage",
  ])
    expect(count(table)).toBe(0);
});

it("视频任一落库步骤失败时整批回滚，成功时同步正文并通知项目刷新", async () => {
  project();
  const params = {
    ...video(),
    noteNodes: [{ type: "paragraph", children: [{ type: "formatted", text: "视频要点" }] }],
  };
  db.exec(
    "CREATE TEMP TRIGGER reject_note BEFORE INSERT ON video_note_item BEGIN SELECT RAISE(ABORT,'笔记故障'); END"
  );
  await expect(importVideo(params)).rejects.toThrow("笔记故障");
  for (const table of [
    "video_notes",
    "project_item",
    "video_note_item",
    "contents",
    "entity_lineage",
  ])
    expect(count(table)).toBe(0);
  db.exec("DROP TRIGGER reject_note");
  const result = await importVideo(params);
  const note = db
    .prepare("SELECT content_id FROM video_note_item WHERE video_note_id=?")
    .get(result.videoNoteId) as { content_id: number };
  expect(note.content_id).toBeGreaterThan(0);
  expect(count("entity_lineage")).toBe(1);
  expect(broadcastDatabaseChange).toHaveBeenCalledWith("project:updated", "A.db", { projectId: 1 });
});

it("插件尚未就绪时返回启动错误，不伪装为未安装", async () => {
  env.ready = false;
  const result = await inspectVideo({ url: "https://www.bilibili.com/video/BV1xx411c7mD" });
  expect(result.providerError).toContain("尚未就绪");
  expect(result.provider).toBeNull();
});

it("窗口尚未监听或重载时导航保留，确认一个请求不会清除后续请求", () => {
  openPlugins({ tab: "discover" });
  const first = handoffNavigation.pending()[0];
  env.windows = [{ webContents: { send: vi.fn() } }];
  openPlugins({ tab: "installed" });
  expect(handoffNavigation.pending().map(request => request.target)).toEqual([
    { kind: "plugins", tab: "discover" },
    { kind: "plugins", tab: "installed" },
  ]);
  handoffNavigation.acknowledge(first.id);
  expect(handoffNavigation.pending().map(request => request.target)).toEqual([
    { kind: "plugins", tab: "installed" },
  ]);
});

it("视频插件解析期间切库时两份库都不写入，旧解析结果不能转投新库", async () => {
  project();
  const pending = Promise.withResolvers<unknown>();
  env.resolution = pending.promise;
  const saving = importVideo({ ...video(), url: "https://www.bilibili.com/video/BV1xx411c7mD" });
  await vi.waitFor(() => expect(env.resolving).toBe(true));
  const other = createDatabase("B.db");
  env.db = other;
  try {
    pending.resolve({ title: "旧解析", variants: [{ ref: { bvid: "BV1xx411c7mD", cid: "100" } }] });
    await expect(saving).rejects.toThrow("资料库已切换");
    for (const connection of [db, other])
      expect(connection.prepare("SELECT count(*) FROM video_notes").pluck().get()).toBe(0);
  } finally {
    other.close();
  }
});

it("直链视频历史 URL 的查询参数顺序不影响身份，业务参数值仍参与查重", async () => {
  project();
  addVideo(1, { type: "remote", url: "https://a.com/video.mp4?z=last&a=first" });
  expect(
    (await inspectVideo({ url: "https://a.com/video.mp4?a=first&z=last" })).existing.map(
      item => item.videoNoteId
    )
  ).toEqual([1]);
  expect((await inspectVideo({ url: "https://a.com/video.mp4?a=other&z=last" })).existing).toEqual(
    []
  );
});
