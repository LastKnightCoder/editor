import { storeContractDictionary } from "@tau/database-replication/main/content-contract-store";
/** 打开正文时的自愈：主库里缺身份、缺契约或旧格式的正文备份原文后修复落库，而不是拒绝打开。 */
import Database from "better-sqlite3";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import schema from "@tau/db-schema/schema/main.sql?raw";
import agentSchema from "@tau/db-schema/schema/content-agent.sql?raw";
import type { IpcMainInvokeEvent } from "electron";
import { createLocalContentRuntime } from "../../content-runtime/composition";
import { CollaborationLocalStore } from "../local-store";
import { CollaborationAssetService } from "../asset-service";
import { ContentDocumentTable } from "../../tables/content-document";
import { ContentIdentityTable } from "../../tables/content-identity";
import { contentExecutor } from "../../../services/content-execution";
import { unregisterContentSession } from "../content-sessions";
import { must } from "../../../test-support";

const host = vi.hoisted(() => ({
  dir: "",
  databases: new Map<string, Database.Database>(),
  windowToDatabase: new Map([
    [1, "library"],
    [2, "library"],
  ]),
}));
vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
    fromWebContents: (sender: { id?: number }) => ({ id: sender.id ?? 1 }),
  },
  ipcMain: { handle: vi.fn() },
  app: { getPath: () => "/tmp" },
}));
vi.mock("../../video-note-index-queue");
vi.mock("../../database", () => ({
  default: { ...host, getDatabase: (name: string) => host.databases.get(name) },
}));
vi.mock("../../../utils/PathUtil", () => ({ default: { getAppDir: () => host.dir } }));
// 扩展装配与内容运行时在整份文件里只装载一次，与生产一致（启动时装配一次，之后每次执行直接复用）。
// 冷启动装载要 4–8 秒，由 beforeAll 先付这笔时间并单独给超时；
// 原先每次执行都重新装配，第一条用例替大家等装载，会撞上 5 秒的用例超时
const contentRuntime = vi.hoisted(() => {
  let warmed: Promise<void> | undefined;
  return {
    warm: () =>
      (warmed ??= (async () => {
        const { default: extensions } = await import("@/stores/useDynamicExtensionsStore");
        await extensions.getState().initExtensions();
        await import("@/app/plugins/content-runtime");
      })()),
  };
});
vi.mock("../../../services/content-execution", () => ({
  contentExecutor: {
    // 修复在真实内容转换运行时里执行（与生产同一份 content-runtime）
    execute: async (
      request: import("../../../../../shared/content-execution").ContentExecutionRequest
    ) =>
      contentRuntime
        .warm()
        .then(() =>
          (
            globalThis as unknown as { tauContentExecute(input: unknown): Promise<unknown> }
          ).tauContentExecute({ hash: "unit-fixtures", artifacts: [], request })
        ),
  },
}));

beforeAll(() => contentRuntime.warm(), 60_000);

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const run of cleanup.splice(0).reverse()) await run();
  host.databases.clear();
});
async function setup() {
  const root = mkdtempSync(join(tmpdir(), "tau-manager-flow-"));
  host.dir = root;
  const db = new Database(join(root, "library.db"));
  db.exec(schema);
  host.databases.set("library", db);
  db.prepare(
    "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES (7,1,1,?,2,1)"
  ).run(
    JSON.stringify([
      { type: "paragraph", svg: "用户业务内容", isFold: true, children: [{ text: "正文" }] },
    ])
  );
  const directory = join(root, "local-content");
  const store = new CollaborationLocalStore(directory, "content.db");
  store.db.exec(agentSchema);
  const assets = new CollaborationAssetService(store, root, async () => {
    throw new Error("本机正文无需远端身份");
  });
  const runtime = createLocalContentRuntime(store, assets);
  cleanup.push(() => {
    runtime.shutdown();
    for (const session of runtime["sessions"].values()) {
      unregisterContentSession(session);
      session.awareness.destroy();
      session.doc.destroy();
    }
    store.db.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const event = { sender: {} } as IpcMainInvokeEvent;
  const paragraph = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  ContentIdentityTable.establishBaseline(db);
  ContentDocumentTable.commit(
    db,
    7,
    {
      documentId: "test-content",
      contracts: { [paragraph.id]: paragraph.contract },
      content: [
        {
          type: "paragraph",
          collabId: "paragraph",
          tauContract: paragraph.id,
          svg: "用户业务内容",
          isFold: true,
          children: [{ text: "正文" }],
        },
      ],
    },
    { installDocument: true, count: 2 }
  );
  await runtime.open(event, { contentId: 7 });
  return { runtime, db, event };
}

describe("打开时自愈", () => {
  const text = (value: string) => ({ type: "formatted", text: value });
  const shapes: Record<string, (paragraph: string) => unknown[]> = {
    旧格式正文: () => [{ type: "paragraph", children: [{ text: "x" }] }],
    缺契约: () => [{ type: "paragraph", collabId: "a", children: [text("x")] }],
    契约不在字典: () => [
      { type: "paragraph", collabId: "a", tauContract: "deadbeef", children: [text("x")] },
    ],
    重复身份: paragraph => [
      { type: "paragraph", collabId: "a", tauContract: paragraph, children: [text("x")] },
      { type: "paragraph", collabId: "a", tauContract: paragraph, children: [text("y")] },
    ],
    子节点缺身份: paragraph => [
      {
        type: "paragraph",
        collabId: "a",
        tauContract: paragraph,
        children: [
          text("见"),
          { type: "content-link", contentId: 2, contentType: "card", children: [text("卡片")] },
        ],
      },
    ],
    异常对话摘录: () => [
      {
        type: "formatted",
        collabId: "quote",
        sessionId: "session",
        entryId: "entry",
        text: "保留的摘录",
        title: "对话",
        children: [text("")],
      },
    ],
  };
  for (const [name, shape] of Object.entries(shapes))
    it(`${name}：备份原文后修复落库，正常打开且文字不丢`, async () => {
      const { runtime, db, event } = await setup();
      const paragraph = Object.keys(
        must(ContentDocumentTable.read(db, 7), "ContentDocumentTable.read(db, 7)").contracts
      )[0];
      const original = JSON.stringify(shape(paragraph));
      db.prepare(
        "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES (8,2,2,?,3,1)"
      ).run(original);
      if (name !== "旧格式正文")
        db.prepare(
          "INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES (8,'doc-8',4,?,'r1')"
        ).run(
          storeContractDictionary(
            db,
            must(ContentDocumentTable.read(db, 7), "ContentDocumentTable.read(db, 7)").contracts
          )
        );
      await expect(runtime.open(event, { contentId: 8 })).resolves.toBeTruthy();
      const stored = must(ContentDocumentTable.read(db, 8), "ContentDocumentTable.read(db, 8)");
      expect(db.prepare("SELECT update_time FROM contents WHERE id=8").get()).toEqual({
        update_time: 2,
      });
      expect(
        db
          .prepare(
            "SELECT * FROM operation WHERE operation_content_type='content' AND operation_id=8"
          )
          .all()
      ).toHaveLength(0);
      expect(ContentDocumentTable.problem(stored.content, stored.contracts)).toBeNull();
      if (name === "异常对话摘录") {
        expect(stored.content[0]).toMatchObject({
          type: "chat-quote",
          collabId: "quote",
          sessionId: "session",
          entryId: "entry",
          quoteText: "保留的摘录",
        });
        expect(stored.content[0]).not.toHaveProperty("text");
      }
      if (name !== "旧格式正文") expect(stored.documentId).toBe("doc-8");
      for (const word of JSON.stringify(shape(paragraph)).match(/"text":"([^"]+)"/g) ?? [])
        expect(JSON.stringify(stored.content)).toContain(word.replace(/"text":/, ""));
      const backups = readdirSync(join(host.dir, "content-repairs"));
      expect(backups).toHaveLength(1);
      expect(
        JSON.parse(readFileSync(join(host.dir, "content-repairs", backups[0]), "utf8")).content
      ).toBe(original);
    });

  it("文档记录格式版本较新（新版客户端写入）：拒绝打开，原数据不动、不备份", async () => {
    const { runtime, db, event } = await setup();
    const paragraph = Object.keys(
      must(ContentDocumentTable.read(db, 7), "ContentDocumentTable.read(db, 7)").contracts
    )[0];
    db.prepare(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES (8,2,2,?,3,1)"
    ).run(
      JSON.stringify([
        { type: "paragraph", collabId: "a", tauContract: paragraph, children: [text("新格式")] },
      ])
    );
    db.prepare(
      "INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES (8,'doc-8',6,'{\"未来\":1}','r9')"
    ).run();
    await expect(runtime.open(event, { contentId: 8 })).rejects.toThrow("格式不兼容");
    expect(
      db
        .prepare(
          "SELECT format_version,contract_ids,revision FROM content_documents WHERE content_id=8"
        )
        .get()
    ).toEqual({ format_version: 6, contract_ids: '{"未来":1}', revision: "r9" });
    expect(existsSync(join(host.dir, "content-repairs"))).toBe(false);
  });

  it("合格正文打开不改写、不备份", async () => {
    const { runtime, db, event } = await setup();
    const before = must(ContentDocumentTable.read(db, 7), "ContentDocumentTable.read(db, 7)");
    await runtime.open(event, { contentId: 7 });
    expect(
      must(ContentDocumentTable.read(db, 7), "ContentDocumentTable.read(db, 7)").revision
    ).toBe(before.revision);
    expect(existsSync(join(host.dir, "content-repairs"))).toBe(false);
  });

  it("两个窗口同时打开旧正文时复用第一次修复的身份与正文", async () => {
    const { runtime, db, event } = await setup();
    const original = JSON.stringify([
      { type: "paragraph", children: [{ text: "在两个窗口保留的文字" }] },
    ]);
    db.prepare(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES (8,2,2,?,10,1)"
    ).run(original);
    const execute = contentExecutor.execute.bind(contentExecutor);
    const lateRepair = Promise.withResolvers<void>();
    const repairs = vi
      .spyOn(contentExecutor, "execute")
      .mockImplementationOnce(execute)
      .mockImplementationOnce(async request => {
        await lateRepair.promise;
        return execute(request);
      });
    const first = runtime.open(event, { contentId: 8 }).finally(() => lateRepair.resolve());
    const second = runtime.open(
      { ...event, sender: { id: 2 } as typeof event.sender },
      { contentId: 8 }
    );
    const [openedFirst, openedSecond] = await Promise.all([first, second]);
    const stored = must(ContentDocumentTable.read(db, 8), "ContentDocumentTable.read(db, 8)");
    expect(repairs).toHaveBeenCalledTimes(2);
    expect(openedSecond).toEqual(openedFirst);
    expect(openedFirst.source?.contentDocumentId).toBe(stored.documentId);
    expect(ContentDocumentTable.problem(stored.content, stored.contracts)).toBeNull();
    expect(JSON.stringify(stored.content)).toContain("在两个窗口保留的文字");
    const backups = readdirSync(join(host.dir, "content-repairs"));
    expect(backups).toHaveLength(1);
    expect(
      JSON.parse(readFileSync(join(host.dir, "content-repairs", backups[0]), "utf8")).content
    ).toBe(original);
  });

  it("窗口切到另一库再切回原连接时，挂起的旧打开仍保持取消", async () => {
    const { runtime, db, event } = await setup();
    const other = new Database(":memory:");
    host.databases.set("other", other);
    cleanup.push(() => {
      host.windowToDatabase.set(1, "library");
      other.close();
    });
    db.prepare(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES (8,2,2,?,3,1)"
    ).run(JSON.stringify([{ type: "paragraph", children: [{ text: "保留原文" }] }]));
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const execute = contentExecutor.execute.bind(contentExecutor);
    vi.spyOn(contentExecutor, "execute").mockImplementationOnce(async request => {
      entered.resolve();
      await resume.promise;
      return execute(request);
    });
    const oldOpen = runtime.open(event, { contentId: 8 });
    try {
      await entered.promise;
      const leaveLibrary = await runtime["drainDatabase"]({
        reason: "database-change",
        databaseName: "library",
        windowId: 1,
      });
      host.windowToDatabase.set(1, "other");
      leaveLibrary.commit();
      const leaveOther = await runtime["drainDatabase"]({
        reason: "database-change",
        databaseName: "other",
        windowId: 1,
      });
      host.windowToDatabase.set(1, "library");
      leaveOther.commit();
      expect(host.databases.get("library")).toBe(db);
    } finally {
      resume.resolve();
    }
    await expect(oldOpen).rejects.toThrow("正文打开已取消");
    expect(ContentDocumentTable.read(db, 8)).toBeNull();
    expect(existsSync(join(host.dir, "content-repairs"))).toBe(false);
    await expect(runtime.open(event, { contentId: 8 })).resolves.toMatchObject({ mode: "local" });
    expect(JSON.stringify(ContentDocumentTable.read(db, 8)?.content)).toContain("保留原文");
  });
});
