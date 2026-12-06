import { expect, it } from "vitest";
import * as Y from "yjs";
import { createTestDocument } from "./testing/node-document";
import { NodeTree, observedNodeIds } from "./node-tree";
import {
  buildScopedContentUpdate,
  captureScopedTextEdit,
  ScopedContentEditContext,
} from "./scoped-content-edit";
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

it("连续候选接续包含段间纯删除和其他块修改，撤销只恢复自己的文字", async () => {
  const { doc, tree } = await fixture();
  const context = new ScopedContentEditContext();
  try {
    doc.getText("title").insert(0, "标题");
    const first = await context.prepare(doc, {
      edits: [captureScopedTextEdit(tree, "first", "cell", 2, 2, "甲")],
    });
    Y.applyUpdate(doc, first.update);
    first.release(true);
    const vector = Y.encodeStateVector(doc);
    doc.getText("title").delete(0, 1);
    expect(Y.encodeStateVector(doc)).toEqual(vector);
    tree.insertText("tail", 0, "人工", null);
    const second = await context.prepare(doc, {
      edits: [captureScopedTextEdit(tree, "second", "cell", 3, 3, "乙")],
    });
    expect(second.candidate).toBe(first.candidate);
    expect(second.candidate.getText("title").toString()).toBe("题");
    await validateNodeDocument(second.candidate);
    Y.applyUpdate(doc, second.update);
    second.release(true);
    const undo = await buildScopedContentUpdate(
      doc,
      {
        edits: [...(first.inverse?.edits ?? []), ...(second.inverse?.edits ?? [])],
      },
      { undo: true }
    );
    Y.applyUpdate(doc, undo.update);
    expect(children(children(children(tree.snapshot()[0])[0])[0])[0].text).toBe("原文");
    expect(children(tree.nodeSnapshot("tail"))[0].text).toBe("人工尾");
    expect(doc.getText("title").toString()).toBe("题");
    context.dispose();
    expect(second.candidate.isDestroyed).toBe(true);
  } finally {
    context.dispose();
    tree.dispose();
    doc.destroy();
  }
});

it("未提交候选和冲突候选均被废弃，重试不能带入失败文字", async () => {
  const { doc, tree } = await fixture();
  const context = new ScopedContentEditContext();
  try {
    const edit = captureScopedTextEdit(tree, "edit", "cell", 2, 2, "失败文字");
    const first = await context.prepare(doc, { edits: [edit] });
    first.release(false);
    expect(first.candidate.isDestroyed).toBe(true);
    const rejected = { ...edit, expected: [{ text: "已过期", marks: {} }] };
    await expect(context.prepare(doc, { edits: [rejected] })).rejects.toMatchObject({
      code: "SCOPE_CONFLICT",
    });
    const next = await context.prepare(doc, { edits: [{ ...edit, text: "成功" }] });
    Y.applyUpdate(doc, next.update);
    next.release(true);
    expect(children(children(children(tree.snapshot()[0])[0])[0])[0].text).toBe("原文成功");
    context.dispose();
    await expect(context.prepare(doc, { edits: [edit] })).rejects.toThrow("上下文不可用");
  } finally {
    context.dispose();
    tree.dispose();
    doc.destroy();
  }
});

it("源文档实例切换后丢弃旧候选，不把旧分支文字带入新会话", async () => {
  const { doc, tree } = await fixture();
  const context = new ScopedContentEditContext();
  const replacement = new Y.Doc({ gc: false });
  Y.applyUpdate(replacement, Y.encodeStateAsUpdate(doc));
  const replacementTree = new NodeTree(replacement);
  try {
    const edit = captureScopedTextEdit(tree, "edit", "cell", 2, 2, "旧分支");
    const previous = await context.prepare(doc, { edits: [edit] });
    Y.applyUpdate(doc, previous.update);
    previous.release(true);
    const next = await context.prepare(replacement, { edits: [{ ...edit, text: "新分支" }] });
    expect(previous.candidate.isDestroyed).toBe(true);
    Y.applyUpdate(replacement, next.update);
    next.release(true);
    expect(children(children(children(replacementTree.snapshot()[0])[0])[0])[0].text).toBe(
      "原文新分支"
    );
    expect(children(children(children(tree.snapshot()[0])[0])[0])[0].text).toBe("原文旧分支");
  } finally {
    context.dispose();
    replacementTree.dispose();
    replacement.destroy();
    tree.dispose();
    doc.destroy();
  }
});
