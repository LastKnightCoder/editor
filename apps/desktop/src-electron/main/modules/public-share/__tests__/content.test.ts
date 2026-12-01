// @vitest-environment node
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { NodeTree } from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import schema from "@tau/db-schema/schema/main.sql?raw";
import agentSchema from "@tau/db-schema/schema/content-agent.sql?raw";
import { ContentIdentityTable } from "../../tables/content-identity";
import { ContentDocumentTable } from "../../tables/content-document";
import { unregisterContentSession } from "../../collaboration/content-sessions";
import { CollaborationLocalStore } from "../../collaboration/local-store";
import { CollaborationAssetService } from "../../collaboration/asset-service";
import { createLocalContentRuntime } from "../../content-runtime/composition";
import { saveShareContent } from "../content";
import { must } from "../../../test-support";

const host = vi.hoisted(() => ({ directory: "", databases: new Map<string, Database.Database>() }));
vi.mock("electron", () => ({
  app: { getPath: () => host.directory },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}));
vi.mock("../../database", () => ({
  default: { getDatabase: (name: string) => host.databases.get(name) },
}));
vi.mock("../../../utils/PathUtil", () => ({ default: { getAppDir: () => host.directory } }));
vi.mock("../../video-note-index-queue");

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  cleanups
    .splice(0)
    .reverse()
    .forEach(cleanup => cleanup());
  host.databases.clear();
});

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "share-content-"));
  host.directory = directory;
  const db = new Database(join(directory, "library.db"));
  cleanups.push(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.exec(schema);
  host.databases.set("library", db);
  db.prepare(
    "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES (7,1,1,'[]',0,1)"
  ).run();
  ContentIdentityTable.establishBaseline(db);
  const paragraph = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  ContentDocumentTable.commit(
    db,
    7,
    {
      documentId: "share-content",
      contracts: { [paragraph.id]: paragraph.contract },
      content: [
        {
          type: "paragraph",
          collabId: "paragraph",
          tauContract: paragraph.id,
          children: [{ type: "formatted", text: "原文" }],
        },
      ],
    },
    { installDocument: true, count: 2 }
  );
  const store = new CollaborationLocalStore(join(directory, "local-content"), "content.db");
  store.db.exec(agentSchema);
  const assets = new CollaborationAssetService(store, directory, async () => {
    throw new Error("本机正文无需远端身份");
  });
  const runtime = createLocalContentRuntime(store, assets);
  const opened = await runtime.open({ db, name: "library" }, { contentId: 7 });
  const session = runtime.activeSession(opened.documentId);
  if (!session) throw new Error("正文会话未打开");
  const tree = new NodeTree(session.doc);
  cleanups.push(() => {
    runtime.shutdown();
    tree.dispose();
    unregisterContentSession(session);
    session.awareness.destroy();
    session.doc.destroy();
    store.db.close();
  });
  return { db, runtime, session, tree };
}

it("分享前排空编辑窗口的最后一批输入并保存，随后恢复编辑", async () => {
  const { db, runtime, session, tree } = await setup();
  tree.insertText("paragraph", 2, "修改", "input");
  runtime.views.set("editing-view", {
    documentId: session.info.id,
    windowId: 1,
    clientIds: [],
    inputIdentity: {
      workspaceId: "library",
      documentId: session.info.id,
      baselineId: "baseline",
      epoch: 0,
    },
  });
  vi.spyOn(runtime, "broadcast").mockImplementation((channel, payload) => {
    const data = payload as { frozen?: boolean; requestId?: string };
    if (channel === "collaboration:freeze" && data.frozen) {
      tree.insertText("paragraph", 4, "最后输入", "renderer-persisted");
      runtime.acknowledgeFreeze("editing-view", data.requestId);
    }
  });
  expect(ContentDocumentTable.read(db, 7)?.content[0].children?.[0].text).toBe("原文");
  await saveShareContent(db, session, runtime);
  expect(ContentDocumentTable.read(db, 7)?.content[0].children?.[0].text).toBe("原文修改最后输入");
  expect(session.projectionDirty).toBe(false);
  expect(session.info.frozen).toBe(false);
});

it("正文保存冲突时拒绝生成分享快照，原有内容和编辑会话仍保留", async () => {
  const { db, runtime, session, tree } = await setup();
  tree.insertText("paragraph", 2, "本机输入", "input");
  const current = must(ContentDocumentTable.read(db, 7), "正文记录不存在");
  ContentDocumentTable.commit(
    db,
    7,
    {
      documentId: current.documentId,
      contracts: current.contracts,
      content: current.content.map(node => ({
        ...node,
        children: [{ type: "formatted", text: "别处更新" }],
      })),
    },
    { expectedRevision: current.revision, count: 4 }
  );
  await expect(saveShareContent(db, session, runtime)).rejects.toThrow("修订冲突");
  expect(ContentDocumentTable.read(db, 7)?.content[0].children?.[0].text).toBe("别处更新");
  expect(tree.nodeSnapshot("paragraph").children?.[0].text).toBe("原文本机输入");
  expect(session.info.frozen).toBe(false);
});
