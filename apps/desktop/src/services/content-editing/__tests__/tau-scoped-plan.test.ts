import * as Y from "yjs";
import { expect, it } from "vitest";
import type { Descendant } from "slate";
import {
  buildScopedContentUpdate,
  NodeTree,
  readDocumentIdentity,
  readNodeDocument,
  validateNodeDocument,
  type ContentNode,
} from "@tau/collaboration";
import { createTestDocument } from "@tau/collaboration/src/testing/node-document";
import { validateContentContracts } from "@tau/db-schema/content-contracts";
import { applyEditOperations } from "../edit-engine";
import { createContentSnapshot, offsetToMarkdownPoint } from "../snapshot";
import { compileTauScopedPlan } from "../tau-scoped-plan";
import type { ContentSnapshot, InsertOperation } from "../types";

const paragraph = (collabId: string, text: string): ContentNode => ({
  type: "paragraph",
  collabId,
  children: [{ type: "formatted", text }],
});

async function openDocument(content: ContentNode[]) {
  const document = await createTestDocument(
    { title: "", bannerBg: "", bannerPosition: "center", content },
    { documentId: "insert-document", baselineId: "base", epoch: 0 }
  );
  const tree = new NodeTree(document);
  try {
    const contracts = await validateContentContracts(tree.contracts.toJSON());
    const original = readNodeDocument(document).content;
    const snapshot = createContentSnapshot(original as Descendant[], "database", 1, { contracts });
    snapshot.editState = {
      contentId: 1,
      databaseName: "library",
      identity: readDocumentIdentity(document),
      state: Y.encodeStateAsUpdate(document),
    };
    return { document, snapshot, original };
  } finally {
    tree.dispose();
  }
}

async function applyInsert(document: Y.Doc, snapshot: ContentSnapshot, operation: InsertOperation) {
  const operations = [operation];
  const { patches } = applyEditOperations({ snapshot, operations, selection: null });
  const { plan } = await compileTauScopedPlan(snapshot, patches, operations);
  const { update, inverse } = await buildScopedContentUpdate(document, plan);
  Y.applyUpdate(document, update);
  await validateNodeDocument(document);
  return inverse;
}

const positions: { position: InsertOperation["position"]; headerIndex: number }[] = [
  { position: "start", headerIndex: 0 },
  { position: "before", headerIndex: 0 },
  { position: "end", headerIndex: 1 },
  { position: "after", headerIndex: 1 },
  { position: undefined, headerIndex: 1 },
];

// 新建笔记的块边界插入曾被误报为修改协议元信息，重读也无法恢复。
it.each(positions.flatMap(position => ["", "已有段落"].map(text => ({ ...position, text }))))(
  '使用 $position 在 "$text" 的块边界插入标题并撤销时保留原段落',
  async ({ position, headerIndex, text }) => {
    const { document, snapshot, original } = await openDocument([paragraph("target", text)]);
    try {
      const inverse = await applyInsert(document, snapshot, {
        op: "insert",
        locator: { kind: "block-id", blockId: "target" },
        position,
        text: "\n# 新标题\n",
      });
      const result = readNodeDocument(document).content;
      expect(result[headerIndex]).toMatchObject({
        type: "header",
        level: 1,
        children: [{ text: "新标题" }],
      });
      expect(result.filter(node => node.collabId !== result[headerIndex].collabId)).toEqual(
        original
      );
      if (!inverse) throw new Error("插入缺少撤销操作");
      Y.applyUpdate(document, (await buildScopedContentUpdate(document, inverse)).update);
      expect(readNodeDocument(document).content).toEqual(original);
      await validateNodeDocument(document);
    } finally {
      document.destroy();
    }
  }
);

it("省略 position 时在目标段落后插入，不影响后面的段落", async () => {
  const { document, snapshot, original } = await openDocument([
    paragraph("first", "前文"),
    paragraph("target", "目标"),
    paragraph("last", "后文"),
  ]);
  try {
    await applyInsert(document, snapshot, {
      op: "insert",
      locator: { kind: "slate-path", path: [1] },
      text: "\n# 新标题\n",
    });
    expect(readNodeDocument(document).content).toMatchObject([
      original[0],
      original[1],
      { type: "header", children: [{ text: "新标题" }] },
      original[2],
    ]);
  } finally {
    document.destroy();
  }
});

it.each([
  { position: "start", expected: "甲新乙丙" },
  { position: "before", expected: "甲新乙丙" },
  { position: "end", expected: "甲乙新丙" },
  { position: "after", expected: "甲乙新丙" },
  { position: undefined, expected: "甲乙新丙" },
] as const)("使用 $position 在块内文字旁插入时保持节点身份", async ({ position, expected }) => {
  const { document, snapshot, original } = await openDocument([paragraph("target", "甲乙丙")]);
  try {
    const offset = snapshot.markdown.indexOf("乙");
    await applyInsert(document, snapshot, {
      op: "insert",
      locator: {
        kind: "markdown-range",
        start: offsetToMarkdownPoint(offset, snapshot.lineOffsets),
        end: offsetToMarkdownPoint(offset + 1, snapshot.lineOffsets),
      },
      position,
      text: "新",
    });
    expect(readNodeDocument(document).content).toEqual([
      { ...original[0], children: [{ type: "formatted", text: expected }] },
    ]);
  } finally {
    document.destroy();
  }
});

it("在文档契约元信息内插入仍被拒绝且正文保持完整", async () => {
  const { document, snapshot } = await openDocument([paragraph("target", "正文")]);
  try {
    const before = Y.encodeStateAsUpdate(document);
    const point = offsetToMarkdownPoint(
      snapshot.markdown.indexOf('"contracts"'),
      snapshot.lineOffsets
    );
    await expect(
      applyInsert(document, snapshot, {
        op: "insert",
        locator: { kind: "markdown-range", start: point, end: point },
        text: "修改",
      })
    ).rejects.toMatchObject({ code: "IMMUTABLE_METADATA" });
    expect(Y.encodeStateAsUpdate(document)).toEqual(before);
  } finally {
    document.destroy();
  }
});
