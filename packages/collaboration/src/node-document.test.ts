import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { NodeTree } from "./node-tree";
import {
  applyNodeDocumentUpdate,
  createNodeDocument,
  createInitialNodeDocument,
  readNodeDocument,
  validateNodeDocument,
} from "./node-document";

const identity = { documentId: "document", baselineId: "baseline", epoch: 1 };
async function setup() {
  const { id, contract } = await prepareContentContract("test", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const doc = await createNodeDocument(
    identity,
    {
      title: "测试",
      bannerBg: "",
      bannerPosition: "center",
      content: [
        { type: "paragraph", collabId: "A", tauContract: id, children: [{ text: "甲乙" }] },
        { type: "paragraph", collabId: "B", tauContract: id, children: [{ text: "丙" }] },
      ],
    },
    { [id]: contract }
  );
  const fork = new Y.Doc();
  Y.applyUpdate(fork, Y.encodeStateAsUpdate(doc));
  return {
    doc,
    fork,
    tree: new NodeTree(fork),
    contractId: id,
    dispose: () => {
      doc.destroy();
      fork.destroy();
    },
  };
}

describe("节点文档协议与增量准入", () => {
  it("首次规范化保留模型允许的深层属性，并冻结等待期间的输入", async () => {
    const f = await setup(),
      content = readNodeDocument(f.doc),
      contracts = f.doc.getMap("node-tree:contracts").toJSON();
    let nested: unknown = "原值";
    for (let depth = 0; depth < 62; depth++) nested = { child: nested };
    content.content[0].pluginData = nested;
    const standard = await createNodeDocument(identity, content, contracts);
    let initial: Y.Doc | undefined;
    try {
      const pending = createInitialNodeDocument(
        { sourceId: "library", documentId: "initial", revision: "observed" },
        content,
        contracts
      );
      content.title = "晚到标题";
      content.content[0].pluginData = null;
      initial = await pending;
      expect(readNodeDocument(initial).title).toBe("测试");
      expect(readNodeDocument(initial).content).toEqual(readNodeDocument(standard).content);
    } finally {
      initial?.destroy();
      standard.destroy();
      f.dispose();
    }
  });
  it("完整首次输入相同的独立初始化可合并日后编辑，键序与宿主寻址不改变共同起点", async () => {
    const f = await setup(),
      content = readNodeDocument(f.doc),
      contracts = f.doc.getMap("node-tree:contracts").toJSON();
    const source = { sourceId: "library", documentId: "new-document", revision: "observed" };
    const desktopSource = { ...source, route: "desktop-only" };
    const left = await createInitialNodeDocument(desktopSource, content, contracts);
    const peer = await createInitialNodeDocument(
      source,
      {
        bannerPosition: content.bannerPosition,
        content: content.content.map(node => ({
          children: node.children,
          tauContract: node.tauContract,
          collabId: node.collabId,
          type: node.type,
        })),
        title: content.title,
        bannerBg: content.bannerBg,
      },
      contracts
    );
    const a = new NodeTree(left),
      b = new NodeTree(peer);
    try {
      expect(Y.encodeStateAsUpdate(left)).toEqual(Y.encodeStateAsUpdate(peer));
      expect(left.clientID).not.toBe(peer.clientID);
      a.insertText("A", 0, "本机", {});
      b.insertText("A", 2, "对方", {});
      Y.applyUpdate(left, Y.encodeStateAsUpdate(peer));
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(left));
      expect(readNodeDocument(left).content[0].children?.[0].text).toBe("本机甲乙对方");
      expect(Y.encodeStateAsUpdate(left)).toEqual(Y.encodeStateAsUpdate(peer));
    } finally {
      a.dispose();
      b.dispose();
      left.destroy();
      peer.destroy();
      f.dispose();
    }
  });
  it("仅本机准入显式保留图片路径，同一文档及增量不能直接进入共享", async () => {
    const image = await prepareContentContract("tau.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [{ path: "url", kind: "image" }],
    });
    const doc = await createNodeDocument(
      identity,
      {
        title: "本机",
        bannerBg: "",
        bannerPosition: "center",
        content: [
          {
            type: "image",
            collabId: "image",
            tauContract: image.id,
            url: "~/.editor/resources/image.png",
            children: [{ text: "" }],
          },
        ],
      },
      { [image.id]: image.contract },
      { allowLocalResources: true }
    );
    const peer = new Y.Doc({ gc: false });
    let accepted: Y.Doc | undefined;
    try {
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      await expect(validateNodeDocument(peer, identity)).rejects.toMatchObject({
        code: "INVALID_DOCUMENT",
      });
      const tree = new NodeTree(peer);
      tree.setProperties("image", { url: "~/.editor/resources/replaced.webp" }, null);
      tree.dispose();
      const update = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc));
      await expect(applyNodeDocumentUpdate(doc, update, identity)).rejects.toMatchObject({
        code: "INVALID_DOCUMENT",
      });
      accepted = await applyNodeDocumentUpdate(doc, update, identity, {
        allowLocalResources: true,
      });
      expect(readNodeDocument(accepted).content[0].url).toBe("~/.editor/resources/replaced.webp");
    } finally {
      accepted?.destroy();
      peer.destroy();
      doc.destroy();
    }
  });
  it("标题保留原有文本增量合并语义", async () => {
    const { doc, fork, dispose } = await setup();
    let accepted: Y.Doc | undefined;
    try {
      doc.getText("title").insert(0, "甲");
      fork.getText("title").insert(2, "乙");
      accepted = await applyNodeDocumentUpdate(doc, Y.encodeStateAsUpdate(fork), identity);
      expect(readNodeDocument(accepted).title).toBe("甲测试乙");
    } finally {
      accepted?.destroy();
      dispose();
    }
  });
  it("空正文的未分配共享根可以经过二进制往返恢复", async () => {
    const doc = await createNodeDocument(
      identity,
      { title: "", bannerBg: "", bannerPosition: "center", content: [] },
      {}
    );
    const restored = new Y.Doc();
    try {
      Y.applyUpdate(restored, Y.encodeStateAsUpdate(doc));
      await validateNodeDocument(restored, identity);
      expect(readNodeDocument(restored).content).toEqual([]);
    } finally {
      doc.destroy();
      restored.destroy();
    }
  });
  it("当前内容入口拒绝旧协议，不创建新根或改写输入", () => {
    const doc = new Y.Doc();
    doc.getMap("meta").set("version", 1);
    try {
      const roots = [...doc.share.keys()],
        before = Y.encodeStateAsUpdate(doc);
      expect(() => readNodeDocument(doc)).toThrow("协议");
      expect([...doc.share.keys()]).toEqual(roots);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    } finally {
      doc.destroy();
    }
  });
  it("按契约建立净化基线，保存读取后仍可验证", async () => {
    const { doc, dispose } = await setup();
    try {
      await validateNodeDocument(doc, identity);
      expect(readNodeDocument(doc).content[0]).toMatchObject({ collabId: "A" });
    } finally {
      dispose();
    }
  });

  it("拆分、合并与撤销通过结构和稳定身份校验", async () => {
    const { doc, fork, tree, contractId, dispose } = await setup();
    const origin = {},
      history = tree.createUndoManager({ trackedOrigins: new Set([origin]), captureTimeout: 0 });
    let previous = doc;
    try {
      for (const action of [
        () =>
          tree.splitNode(
            "A",
            1,
            { type: "paragraph", collabId: "C", tauContract: contractId, children: [] },
            origin
          ),
        () => tree.mergeNodes("C", "A", origin),
        () => history.undo(),
        () => history.undo(),
        () => history.redo(),
      ]) {
        action();
        const accepted = await applyNodeDocumentUpdate(
          previous,
          Y.encodeStateAsUpdate(fork, Y.encodeStateVector(previous)),
          identity
        );
        expect(readNodeDocument(accepted)).toEqual(readNodeDocument(fork));
        if (previous !== doc) previous.destroy();
        previous = accepted;
      }
    } finally {
      if (previous !== doc) previous.destroy();
      history.destroy();
      dispose();
    }
  });

  it.each(["epoch", "baselineId", "documentId"])("普通增量不能修改 %s", async key => {
    const { doc, fork, dispose } = await setup();
    try {
      fork.getMap("meta").set(key, key === "epoch" ? 2 : "different");
      await expect(
        applyNodeDocumentUpdate(doc, Y.encodeStateAsUpdate(fork), identity)
      ).rejects.toMatchObject({ code: "BASELINE_CONFLICT" });
      expect(doc.getMap("meta").get(key)).toBe(identity[key as keyof typeof identity]);
    } finally {
      dispose();
    }
  });

  it("不接受删除和重建稳定文字根，即使可见 JSON 相同", async () => {
    const { doc, fork, tree, dispose } = await setup();
    try {
      const replacement = new Y.XmlText();
      replacement.insert(0, "甲乙");
      tree.record("A").set("content", replacement);
      await expect(
        applyNodeDocumentUpdate(doc, Y.encodeStateAsUpdate(fork), identity)
      ).rejects.toMatchObject({ code: "CONTENT_IDENTITY_CHANGED" });
    } finally {
      dispose();
    }
  });

  it("缺先行结构的更新不被确认为空提交，补齐后可重试", async () => {
    const { doc, tree, fork, dispose } = await setup();
    const updates: Uint8Array[] = [];
    fork.on("update", (update: Uint8Array) => updates.push(update));
    let accepted: Y.Doc | undefined, final: Y.Doc | undefined;
    try {
      tree.insertText("A", 2, "新增", {});
      tree.insertText("A", 4, "依赖", {});
      await expect(applyNodeDocumentUpdate(doc, updates[1], identity)).rejects.toMatchObject({
        code: "MISSING_DEPENDENCIES",
      });
      expect(readNodeDocument(doc).content[0].children?.[0].text).toBe("甲乙");
      accepted = await applyNodeDocumentUpdate(doc, updates[0], identity);
      final = await applyNodeDocumentUpdate(accepted, updates[1], identity);
      expect(readNodeDocument(final)).toEqual(readNodeDocument(fork));
    } finally {
      accepted?.destroy();
      final?.destroy();
      dispose();
    }
  });

  it("更新不能篡改不可变契约，拒绝后原文档不变", async () => {
    const { doc, tree, fork, contractId, dispose } = await setup();
    try {
      const before = Y.encodeStateAsUpdate(doc);
      tree.contracts.set(contractId, { ...tree.contracts.get(contractId)!, dataVersion: 2 });
      await expect(
        applyNodeDocumentUpdate(doc, Y.encodeStateAsUpdate(fork), identity)
      ).rejects.toThrow();
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    } finally {
      dispose();
    }
  });

  it("小增量使完整正文超过 8 MiB 时拒绝，原文档保持完整", async () => {
    const { doc, fork, tree, dispose } = await setup();
    const byteLimit = 8 * 1024 * 1024;
    let nearLimit: Y.Doc | undefined;
    try {
      tree.insertText("A", 0, "a".repeat(byteLimit - 4096), null);
      nearLimit = await applyNodeDocumentUpdate(doc, Y.encodeStateAsUpdate(fork), identity);
      const saved = Buffer.from(Y.encodeStateAsUpdate(nearLimit));
      expect(saved.byteLength).toBeLessThanOrEqual(byteLimit);
      const vector = Y.encodeStateVector(nearLimit);
      tree.insertText("B", 0, "b".repeat(8192), null);
      const delta = Y.encodeStateAsUpdate(fork, vector);
      expect(delta.byteLength).toBeLessThan(byteLimit);
      expect(Y.encodeStateAsUpdate(fork).byteLength).toBeGreaterThan(byteLimit);
      await expect(applyNodeDocumentUpdate(nearLimit, delta, identity)).rejects.toMatchObject({
        code: "DOCUMENT_TOO_LARGE",
      });
      expect(saved.equals(Y.encodeStateAsUpdate(nearLimit))).toBe(true);
    } finally {
      nearLimit?.destroy();
      dispose();
    }
  });

  it("节点缺少契约时不能建立新格式文档", async () => {
    await expect(
      createNodeDocument(
        identity,
        {
          title: "",
          bannerBg: "",
          bannerPosition: "center",
          content: [{ type: "paragraph", children: [{ text: "保留" }] }],
        },
        {}
      )
    ).rejects.toMatchObject({ code: "MISSING_CONTRACT" });
  });
});
