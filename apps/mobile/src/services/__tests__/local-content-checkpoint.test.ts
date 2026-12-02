import { afterEach, expect, it } from "vitest";
import * as Y from "yjs";
import { Node } from "slate";
import {
  base64ToBytes,
  createNodeDocument,
  createInitialNodeDocument,
  NodeTree,
  readNodeDocument,
  type ContentNode,
} from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { ContentSaveSnapshot } from "../content-document-state";
import { LocalContentCheckpoint } from "../local-content-checkpoint";
import { localContentNative } from "./content-state-native";
import { writeFileSync } from "node:fs";
import type { ContentDetailResponse } from "../../types";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const context = { database: "library", generation: "generation", version: 0 };
const text = (doc: Y.Doc) =>
  readNodeDocument(doc)
    .content[0].children?.map(node => node.text)
    .join("");
const track = (doc: Y.Doc) => {
  cleanups.push(() => doc.destroy());
  return doc;
};
async function fixture() {
  const entry = await prepareContentContract("fixture.paragraph", {
    type: "paragraph",
    kind: "block",
    dataVersion: 1,
  });
  const contracts = { [entry.id]: entry.contract },
    content: ContentNode[] = [
      {
        type: "paragraph",
        collabId: "p",
        tauContract: entry.id,
        children: [{ type: "formatted", text: "原文" }],
      },
    ];
  const doc = track(
    await createNodeDocument(
      { documentId: "document", baselineId: "baseline", epoch: 0 },
      { title: "", bannerBg: "", bannerPosition: "center", content },
      contracts
    )
  );
  const original: ContentDetailResponse = {
    contentId: 7,
    createTime: 1,
    updateTime: 1,
    count: 2,
    card: null,
    librarySourceId: "source",
    documentId: "document",
    revision: "initial",
    content: content as ContentDetailResponse["content"],
    contracts,
  };
  const native = localContentNative();
  await native.read(original);
  const first = ContentSaveSnapshot.capture(doc, original, context),
    prepared = await first.prepare();
  const head = await native.save({ ...prepared, snapshot: first, writeContext: context, count: 2 });
  const base = await native.read(head);
  if (!base) throw new Error("缺少原始检查点");
  const checkpoint = new LocalContentCheckpoint(doc, head, base, context, {
    assertActive: () => {},
    load: () => native.load(7),
    read: native.read,
    flush: async () => {},
    observed: async () => {},
  });
  cleanups.push(() => checkpoint.dispose());
  await checkpoint.receive(head);
  const tree = new NodeTree(doc);
  cleanups.push(() => tree.dispose());
  return { doc, tree, native, head, base, checkpoint };
}

it("收到另一端保存时合入同一文档，保留本机尚未保存的输入", async () => {
  const f = await fixture(),
    peer = track(new Y.Doc({ gc: false }));
  Y.applyUpdate(peer, base64ToBytes(f.base.state));
  const remote = new NodeTree(peer);
  try {
    remote.insertText("p", 2, "远端", {});
  } finally {
    remote.dispose();
  }
  const snapshot = ContentSaveSnapshot.capture(peer, f.head, context, { base: f.base });
  const incoming = await f.native.save({
    ...(await snapshot.prepare()),
    snapshot,
    writeContext: context,
    count: 0,
  });
  f.tree.insertText("p", 0, "本机", {});
  await f.checkpoint.receive(incoming);
  expect(f.checkpoint.doc).toBe(f.doc);
  expect(text(f.doc)).toBe("本机原文远端");
  expect(f.checkpoint.dirty).toBe(true);
  await f.checkpoint.save(f.native.save);
  expect(f.checkpoint.dirty).toBe(false);
});

it("两份首次文档分别开始输入时，先保存的一方不会使另一方重种或丢失输入", async () => {
  const f = await fixture(),
    native = localContentNative();
  const head = { ...f.head, revision: "initial", stateHash: undefined, stateIntent: undefined };
  await native.read(head);
  const docs = await Promise.all(
    [0, 1].map(() =>
      createInitialNodeDocument(
        { sourceId: "source", documentId: "document", revision: head.revision },
        {
          title: head.documentTitle ?? "",
          bannerBg: "",
          bannerPosition: "center",
          content: head.content as ContentNode[],
        },
        head.contracts ?? {}
      )
    )
  );
  docs.forEach(track);
  const checkpoints = docs.map(doc => {
    const checkpoint = new LocalContentCheckpoint(doc, head, null, context, {
      assertActive: () => {},
      load: () => native.load(7),
      read: native.read,
      flush: async () => {},
      observed: async () => {},
    });
    cleanups.push(() => checkpoint.dispose());
    return checkpoint;
  });
  for (const checkpoint of checkpoints) await checkpoint.receive(head);
  const trees = docs.map(doc => new NodeTree(doc));
  try {
    trees[0].insertText("p", 0, "左", {});
    trees[1].insertText("p", 2, "右", {});
    await checkpoints[0].save(native.save);
    const latest = await checkpoints[1].save(native.save);
    await checkpoints[0].receive(latest);
    expect(text(docs[0])).toBe("左原文右");
    expect(Y.encodeStateAsUpdate(docs[0])).toEqual(Y.encodeStateAsUpdate(docs[1]));
    expect(checkpoints.every(checkpoint => !checkpoint.dirty)).toBe(true);
  } finally {
    trees.forEach(tree => tree.dispose());
  }
});

it("保存捕获后继续输入时只确认捕获代次，下一轮保存剩余输入", async () => {
  const f = await fixture();
  f.tree.insertText("p", 0, "先", {});
  const first = await f.checkpoint.save(async payload => {
    f.tree.insertText("p", 0, "后", {});
    return f.native.save(payload);
  });
  expect(Node.string(first.content[0])).toBe("先原文");
  expect(text(f.doc)).toBe("后先原文");
  expect(f.checkpoint.dirty).toBe(true);
  const next = await f.checkpoint.save(f.native.save);
  expect(Node.string(next.content[0])).toBe("后先原文");
  expect(f.checkpoint.dirty).toBe(false);
});

it("尚无主库检查点的只读视图按新快照原位更新，不把旧缓存当作正文权威", async () => {
  const f = await fixture(),
    doc = track(new Y.Doc({ gc: false }));
  Y.applyUpdate(doc, base64ToBytes(f.base.state));
  const head = { ...f.head, stateHash: undefined, stateIntent: null };
  const next = structuredClone(head);
  next.revision = "next-snapshot";
  const node = next.content[0];
  if (!("children" in node)) throw new Error("缺少段落");
  node.children = [{ type: "formatted", text: "原文更新" }];
  const checkpoint = new LocalContentCheckpoint(doc, head, null, context, {
    assertActive: () => {},
    load: async () => next,
    read: async () => null,
    flush: async () => {},
    observed: async () => {},
  });
  cleanups.push(() => checkpoint.dispose());
  await checkpoint.receive(next);
  expect(checkpoint.doc).toBe(doc);
  expect(text(doc)).toBe("原文更新");
});

it("丢确认后先重试原包，再单独提交冲刷开始前的新输入", async () => {
  const f = await fixture();
  f.tree.insertText("p", 0, "已提交", {});
  let originalHash = "";
  await expect(
    f.checkpoint.save(async payload => {
      originalHash = (await payload.snapshot.prepare()).documentState.hash;
      await f.native.save(payload);
      throw new Error("模拟确认丢失");
    })
  ).rejects.toThrow("模拟确认丢失");
  f.tree.insertText("p", 0, "晚到", {});
  const hashes: string[] = [];
  const final = await f.checkpoint.save(async payload => {
    hashes.push((await payload.snapshot.prepare()).documentState.hash);
    return f.native.save(payload);
  });
  expect(hashes[0]).toBe(originalHash);
  expect(hashes.at(-1)).not.toBe(originalHash);
  expect(Node.string(final.content[0])).toBe("晚到已提交原文");
  expect(f.checkpoint.dirty).toBe(false);
});

it.runIf(process.env.TAU_MOBILE_CHECKPOINT_STRESS === "1")(
  "移动正文压力在双视图并发、丢确认、只删与缓存丢失后收敛",
  async () => {
    const f = await fixture();
    let left = { doc: f.doc, tree: f.tree, checkpoint: f.checkpoint };
    const restore = async () => {
      const head = await f.native.load(7),
        base = await f.native.read(head);
      if (!base) throw new Error("缺少恢复检查点");
      const doc = track(new Y.Doc({ gc: false }));
      Y.applyUpdate(doc, base64ToBytes(base.state));
      const tree = new NodeTree(doc);
      cleanups.push(() => tree.dispose());
      const checkpoint = new LocalContentCheckpoint(doc, head, base, context, {
        assertActive: () => {},
        load: () => f.native.load(7),
        read: f.native.read,
        flush: async () => {},
        observed: async () => {},
      });
      cleanups.push(() => checkpoint.dispose());
      await checkpoint.receive(head);
      return { doc, tree, checkpoint };
    };
    const right = await restore();
    let expected = "原文",
      transmissions = 0,
      lostReceipts = 0,
      recoveries = 0;
    const write: Parameters<LocalContentCheckpoint["save"]>[0] = async payload => {
      transmissions++;
      return f.native.save(payload);
    };
    for (let round = 0; round < 96; round++) {
      const prefix = `L${round}|`,
        suffix = `|R${round}`;
      left.tree.insertText("p", 0, prefix, {});
      right.tree.insertText("p", expected.length, suffix, {});
      expected = prefix + expected + suffix;
      if (round % 3 === 2) {
        left.tree.deleteText("p", 0, 1, {});
        expected = expected.slice(1);
      }
      if (round % 4 === 3) left.doc.getMap("meta").set("bannerPosition", `position-${round}`);
      const lose = round % 8 === 7;
      const results = await Promise.allSettled([
        left.checkpoint.save(async payload => {
          const result = await write(payload);
          if (lose) throw new Error("lost-receipt");
          return result;
        }),
        right.checkpoint.save(write),
      ]);
      for (const result of results)
        if (result.status === "rejected") expect(String(result.reason)).toContain("lost-receipt");
      if (lose) {
        lostReceipts++;
        await left.checkpoint.save(write);
      }
      const head = await f.native.load(7);
      await left.checkpoint.receive(head);
      await right.checkpoint.receive(head);
      expect(text(left.doc)).toBe(expected);
      expect(text(right.doc)).toBe(expected);
      expect(Y.encodeStateAsUpdate(left.doc)).toEqual(Y.encodeStateAsUpdate(right.doc));
      expect(left.checkpoint.dirty).toBe(false);
      expect(right.checkpoint.dirty).toBe(false);
      if (round % 16 === 15) {
        left.checkpoint.dispose();
        left.tree.dispose();
        left.doc.destroy();
        left = await restore();
        recoveries++;
        expect(text(left.doc)).toBe(expected);
      }
    }
    if (process.env.TAU_MOBILE_CHECKPOINT_STRESS_REPORT)
      writeFileSync(
        process.env.TAU_MOBILE_CHECKPOINT_STRESS_REPORT,
        JSON.stringify(
          {
            status: "passed",
            rounds: 96,
            writers: 2,
            transmissions,
            lostReceipts,
            recoveries,
            scope:
              "real mobile checkpoint coordinator and Yjs; IPC storage boundary simulated; no production network activation",
          },
          null,
          2
        )
      );
  },
  120_000
);
