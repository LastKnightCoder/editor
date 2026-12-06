// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import {
  createNodeDocument,
  NodeTree,
  buildScopedContentUpdate,
  captureScopedTextEdit,
  ScopedContentEditContext,
  type CollaborationSession,
  type PreparedScopedContentUpdate,
  type ScopedContentEdits,
  type ScopedContentResult,
} from "@tau/collaboration";
import { createTestDocument } from "@tau/collaboration/src/testing/node-document";
import { typeEdit, type TypingHost } from "../../content-runtime/agent/agent-typing";
import { localContentHistoryId } from "../session-identity";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { CollaborationLocalStore } from "../local-store";
import { NodeSessionUpdates } from "../node-session-updates";
import { SqliteNodeSessionJournal } from "../../content-runtime/sqlite-node-session-journal";
import { ContentLocalState } from "../content-local-state";
import type { RuntimeSession } from "../types";

const directory = (store: CollaborationLocalStore) =>
  (store as unknown as { directory: string }).directory;

const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  cleanup
    .splice(0)
    .reverse()
    .forEach(run => run());
});
async function setup(typing = false) {
  const directory = mkdtempSync(join(tmpdir(), "tau-node-updates-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const store = new CollaborationLocalStore(directory);
  cleanup.push(() => store.db.close());
  const state = new ContentLocalState(store.db);
  const definition = await prepareContentContract("example", {
    type: "example.source",
    dataVersion: 1,
    kind: "block",
    isVoid: true,
    collaboration: { textFields: ["code"] },
  });
  const doc = typing
    ? await createTestDocument(
        {
          title: "标题",
          bannerBg: "",
          bannerPosition: "center",
          content: [
            { type: "paragraph", collabId: "p1", children: [{ text: "原文" }] },
            { type: "paragraph", collabId: "p2", children: [{ text: "旁边" }] },
          ],
        },
        { documentId: "document", baselineId: "baseline", epoch: 0 }
      )
    : await createNodeDocument(
        { documentId: "document", baselineId: "baseline", epoch: 0 },
        {
          title: "标题",
          bannerBg: "",
          bannerPosition: "center",
          content: [
            {
              type: "example.source",
              collabId: "source",
              tauContract: definition.id,
              code: "原文",
              children: [{ text: "" }],
            },
          ],
        },
        { [definition.id]: definition.contract }
      );
  const peer = new NodeTree(new Y.Doc());
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(doc));
  cleanup.push(() => {
    doc.destroy();
    peer.dispose();
    peer.doc.destroy();
  });
  const info: CollaborationSession = {
    id: "document",
    title: "标题",
    ownerId: "local",
    role: "owner",
    status: "active",
    members: [],
    updatedAt: 0,
    serverUrl: "",
    connection: "connected",
    pending: false,
    leaving: false,
    mode: "local",
    ...(typing
      ? {
          source: {
            databaseName: "library",
            contentId: 7,
            contentCreatedAt: 1,
            librarySourceId: "library",
            contentDocumentId: "content",
          },
        }
      : {}),
  };
  store.create(info, doc);
  const session = { info, doc } as RuntimeSession;
  const queue = new NodeSessionUpdates(new SqliteNodeSessionJournal(store), state);
  const update = () => {
    const before = Y.encodeStateVector(peer.doc);
    peer.textField("source", "code").insert(2, "新增");
    return Y.encodeStateAsUpdate(peer.doc, before);
  };
  return { store, state, session, peer, queue, update };
}

describe("协议 2 桌面增量接纳", () => {
  it("未确认的整份视图独立保存，迟到旧批次不覆盖；只有原代次已耐久包含全部操作才确认", async () => {
    const { state, session, peer, queue, update, store } = await setup();
    const identity = {
      workspaceId: "workspace",
      documentId: session.info.id,
      baselineId: "baseline",
      epoch: 0,
    };
    const bytes = update();
    const snapshot = Y.encodeStateAsUpdate(peer.doc);
    state.saveDocumentDraft(identity, "view", { state: snapshot, sequence: 2 });
    state.saveDocumentDraft(identity, "view", {
      state: Y.encodeStateAsUpdate(session.doc),
      sequence: 1,
    });
    expect(state.documentDrafts("workspace")[0].state).toEqual(Buffer.from(snapshot));
    queue.confirmDrafts(session.doc, session.info.id);
    expect(state.hasDocumentDrafts("workspace")).toBe(true);
    const failure = vi.spyOn(store, "append").mockImplementation(() => {
      throw new Error("磁盘满");
    });
    await expect(queue.apply(session, bytes, () => {})).rejects.toThrow("磁盘满");
    expect(state.hasDocumentDrafts("workspace")).toBe(true);
    failure.mockRestore();
    await queue.apply(session, bytes, () => {});
    expect(state.hasDocumentDrafts("workspace")).toBe(false);
    state.saveDocumentDraft({ ...identity, epoch: 1 }, "other-view", {
      state: snapshot,
      sequence: 1,
    });
    queue.confirmDrafts(session.doc, session.info.id);
    expect(state.documentDrafts("workspace")).toHaveLength(1);
    expect(() =>
      state.saveDocumentDraft(identity, "other-view", { state: snapshot, sequence: 3 })
    ).toThrow("来源已变化");
  });
  it("保存先于内存应用，重复请求不会丢字，缓存摘要损坏明确拒绝", async () => {
    const { store, session, queue, update } = await setup();
    const bytes = update();
    await queue.apply(session, bytes, () => {});
    await queue.apply(session, bytes, () => {});
    const loaded = store.load(session.info.id),
      tree = new NodeTree(loaded.doc);
    try {
      expect(tree.nodeSnapshot("source").code).toBe("原文新增");
    } finally {
      tree.dispose();
      loaded.doc.destroy();
    }
    store.db.prepare("UPDATE sessions SET state_hash=? WHERE id=?").run("bad", session.info.id);
    expect(() => store.load(session.info.id)).toThrow("摘要");
    expect(store.list()).toHaveLength(1);
  });

  it("落盘失败不修改当前正文，暂停写入后不接受排队中的旧编辑", async () => {
    const { store, session, queue, update } = await setup();
    const before = Y.encodeStateAsUpdate(session.doc);
    const append = vi.spyOn(store, "append").mockImplementation(() => {
      throw new Error("磁盘满");
    });
    await expect(queue.apply(session, update(), () => {})).rejects.toThrow("磁盘满");
    expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
    append.mockRestore();
    let checks = 0;
    await expect(
      queue.apply(session, Y.encodeStateAsUpdate(session.doc), () => {
        if (++checks > 1) throw new Error("已冻结");
      })
    ).rejects.toThrow("已冻结");
    expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
  });

  it("异步校验期间的纯删除也触发重验，不仅比较不变的状态向量", async () => {
    const { session, queue, update, store } = await setup();
    let checks = 0;
    await queue.apply(session, update(), () => {
      if (++checks === 1) queueMicrotask(() => session.doc.getText("title").delete(0, 1));
    });
    expect(checks).toBe(4);
    expect(session.doc.getText("title").toString()).toBe("题");
    const loaded = store.load(session.info.id);
    try {
      expect(loaded.doc.getText("title").toString()).toBe("题");
    } finally {
      loaded.doc.destroy();
    }
  });

  it("坏会话元数据备份后丢弃，不妨碍列出其他会话", async () => {
    const { store, session } = await setup();
    store.create({ ...session.info, id: "healthy" }, session.doc);
    store.db.prepare("UPDATE sessions SET metadata='bad' WHERE id=?").run(session.info.id);
    expect(store.list().map(info => info.id)).toEqual(["healthy"]);
    expect(store.db.prepare("SELECT 1 FROM sessions WHERE id='document'").get()).toBeUndefined();
    const discarded = join(directory(store), "discarded");
    const [file] = readdirSync(discarded);
    const backup = JSON.parse(readFileSync(join(discarded, file), "utf8"));
    expect(backup).toMatchObject({ id: "document", metadata: "bad" });
    expect(backup.state.length).toBeGreaterThan(0);
  });
});

it.each(["完成", "停止", "落盘失败", "回执失败", "并发删除"])(
  "复用候选逐段接纳：%s时已提交前缀、回执、历史和撤销保持一致",
  async scenario => {
    const { session, queue, store } = await setup(true);
    const tree = new NodeTree(session.doc),
      awareness = new Awareness(session.doc);
    awareness.setLocalState(null);
    cleanup.push(() => {
      awareness.destroy();
      tree.dispose();
    });
    const controller = new AbortController();
    const original = tree.snapshot();
    const edit = captureScopedTextEdit(tree, "edit", "p1", 0, 2, "甲乙丙丁戊己庚辛");
    let piece = 0,
      injected = false;
    const candidates: Y.Doc[] = [];
    const receipt = (id: string) =>
      store.get<Extract<ScopedContentResult, { status: "committed" }> | undefined>(id, undefined);
    const host: TypingHost = {
      local: true,
      session: () => ({ doc: session.doc, awareness }),
      receipt,
      moved: () => undefined,
      delay: async () => {
        if (scenario === "停止") controller.abort();
        if (piece === 1) {
          const peer = new Y.Doc({ gc: false });
          Y.applyUpdate(peer, Y.encodeStateAsUpdate(session.doc));
          const peerTree = new NodeTree(peer),
            vector = Y.encodeStateVector(peer);
          try {
            peerTree.insertText("p2", 0, "人工", null);
            await queue.apply(session, Y.encodeStateAsUpdate(peer, vector), () => undefined);
          } finally {
            peerTree.dispose();
            peer.destroy();
          }
        }
      },
      submit: async (
        request,
        check = () => undefined,
        context = new ScopedContentEditContext()
      ) => {
        let inverse: ScopedContentEdits | undefined;
        let prepared: PreparedScopedContentUpdate | undefined;
        const before = tree.nodeSnapshot("p1");
        await queue.apply(
          session,
          {
            bytes: Buffer.byteLength(JSON.stringify(request.scope)),
            history: {
              operationId: request.operationId,
              actor: { actorId: "agent", actorName: "Agent" },
            },
            build: async () => {
              prepared = await context.prepare(session.doc, request.scope);
              candidates.push(prepared.candidate);
              inverse = prepared.inverse;
              return prepared;
            },
            commit: () => {
              store.set(request.operationId, { status: "committed", inverse });
              if (scenario === "回执失败" && piece === 1 && !injected) {
                injected = true;
                throw new Error("回执写入失败");
              }
            },
          },
          () => {
            check();
            if (scenario === "落盘失败" && piece === 1 && !injected) {
              injected = true;
              vi.spyOn(store, "append").mockImplementationOnce(() => {
                throw new Error("磁盘满");
              });
            }
            if (scenario === "并发删除" && !injected) {
              injected = true;
              queueMicrotask(() => session.doc.getText("title").delete(0, 1));
            }
          },
          () => {
            // 回执和日志先耐久，正文尚未应用本段；失败不能留下半个事务。
            expect(tree.nodeSnapshot("p1")).toEqual(before);
            expect(receipt(request.operationId)).toEqual({ status: "committed", inverse });
            const loaded = store.load(session.info.id),
              durable = new NodeTree(loaded.doc);
            if (!prepared) throw new Error("缺少候选");
            const candidateTree = new NodeTree(prepared.candidate);
            try {
              expect(durable.nodeSnapshot("p1")).toEqual(candidateTree.nodeSnapshot("p1"));
            } finally {
              candidateTree.dispose();
              durable.dispose();
              loaded.doc.destroy();
            }
          }
        );
        piece++;
        return { status: "committed", inverse };
      },
    };
    const run = () =>
      typeEdit(
        edit,
        { documentId: "document", baselineId: "baseline", epoch: 0 },
        {},
        "operation",
        host,
        controller.signal
      );
    let outcome = await run();
    if (scenario === "落盘失败" || scenario === "回执失败") {
      expect(outcome.status).toBe("yielded");
      expect(tree.nodeSnapshot("p1").children?.[0].text).toBe("甲乙");
      expect(receipt("operation.t1")).toBeUndefined();
      const id = localContentHistoryId(session.info.source);
      if (!id) throw new Error("缺少历史身份");
      expect(store.history.operation(id, "operation.t1")).toBeUndefined();
      outcome = await run();
    }
    expect(outcome.status).toBe(scenario === "停止" ? "yielded" : "accepted");
    expect(tree.nodeSnapshot("p1").children?.[0].text).toBe(
      scenario === "停止" ? "甲乙" : edit.text
    );
    expect(candidates.every(doc => doc.isDestroyed)).toBe(true);
    const loaded = store.load(session.info.id),
      durable = new NodeTree(loaded.doc);
    try {
      expect(durable.snapshot()).toEqual(tree.snapshot());
      expect(loaded.doc.getText("title").toString()).toBe(scenario === "并发删除" ? "题" : "标题");
    } finally {
      durable.dispose();
      loaded.doc.destroy();
    }
    if (outcome.status !== "accepted" && outcome.status !== "yielded")
      throw new Error("缺少逆操作");
    const historyId = localContentHistoryId(session.info.source);
    if (!historyId) throw new Error("缺少历史身份");
    for (const inverse of outcome.inverse) {
      expect(receipt(`operation.${inverse.id.split(".").at(-1)}`)?.inverse?.edits).toEqual([
        inverse,
      ]);
    }
    const head = store.history.head(historyId);
    if (!head) throw new Error("缺少持久历史");
    const historical = store.history.replay(historyId, head.sequence),
      historyTree = new NodeTree(historical);
    try {
      expect(historyTree.snapshot()).toEqual(tree.snapshot());
      expect(historical.getText("title").toString()).toBe(session.doc.getText("title").toString());
    } finally {
      historyTree.dispose();
      historical.destroy();
    }
    const undo = await buildScopedContentUpdate(
      session.doc,
      { edits: outcome.inverse },
      { undo: true }
    );
    await queue.apply(session, undo.update, () => undefined);
    expect(tree.nodeSnapshot("p1")).toEqual(original[0]);
    expect(tree.nodeSnapshot("p2").children?.[0].text).toBe("人工旁边");
  }
);

it("已生成候选仍须完整校验，拒绝后重试不能复用损坏状态", async () => {
  const { session, queue, store } = await setup(true);
  const tree = new NodeTree(session.doc),
    context = new ScopedContentEditContext();
  cleanup.push(() => {
    context.dispose();
    tree.dispose();
  });
  const before = Y.encodeStateAsUpdate(session.doc);
  const scope = { edits: [captureScopedTextEdit(tree, "edit", "p1", 0, 2, "有效修改")] };
  let rejected: Y.Doc | undefined;
  await expect(
    queue.apply(
      session,
      {
        bytes: 1,
        build: async () => {
          const prepared = await context.prepare(session.doc, scope);
          rejected = prepared.candidate;
          prepared.candidate.getMap("meta").set("invalid", true);
          return prepared;
        },
        commit: () => store.set("receipt", true),
      },
      () => undefined
    )
  ).rejects.toMatchObject({ code: "INVALID_DOCUMENT" });
  expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
  expect(store.get("receipt", false)).toBe(false);
  expect(rejected?.isDestroyed).toBe(true);
  await queue.apply(
    session,
    {
      bytes: 1,
      build: () => context.prepare(session.doc, scope),
      commit: () => store.set("receipt", true),
    },
    () => undefined
  );
  expect(tree.nodeSnapshot("p1").children?.[0].text).toBe("有效修改");
  expect(store.get("receipt", false)).toBe(true);
});
