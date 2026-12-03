import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { Editor, Node, Transforms, createEditor, type Descendant } from "slate";
import { createEditorKit, consoleErrorReporter } from "@tau/editor";
import {
  addColumn,
  columnsExtensions,
  removeColumn,
  splitBlockIntoColumns,
  type ColumnsElement,
} from "@tau/editor/extensions/columns";
import { createNodeDocument, NodeTree } from "@tau/collaboration";
import { ElementContractCatalog } from "../../../plugins/src/editor-contracts";
import {
  createCircuitBreaker,
  withElementBehaviors,
} from "../../../editor/src/core/kit/extensionGuard";
import { withNodeTree } from "../withNodeTree";

const paragraph = (text: string) => ({
  type: "paragraph" as const,
  children: [{ type: "formatted" as const, text }],
});
const layout = (...values: string[]): ColumnsElement => ({
  type: "columns",
  children: values.map(text => ({ type: "column", children: [paragraph(text)] })),
});

async function setup(content: Descendant[]) {
  const kit = createEditorKit({ extensions: columnsExtensions });
  const catalog = await ElementContractCatalog.prepare(
    kit.extensions.map(({ id, elements }) => ({ owner: id, elements: elements ?? [] }))
  );
  const initial = await catalog.createDocument(content);
  const base = await createNodeDocument(
    { documentId: "columns", baselineId: "base", epoch: 0 },
    { title: "", bannerBg: "", bannerPosition: "center", content: initial.content },
    { ...catalog.dictionary, ...initial.contracts }
  );
  const makePeer = () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
    const tree = new NodeTree(doc);
    const editor = withNodeTree(
      withElementBehaviors(
        createEditor(),
        kit.assembly.behaviors,
        createCircuitBreaker(() => consoleErrorReporter)
      ),
      tree,
      {},
      {
        normalizeOnConnect: false,
        currentContract: type => catalog.current(type)?.id,
        resolveVersion: node => catalog.resolve({ ...node }),
      }
    );
    editor.connectNodeTree();
    return { tree, editor, doc };
  };
  const left = makePeer(),
    right = makePeer();
  base.destroy();
  const exchange = async () => {
    const send = () => {
      const a = Y.encodeStateAsUpdate(left.doc, Y.encodeStateVector(right.doc));
      const b = Y.encodeStateAsUpdate(right.doc, Y.encodeStateVector(left.doc));
      Y.applyUpdate(left.doc, b);
      Y.applyUpdate(right.doc, a);
    };
    send();
    await Promise.resolve();
    send();
    await Promise.resolve();
    expect(left.tree.read()).toEqual(right.tree.read());
    for (const peer of [left, right]) expect(peer.editor.children).toEqual(peer.tree.read());
  };
  return {
    left,
    right,
    exchange,
    dispose: () => {
      for (const peer of [left, right]) {
        peer.editor.disposeNodeTree();
        peer.doc.destroy();
      }
    },
  };
}

describe("分栏共享树", () => {
  it("两端各删一列后保留同一父级，后续回车写入仍收敛", async () => {
    const { left, right, exchange, dispose } = await setup([
      layout("A", "B", "C"),
      paragraph("tail"),
    ]);
    try {
      removeColumn(left.editor, [0, 0]);
      removeColumn(right.editor, [0, 2]);
      await exchange();
      expect(left.editor.children.map(n => n.type)).toEqual(["paragraph", "paragraph"]);
      Transforms.select(left.editor, Editor.end(left.editor, [0]));
      left.editor.insertBreak();
      left.editor.insertText("typed");
      await exchange();
      expect(right.editor.children.map(n => Node.string(n))).toEqual(["B", "typed", "tail"]);
    } finally {
      dispose();
    }
  });
  it("并发新增第五列时合并多出的列并保留两端新增的原块", async () => {
    const { left, right, exchange, dispose } = await setup([layout("A", "B", "C")]);
    try {
      for (const [peer, value] of [
        [left, "L"],
        [right, "R"],
      ] as const) {
        addColumn(peer.editor, [0], 3);
        peer.editor.insertText(value);
      }
      await exchange();
      const group = left.editor.children[0] as ColumnsElement;
      expect(group.children).toHaveLength(4);
      expect(group.children[3].children.map(n => Node.string(n)).sort()).toEqual(["L", "R"]);
    } finally {
      dispose();
    }
  });
  it("撤销分栏保留刚输入的文字，重做保留被移动的块身份", async () => {
    const { left, exchange, dispose } = await setup([paragraph("A")]);
    try {
      const original = left.tree.read()[0].collabId;
      Transforms.select(left.editor, Editor.end(left.editor, [0]));
      left.editor.insertText("B");
      splitBlockIntoColumns(left.editor, [0]);
      left.editor.undo();
      expect(left.tree.read()[0]).toMatchObject({
        type: "paragraph",
        collabId: original,
        children: [{ text: "AB" }],
      });
      left.editor.redo();
      await exchange();
      expect(left.tree.read()[0]).toMatchObject({
        type: "columns",
        children: [{ children: [{ collabId: original }] }, {}],
      });
    } finally {
      dispose();
    }
  });
});
