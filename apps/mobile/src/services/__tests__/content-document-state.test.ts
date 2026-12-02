import { afterEach, expect, it } from "vitest";
import * as Y from "yjs";
import {
  base64ToBytes,
  bytesToBase64,
  CollaborationError,
  createNodeDocument,
  NodeTree,
  readNodeDocument,
} from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { ContentSaveSnapshot } from "../content-document-state";
import type { ContentDetailResponse } from "../../types";

const documents: Y.Doc[] = [];
const context = { database: "fixture", generation: "generation", version: 0 };
afterEach(() => {
  for (const doc of documents.splice(0)) doc.destroy();
});

async function fixture() {
  const paragraph = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const doc = await createNodeDocument(
    { documentId: "document", baselineId: "baseline", epoch: 0 },
    {
      title: "",
      bannerBg: "",
      bannerPosition: "center",
      content: [
        {
          type: "paragraph",
          collabId: "p",
          tauContract: paragraph.id,
          children: [{ type: "formatted", text: "原文" }],
        },
      ],
    },
    { [paragraph.id]: paragraph.contract }
  );
  documents.push(doc);
  const bytes = Uint8Array.from(Y.encodeStateAsUpdate(doc));
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  const base = { state: bytesToBase64(bytes), hash, projectionRevision: "observed-revision" };
  const head = {
    contentId: 7,
    librarySourceId: "source",
    documentId: "document",
    revision: "observed-revision",
    stateHash: hash,
  };
  return { doc, head, base };
}

function decode(state: string) {
  const doc = new Y.Doc({ gc: false });
  documents.push(doc);
  Y.applyUpdate(doc, base64ToBytes(state));
  return doc;
}

it("捕获后到来的输入、契约与详情修订不能混入排队候选，二进制与投影对应原时刻", async () => {
  const { doc, head, base } = await fixture();
  expect(() =>
    ContentSaveSnapshot.capture(doc, { ...head, revision: "cold-write" }, context, { base })
  ).toThrow(CollaborationError);
  const observedContext = { ...context };
  const snapshot = ContentSaveSnapshot.capture(doc, head, observedContext, { base }),
    tree = new NodeTree(doc);
  try {
    tree.insertText("p", 0, "后来", {});
    const extra = await prepareContentContract("tau.heading", {
      type: "header",
      dataVersion: 1,
      kind: "block",
    });
    await tree.installContracts({ [extra.id]: extra.contract }, {});
    head.revision = "unobserved-revision";
    head.stateHash = "unobserved-hash";
    observedContext.generation = "unobserved-generation";
    observedContext.version++;
    const prepared = await snapshot.prepare();
    const recovered = decode(prepared.documentState.state);
    expect(readNodeDocument(recovered).content[0].children?.[0].text).toBe("原文");
    expect(prepared.content[0].children?.[0].text).toBe("原文");
    expect(prepared.contracts[extra.id]).toBeUndefined();
    expect(prepared.expectedRevision).toBe("observed-revision");
    expect(prepared.documentState.expectedHash).toBe(base.hash);
    expect(snapshot.context).toEqual(context);
    prepared.content[0].children = [{ text: "调用方修改返回对象" }];
    prepared.documentState.hash = "changed";
    const retried = await snapshot.prepare();
    expect(retried.content[0].children?.[0].text).toBe("原文");
    expect(retried.documentState.hash).not.toBe("changed");
  } finally {
    tree.dispose();
  }
});

it("仅删除造成的状态向量不变仍产生不同检查点，删除信息可恢复", async () => {
  const { doc, head, base } = await fixture(),
    tree = new NodeTree(doc),
    before = await ContentSaveSnapshot.capture(doc, head, context, { base }).prepare(),
    vector = Y.encodeStateVector(doc);
  try {
    tree.deleteText("p", 0, 1, {});
    const after = await ContentSaveSnapshot.capture(doc, head, context, { base }).prepare();
    expect(Y.encodeStateVector(doc)).toEqual(vector);
    expect(after.documentState.hash).not.toBe(before.documentState.hash);
    expect(readNodeDocument(decode(after.documentState.state)).content[0].children?.[0].text).toBe(
      "文"
    );
  } finally {
    tree.dispose();
  }
});

it("旧缓存的实际编码身份由完整来源证明保留，不能仅凭本机编号采用另一份缓存", async () => {
  const f = await fixture();
  const legacy = await createNodeDocument(
    { documentId: "local:source:document:7", baselineId: "legacy", epoch: 0 },
    readNodeDocument(f.doc),
    f.doc.getMap("node-tree:contracts").toJSON()
  );
  documents.push(legacy);
  const source = { ...f.head, stateHash: undefined, createTime: 1 };
  const initialMetadata = {
    baselineId: "legacy",
    epoch: 0,
    source: {
      databaseName: "fixture",
      contentId: 7,
      contentCreatedAt: 1,
      librarySourceId: "source",
      contentDocumentId: "document",
      projectionRevision: source.revision,
    },
  };
  expect(() => ContentSaveSnapshot.capture(legacy, source, context)).toThrow(CollaborationError);
  const prepared = await ContentSaveSnapshot.capture(legacy, source, context, {
    initialMetadata,
  }).prepare();
  expect(prepared.expectedDocumentId).toBe("document");
  expect(decode(prepared.documentState.state).getMap("meta").get("documentId")).toBe(
    "local:source:document:7"
  );
  expect(() =>
    ContentSaveSnapshot.capture(legacy, { ...source, createTime: 2 }, context, { initialMetadata })
  ).toThrow(CollaborationError);
});

it("建立首个检查点时必须采用持久标题，不能用空串或界面占位标题代替", async () => {
  const { doc, head } = await fixture();
  const source = { ...head, stateHash: undefined, documentTitle: "持久标题" };
  expect(() => ContentSaveSnapshot.capture(doc, source, context)).toThrow(CollaborationError);
  doc.getText("title").insert(0, "内容 #7");
  expect(() => ContentSaveSnapshot.capture(doc, source, context)).toThrow(CollaborationError);
  doc.getText("title").delete(0, doc.getText("title").length);
  doc.getText("title").insert(0, source.documentTitle);
  const candidate = ContentSaveSnapshot.capture(doc, source, context);
  source.documentTitle = "保存排队后的新名字";
  const prepared = await candidate.prepare();
  expect(prepared.documentState.expectedTitle).toBe("持久标题");
  expect(decode(prepared.documentState.state).getText("title").toString()).toBe("持久标题");
});

it("只有同一候选的来源、正文、契约与二进制摘要回执才能确认保存", async () => {
  const { doc, head, base } = await fixture(),
    snapshot = ContentSaveSnapshot.capture(doc, head, context, { base }),
    prepared = await snapshot.prepare();
  const receipt: ContentDetailResponse = {
    ...head,
    contentId: 7,
    createTime: 1,
    updateTime: 2,
    count: 2,
    card: null,
    content: prepared.content as ContentDetailResponse["content"],
    contracts: prepared.contracts,
    revision: "committed-revision",
    stateHash: prepared.documentState.hash,
  };
  await expect(snapshot.assertCommitted(receipt)).resolves.toBeUndefined();
  await expect(
    snapshot.assertCommitted({ ...receipt, stateHash: "different" })
  ).rejects.toMatchObject({ code: "CONTENT_STATE_CONFLICT" });
  await expect(
    snapshot.assertCommitted({ ...receipt, librarySourceId: "other-source" })
  ).rejects.toMatchObject({ code: "CONTENT_STATE_CONFLICT" });
  await expect(snapshot.assertCommitted({ ...receipt, content: [] })).rejects.toMatchObject({
    code: "CONTENT_STATE_CONFLICT",
  });
  await expect(snapshot.assertCommitted({ ...receipt, contracts: {} })).rejects.toMatchObject({
    code: "CONTENT_STATE_CONFLICT",
  });
  await expect(
    snapshot.assertCommitted({ ...receipt, documentTitle: "其他标题" })
  ).rejects.toMatchObject({
    code: "CONTENT_STATE_CONFLICT",
  });
});

it("仅状态向量相同但缺少已观察删除的候选不能覆盖检查点", async () => {
  const { doc, head } = await fixture(),
    stale = decode(bytesToBase64(Y.encodeStateAsUpdate(doc))),
    tree = new NodeTree(doc);
  try {
    tree.deleteText("p", 0, 1, {});
    expect(Y.encodeStateVector(stale)).toEqual(Y.encodeStateVector(doc));
    const bytes = Uint8Array.from(Y.encodeStateAsUpdate(doc));
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    const base = { state: bytesToBase64(bytes), hash, projectionRevision: head.revision };
    const snapshot = ContentSaveSnapshot.capture(stale, { ...head, stateHash: hash }, context, {
      base,
    });
    await expect(snapshot.prepare()).rejects.toMatchObject({ code: "CONTENT_STATE_CONFLICT" });
    expect(readNodeDocument(stale).content[0].children?.[0].text).toBe("原文");
  } finally {
    tree.dispose();
  }
});
