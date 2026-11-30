import { expect, it } from "vitest";
import * as Y from "yjs";
import { createTestDocument } from "./testing/node-document";
import { NodeTree, observedNodeIds } from "./node-tree";
import { buildScopedContentUpdate } from "./scoped-content-edit";
import { validateNodeDocument } from "./node-document";
import type { ContentNode } from "./protocol";

async function fixture() {
  const doc = await createTestDocument(
    {
      title: "",
      bannerBg: "",
      bannerPosition: "center",
      content: [
        {
          type: "table",
          collabId: "table",
          children: [
            {
              type: "table-row",
              collabId: "row",
              color: "blue",
              children: [{ type: "table-cell", collabId: "cell", children: [{ text: "原文" }] }],
            },
          ],
        },
        { type: "paragraph", collabId: "tail", children: [{ text: "尾" }] },
      ],
    },
    { documentId: "undo-delete", baselineId: "base", epoch: 0 },
    ["paragraph", "table", "table-row", "table-cell"].map(type => ({
      type,
      dataVersion: 1,
      kind: "block" as const,
    }))
  );
  return { doc, tree: new NodeTree(doc) };
}
const children = (node: ContentNode) => {
  if (!node.children) throw new Error("缺少子树");
  return node.children;
};
it.each(["文字", "颜色", "新增子树"])(
  "删除后送达的%s在撤销删除时保留原身份和当前内容",
  async scenario => {
    const { doc, tree } = await fixture();
    const peer = new Y.Doc({ gc: false });
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    const remote = new NodeTree(peer);
    try {
      const original = tree.snapshot();
      const expected = structuredClone(original);
      const vector = Y.encodeStateVector(peer);
      if (scenario === "文字") {
        remote.insertText("cell", 2, "迟到", null);
        children(children(children(expected[0])[0])[0])[0].text = "原文迟到";
      } else if (scenario === "颜色") {
        remote.setProperties("row", { color: "red" }, null);
        children(expected[0])[0].color = "red";
      } else {
        const row: ContentNode = {
          type: "table-row",
          collabId: "new-row",
          tauContract: children(original[0])[0].tauContract,
          children: [
            {
              type: "table-cell",
              collabId: "new-cell",
              tauContract: children(children(original[0])[0])[0].tauContract,
              children: [{ type: "formatted", text: "新行" }],
            },
          ],
        };
        remote.insertNode(row, "table", 1, null, true);
        children(expected[0]).push(row);
      }
      const incoming = Y.encodeStateAsUpdate(peer, vector);
      const deletion = await buildScopedContentUpdate(doc, {
        edits: [
          {
            kind: "blocks",
            id: "delete",
            left: null,
            right: "tail",
            expected: [original[0]] as (ContentNode & { collabId: string })[],
            nodes: [],
          },
        ],
      });
      Y.applyUpdate(doc, deletion.update);
      Y.applyUpdate(doc, incoming);
      await validateNodeDocument(doc);
      if (!deletion.inverse) throw new Error("缺少删除逆操作");
      const restored = await buildScopedContentUpdate(doc, deletion.inverse, { undo: true });
      Y.applyUpdate(doc, restored.update);
      await validateNodeDocument(doc);
      expect(tree.snapshot()).toEqual(expected);
    } finally {
      remote.dispose();
      peer.destroy();
      tree.dispose();
      doc.destroy();
    }
  }
);
it("撤销自己的整表删除不能清除另一作者并发的删除标记", async () => {
  const { doc, tree } = await fixture();
  const peer = new Y.Doc({ gc: false });
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const remote = new NodeTree(peer);
  try {
    const original = tree.snapshot();
    const vector = Y.encodeStateVector(peer);
    const ids = observedNodeIds([original[0]]);
    const other = remote.removeNodes(ids, null);
    if (!other) throw new Error("没有生成另一作者的删除");
    const deletion = await buildScopedContentUpdate(doc, {
      edits: [
        {
          kind: "blocks",
          id: "delete",
          left: null,
          right: "tail",
          expected: [original[0]] as (ContentNode & { collabId: string })[],
          nodes: [],
        },
      ],
    });
    Y.applyUpdate(doc, deletion.update);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, vector));
    if (!deletion.inverse) throw new Error("缺少删除逆操作");
    Y.applyUpdate(
      doc,
      (await buildScopedContentUpdate(doc, deletion.inverse, { undo: true })).update
    );
    expect(tree.snapshot()).toEqual([original[1]]);
    expect(tree.restoreRemoval(ids, other, null)).toBe(true);
    expect(tree.snapshot()).toEqual(original);
    await validateNodeDocument(doc);
  } finally {
    remote.dispose();
    peer.destroy();
    tree.dispose();
    doc.destroy();
  }
});
it("恢复位置被无关新块占用时拒绝旧逆操作，不误吞范围外内容", async () => {
  const { doc, tree } = await fixture();
  try {
    const original = tree.snapshot();
    const deletion = await buildScopedContentUpdate(doc, {
      edits: [
        {
          kind: "blocks",
          id: "delete",
          left: null,
          right: "tail",
          expected: [original[0]] as (ContentNode & { collabId: string })[],
          nodes: [],
        },
      ],
    });
    Y.applyUpdate(doc, deletion.update);
    tree.insertNode(
      {
        type: "paragraph",
        collabId: "foreign",
        tauContract: original[1].tauContract,
        children: [{ type: "formatted", text: "新段落" }],
      },
      null,
      0,
      null,
      true
    );
    const before = Y.encodeStateAsUpdate(doc);
    if (!deletion.inverse) throw new Error("缺少删除逆操作");
    await expect(
      buildScopedContentUpdate(doc, deletion.inverse, { undo: true })
    ).rejects.toMatchObject({ code: "SCOPE_CONFLICT" });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    expect(tree.snapshot()).toEqual([
      {
        type: "paragraph",
        collabId: "foreign",
        tauContract: original[1].tauContract,
        children: [{ type: "formatted", text: "新段落" }],
      },
      original[1],
    ]);
  } finally {
    tree.dispose();
    doc.destroy();
  }
});
