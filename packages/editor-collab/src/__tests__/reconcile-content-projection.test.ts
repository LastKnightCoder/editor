import * as Y from "yjs";
import { afterEach, expect, it } from "vitest";
import {
  NodeTree,
  createNodeDocument,
  readDocumentIdentity,
  readNodeDocument,
  materializeContentInitialState,
  type ContentNode,
  type ContentDocumentIntent,
  type ContentIntentReplay,
} from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { reconcileContentProjection } from "../reconcileContentProjection";

const documents: Y.Doc[] = [];
afterEach(() => {
  for (const doc of documents.splice(0)) doc.destroy();
});
const keep = (doc: Y.Doc) => {
  documents.push(doc);
  return doc;
};

async function fixture() {
  const contract = await prepareContentContract("test.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const contracts = { [contract.id]: contract.contract };
  const paragraph = (id: string, text: string): ContentNode => ({
    type: "paragraph",
    collabId: id,
    tauContract: contract.id,
    children: [{ type: "formatted", text }],
  });
  const content = [paragraph("first", "甲🙂乙"), paragraph("second", "丙丁")];
  const doc = keep(
    await createNodeDocument(
      { documentId: "document", baselineId: "baseline", epoch: 0 },
      {
        title: "原标题",
        bannerBg: "",
        bannerPosition: "center",
        content,
      },
      contracts
    )
  );
  const state = Y.encodeStateAsUpdate(doc);
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(state))),
    x => x.toString(16).padStart(2, "0")
  ).join("");
  return { doc, checkpoint: { state, hash }, content, contracts, paragraph };
}

it.each(["删除", "移动", "插入", "拆段", "空正文"])(
  "同一快照在两个副本转换%s时结构一致，重复合并不制造第二次编辑",
  async kind => {
    const f = await fixture();
    const content =
      kind === "删除"
        ? [f.content[1]]
        : kind === "移动"
          ? [...f.content].reverse()
          : kind === "插入"
            ? [f.content[0], f.paragraph("third", "新文字"), f.content[1]]
            : kind === "拆段"
              ? [f.paragraph("first", "甲🙂"), f.paragraph("third", "乙"), f.content[1]]
              : [];
    const target = { revision: `stored-${kind}`, content, contracts: f.contracts };
    const left = keep(await reconcileContentProjection(f.checkpoint, target));
    const right = keep(await reconcileContentProjection(f.checkpoint, target));
    expect(Y.encodeStateAsUpdate(left)).toEqual(Y.encodeStateAsUpdate(right));
    expect(readDocumentIdentity(left)).toEqual(readDocumentIdentity(f.doc));
    Y.applyUpdate(left, Y.encodeStateAsUpdate(right));
    expect(readNodeDocument(left).content).toEqual(content);
    expect(left.clientID).not.toBe(right.clientID);
  }
);

it("不同宿主的附加寻址字段及显式未变标题不改变同一快照的恢复结构", async () => {
  const f = await fixture();
  const target = {
    revision: "same-projection",
    content: [...f.content].reverse(),
    contracts: f.contracts,
  };
  const desktop = { ...target, documentId: "host-only-address" };
  const mobile = { ...target, title: "原标题" };
  const left = keep(await reconcileContentProjection(f.checkpoint, desktop));
  const right = keep(await reconcileContentProjection(f.checkpoint, mobile));
  expect(Y.encodeStateAsUpdate(left)).toEqual(Y.encodeStateAsUpdate(right));
});

it("恢复快照的增量与尚未投影的本机输入合并，保留原标题意图的确定结构", async () => {
  const f = await fixture(),
    local = keep(new Y.Doc({ gc: false }));
  Y.applyUpdate(local, f.checkpoint.state);
  const tree = new NodeTree(local);
  try {
    tree.insertText("first", 0, "本机", {});
  } finally {
    tree.dispose();
  }
  const intents = [
    {
      id: "abcdef0123456789abcdef0123456789",
      baseHash: f.checkpoint.hash,
      kind: "title",
      payload: JSON.stringify({ before: "原标题", after: "冷写标题" }),
    },
  ];
  const target = {
    revision: "cold-body",
    contracts: f.contracts,
    content: [f.paragraph("first", "甲🙂乙远端"), f.content[1]],
  };
  const recovered = keep(await reconcileContentProjection(f.checkpoint, target, intents));
  Y.applyUpdate(local, Y.encodeStateAsUpdate(recovered));
  Y.applyUpdate(local, Y.encodeStateAsUpdate(recovered));
  expect(readNodeDocument(local).content[0].children?.[0].text).toBe("本机甲🙂乙远端");
  expect(local.getText("title").toString()).toBe("冷写标题");
});

it("连续后台修改即使最后还原正文也保留每一步增量，双端重放不重复并保留本机输入", async () => {
  const f = await fixture(),
    original = { revision: "original", content: f.content, contracts: f.contracts },
    middle = {
      ...original,
      revision: "middle",
      content: [f.paragraph("first", "甲🙂乙中间"), f.content[1]],
    },
    final = { ...original, revision: "final" },
    checkpoint = { ...f.checkpoint, projectionRevision: original.revision };
  const intents: ContentDocumentIntent[] = [
    {
      id: "10000000000000000000000000000001",
      baseHash: checkpoint.hash,
      kind: "snapshot",
      payload: JSON.stringify({ before: original, after: middle, time: 1 }),
    },
    {
      id: "20000000000000000000000000000002",
      baseHash: checkpoint.hash,
      kind: "title",
      payload: JSON.stringify({ before: "原标题", after: "中途改名" }),
    },
    {
      id: "30000000000000000000000000000003",
      baseHash: checkpoint.hash,
      kind: "snapshot",
      payload: JSON.stringify({ before: middle, after: final, time: 2 }),
    },
  ];
  const history: ContentIntentReplay[] = [];
  const left = keep(
    await reconcileContentProjection(checkpoint, final, intents, entries =>
      history.push(...entries)
    )
  );
  const right = keep(await reconcileContentProjection(checkpoint, final, intents));
  expect(Y.encodeStateAsUpdate(left)).toEqual(Y.encodeStateAsUpdate(right));
  const version = keep(new Y.Doc({ gc: false }));
  Y.applyUpdate(version, checkpoint.state);
  expect(history.map(entry => entry.id)).toEqual(intents.map(intent => intent.id));
  const values: string[] = [];
  for (const entry of history) {
    Y.applyUpdate(version, entry.state);
    values.push(readNodeDocument(version).content[0].children?.[0].text as string);
    const hash = Array.from(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", Uint8Array.from(Y.encodeStateAsUpdate(version)))
      ),
      byte => byte.toString(16).padStart(2, "0")
    ).join("");
    expect(hash).toBe(entry.hash);
    expect(version.store.pendingDs).toBeNull();
    expect(version.store.pendingStructs).toBeNull();
  }
  expect(values).toEqual(["甲🙂乙中间", "甲🙂乙中间", "甲🙂乙"]);
  expect(Y.encodeStateAsUpdate(version)).toEqual(Y.encodeStateAsUpdate(left));
  const local = keep(new Y.Doc({ gc: false }));
  Y.applyUpdate(local, checkpoint.state);
  const tree = new NodeTree(local);
  try {
    tree.insertText("first", 0, "本机", {});
  } finally {
    tree.dispose();
  }
  Y.applyUpdate(local, Y.encodeStateAsUpdate(left));
  Y.applyUpdate(local, Y.encodeStateAsUpdate(right));
  expect(readNodeDocument(local).content[0].children?.[0].text).toBe("本机甲🙂乙");
  expect(local.getText("title").toString()).toBe("中途改名");
});

it("快照意图链断开时拒绝转换，不能跳过丢失的后台修改", async () => {
  const f = await fixture(),
    target = { revision: "next", content: f.content, contracts: f.contracts };
  await expect(
    reconcileContentProjection({ ...f.checkpoint, projectionRevision: "original" }, target, [
      {
        id: "10000000000000000000000000000001",
        baseHash: f.checkpoint.hash,
        kind: "snapshot",
        payload: JSON.stringify({ before: { ...target, revision: "missing" }, after: target }),
      },
    ])
  ).rejects.toThrow("修订不连续");
  expect(Y.encodeStateAsUpdate(f.doc)).toEqual(f.checkpoint.state);
});

it("未初始化锚的引用与真实二进制摘要分别校验，首次后台增量与本机输入沿原起点合并", async () => {
  const f = await fixture(),
    source = { sourceId: "library", documentId: "document" },
    before = { revision: "before", content: f.content, contracts: f.contracts },
    after = {
      ...before,
      revision: "after",
      content: [f.paragraph("first", "甲🙂乙后台"), f.content[1]],
    },
    baseHash = `initial:${JSON.stringify([source.sourceId, source.documentId])}`;
  const initial = {
    id: "11111111111111111111111111111111",
    baseHash,
    kind: "initial",
    payload: JSON.stringify({ ...source, ...before, title: "原标题" }),
  };
  const intents = [
    {
      id: "22222222222222222222222222222222",
      baseHash,
      kind: "snapshot",
      payload: JSON.stringify({ before, after }),
    },
  ];
  const checkpoint = await materializeContentInitialState(source, { initial, intents });
  const left = keep(
    await reconcileContentProjection({ ...checkpoint, intentBaseHash: baseHash }, after, intents)
  );
  const right = keep(
    await reconcileContentProjection({ ...checkpoint, intentBaseHash: baseHash }, after, intents)
  );
  expect(Y.encodeStateAsUpdate(left)).toEqual(Y.encodeStateAsUpdate(right));
  const local = keep(new Y.Doc({ gc: false }));
  Y.applyUpdate(local, checkpoint.state);
  const tree = new NodeTree(local);
  try {
    tree.insertText("first", 0, "本机", {});
  } finally {
    tree.dispose();
  }
  Y.applyUpdate(local, Y.encodeStateAsUpdate(left));
  Y.applyUpdate(local, Y.encodeStateAsUpdate(right));
  expect(readNodeDocument(local).content[0].children?.[0].text).toBe("本机甲🙂乙后台");
});

it.each([false, true])("后台改正文时只同步发生修改的附件属性（更换附件：%s）", async changed => {
  const contract = await prepareContentContract("test.resource-text", {
      type: "resource-text",
      dataVersion: 1,
      kind: "block",
      resources: [{ path: "url", kind: "image" }],
    }),
    contracts = { [contract.id]: contract.contract };
  const canonical: ContentNode[] = [
    {
      type: "resource-text",
      tauContract: contract.id,
      collabId: "image-text",
      url: "https://assets.example.test/original.png",
      children: [{ type: "formatted", text: "原文" }],
    },
  ];
  const doc = keep(
    await createNodeDocument(
      { documentId: "resources", baselineId: "original", epoch: 0 },
      { title: "", bannerBg: "", bannerPosition: "center", content: canonical },
      contracts
    )
  );
  const state = Uint8Array.from(Y.encodeStateAsUpdate(doc)),
    hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", state)), value =>
      value.toString(16).padStart(2, "0")
    ).join("");
  const before = {
    revision: "before",
    contracts,
    content: [{ ...canonical[0], url: "/mobile/local/original.png" }],
  };
  const after = {
    revision: "after",
    contracts,
    content: [
      {
        ...before.content[0],
        url: changed ? "https://assets.example.test/replaced.png" : before.content[0].url,
        children: [{ type: "formatted", text: "正文修改" }],
      },
    ],
  };
  const recovered = keep(
    await reconcileContentProjection({ state, hash, projectionRevision: before.revision }, after, [
      {
        id: "70000000000000000000000000000001",
        baseHash: hash,
        kind: "snapshot",
        payload: JSON.stringify({ before, after }),
      },
    ])
  );
  expect(readNodeDocument(recovered).content[0]).toMatchObject({
    url: changed ? after.content[0].url : canonical[0].url,
    children: [{ text: "正文修改" }],
  });
});
