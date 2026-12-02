import * as Y from "yjs";
import { expect, it } from "vitest";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { CollaborationError, type ContentNode } from "./protocol";
import { readNodeDocument } from "./node-document";
import {
  assertContentInitialProjection,
  materializeContentInitialState,
  readContentInitialState,
  type ContentInitialState,
} from "./content-initial-state";

async function fixture() {
  const paragraph = await prepareContentContract("initial.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const source = { sourceId: "library", documentId: "document" },
    contracts = { [paragraph.id]: paragraph.contract },
    content: ContentNode[] = [
      { type: "paragraph", collabId: "p", tauContract: paragraph.id, children: [{ text: "原文" }] },
    ];
  const before = { revision: "before", content, contracts },
    after = {
      ...before,
      revision: "after",
      content: [{ ...content[0], children: [{ text: "后台修改" }] }],
    };
  const baseHash = `initial:${JSON.stringify([source.sourceId, source.documentId])}`;
  const state: ContentInitialState = {
    initial: {
      id: "11111111111111111111111111111111",
      baseHash,
      kind: "initial",
      payload: JSON.stringify({ ...source, ...before, title: "原标题" }),
    },
    intents: [
      {
        id: "22222222222222222222222222222222",
        baseHash,
        kind: "snapshot",
        payload: JSON.stringify({ before, after }),
      },
    ],
  };
  return { source, state, before, after };
}

it("耐久起点构造原投影的真实状态，独立构造的结构与摘要一致", async () => {
  const f = await fixture(),
    left = await materializeContentInitialState(f.source, f.state),
    right = await materializeContentInitialState(f.source, f.state);
  expect(left.state).toEqual(right.state);
  expect(left.hash).toBe(right.hash);
  expect(left.projectionRevision).toBe(f.before.revision);
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, left.state);
    expect(readNodeDocument(doc).content).toMatchObject(f.before.content);
    expect(readNodeDocument(doc).title).toBe("原标题");
    expect(left.intents).toEqual(f.state.intents);
  } finally {
    doc.destroy();
  }
  assertContentInitialProjection(f.state, f.after);
});

it.each(["来源错误", "重复起点", "顺序错误", "错误引用"])(
  "%s时保留原记录，拒绝把不明起点当作已有状态",
  async mode => {
    const f = await fixture(),
      records = [f.state.initial, ...f.state.intents];
    const original = structuredClone(records);
    const source = mode === "来源错误" ? { ...f.source, sourceId: "other" } : f.source;
    const changed =
      mode === "重复起点"
        ? [records[0], { ...records[0], id: "33333333333333333333333333333333" }, records[1]]
        : mode === "顺序错误"
          ? [...records].reverse()
          : mode === "错误引用"
            ? [records[0], { ...records[1], baseHash: "initial:[]" }]
            : records;
    expect(() => readContentInitialState(source, changed)).toThrow(CollaborationError);
    expect(records).toEqual(original);
  }
);

it("起点后的当前投影缺少对应意图时拒绝补写，不能凭最终正文猜测中间历史", async () => {
  const f = await fixture();
  expect(() =>
    assertContentInitialProjection(f.state, { ...f.after, revision: "unrecorded" })
  ).toThrow(CollaborationError);
  expect(() =>
    assertContentInitialProjection(f.state, { ...f.after, content: f.before.content })
  ).toThrow(CollaborationError);
});

it("异步构造固定起点和队列，调用方的后来改动不混入候选", async () => {
  const f = await fixture(),
    original = structuredClone(f.state),
    pending = materializeContentInitialState(f.source, f.state);
  f.state.initial.payload = JSON.stringify({ ...f.source, ...f.after, title: "后来标题" });
  f.state.intents = [];
  const result = await pending;
  expect(result.initial).toEqual(original.initial);
  expect(result.intents).toEqual(original.intents);
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, result.state);
    expect(readNodeDocument(doc).title).toBe("原标题");
  } finally {
    doc.destroy();
  }
});
