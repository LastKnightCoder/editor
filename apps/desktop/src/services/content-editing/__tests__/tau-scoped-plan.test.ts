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
import {
  validateContentContracts,
  type ContentContractDefinition,
} from "@tau/db-schema/content-contracts";
import { applyEditOperations } from "../edit-engine";
import { createContentSnapshot, offsetToMarkdownPoint } from "../snapshot";
import { compileTauScopedPlan } from "../tau-scoped-plan";
import type { ContentSnapshot, EditOperation, InsertOperation } from "../types";

const paragraph = (collabId: string, text: string): ContentNode => ({
  type: "paragraph",
  collabId,
  children: [{ type: "formatted", text }],
});

async function openDocument(
  content: ContentNode[],
  definitions?: readonly ContentContractDefinition[]
) {
  const document = await createTestDocument(
    { title: "", bannerBg: "", bannerPosition: "center", content },
    { documentId: "insert-document", baselineId: "base", epoch: 0 },
    definitions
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

async function applyOperation(
  document: Y.Doc,
  snapshot: ContentSnapshot,
  operation: EditOperation
) {
  const operations = [operation];
  const { patches } = applyEditOperations({ snapshot, operations, selection: null });
  const { plan } = await compileTauScopedPlan(snapshot, patches, operations);
  const { update, inverse } = await buildScopedContentUpdate(document, plan);
  Y.applyUpdate(document, update);
  await validateNodeDocument(document);
  return inverse;
}

const applyInsert = (document: Y.Doc, snapshot: ContentSnapshot, operation: InsertOperation) =>
  applyOperation(document, snapshot, operation);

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
    ).rejects.toMatchObject({
      code: "IMMUTABLE_METADATA",
      details: { reason: "metadata_region" },
    });
    expect(Y.encodeStateAsUpdate(document)).toEqual(before);
  } finally {
    document.destroy();
  }
});

// 块间空白、块尾换行、空范围与空正文曾一律落入 IMMUTABLE_METADATA，掩盖真实定位错误。
it("块尾换行、块间空白与空范围返回 UNSUPPORTED_RANGE 而非 IMMUTABLE_METADATA", async () => {
  const { document, snapshot } = await openDocument([
    paragraph("first", "第一段"),
    paragraph("second", "第二段"),
  ]);
  try {
    const before = Y.encodeStateAsUpdate(document);
    const point = (offset: number) => offsetToMarkdownPoint(offset, snapshot.lineOffsets);
    const firstBlock = snapshot.blockRanges[0];
    const gapOffset = firstBlock.end + 1;

    await expect(
      applyOperation(document, snapshot, {
        op: "delete",
        locator: {
          kind: "markdown-range",
          start: point(firstBlock.start),
          end: point(firstBlock.end + 1),
        },
      })
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_RANGE",
      details: { reason: "outside_block_bounds" },
    });

    await expect(
      applyInsert(document, snapshot, {
        op: "insert",
        locator: { kind: "markdown-range", start: point(gapOffset), end: point(gapOffset) },
        text: "新段落",
      })
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_RANGE",
      details: { reason: "outside_block_bounds" },
    });

    await expect(
      applyOperation(document, snapshot, {
        op: "delete",
        locator: {
          kind: "markdown-range",
          start: point(firstBlock.start),
          end: point(firstBlock.start),
        },
      })
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_RANGE",
      details: { reason: "empty_range" },
    });

    expect(Y.encodeStateAsUpdate(document)).toEqual(before);
  } finally {
    document.destroy();
  }
});

it("空正文上的非 full-document 块外落点返回 UNSUPPORTED_RANGE", async () => {
  const { document, snapshot } = await openDocument([]);
  try {
    const before = Y.encodeStateAsUpdate(document);
    const endPoint = offsetToMarkdownPoint(snapshot.markdown.length, snapshot.lineOffsets);
    await expect(
      applyInsert(document, snapshot, {
        op: "insert",
        locator: { kind: "markdown-range", start: endPoint, end: endPoint },
        text: "新段落",
      })
    ).rejects.toMatchObject({
      code: "UNSUPPORTED_RANGE",
      details: { reason: "empty_document" },
    });
    expect(Y.encodeStateAsUpdate(document)).toEqual(before);
  } finally {
    document.destroy();
  }
});

// Agent 曾将整篇 Markdown 塞入单个 paragraph 的 tau-text，导致符号原样渲染；验证 tau-md 正门与 tau-text 护栏。
it("使用 tau-md 替换段落或容器内混编可展开为真实块节点，并保留容器已有节点内容", async () => {
  const { document, snapshot, original } = await openDocument(
    [
      {
        type: "blockquote",
        collabId: "bq-1",
        children: [paragraph("p-old", "保留旧段落")],
      },
      paragraph("p-replace", "待替换段落"),
    ],
    [
      { type: "paragraph", dataVersion: 1, kind: "block" },
      { type: "blockquote", dataVersion: 1, kind: "block" },
    ]
  );
  const bqContract = String(original[0].tauContract);
  const pContract = String(original[1].tauContract);
  try {
    await applyOperation(document, snapshot, {
      op: "replace",
      locator: { kind: "block-id", blockId: "bq-1" },
      text: [
        `:::tau {"type":"blockquote","collabId":"bq-1","tauContract":"${bqContract}"}`,
        `:::tau {"type":"paragraph","collabId":"p-old","tauContract":"${pContract}"}`,
        "```tau-inline",
        "保留旧段落",
        "```",
        ":::",
        "```tau-md",
        "## 容器新标题",
        "",
        "- **加粗项**",
        "```",
        ":::",
      ].join("\n"),
    });
    const tree = new NodeTree(document);
    const contracts = await validateContentContracts(tree.contracts.toJSON());
    tree.dispose();
    const nextSnapshot = createContentSnapshot(
      readNodeDocument(document).content as Descendant[],
      "database",
      1,
      { contracts }
    );
    nextSnapshot.editState = {
      ...snapshot.editState!,
      state: Y.encodeStateAsUpdate(document),
    };
    await applyOperation(document, nextSnapshot, {
      op: "replace",
      locator: { kind: "block-id", blockId: "p-replace" },
      text: ["```tau-md", "### 顶层展开", "", "- 条目", "```"].join("\n"),
    });
    const result = readNodeDocument(document).content;
    expect(result).toMatchObject([
      {
        type: "blockquote",
        children: [
          { type: "paragraph", children: [{ text: "保留旧段落" }] },
          { type: "header", level: 2, children: [{ text: "容器新标题" }] },
          {
            type: "bulleted-list",
            children: [
              {
                type: "list-item",
                children: [{ type: "paragraph", children: [{ text: "加粗项", bold: true }] }],
              },
            ],
          },
        ],
      },
      { type: "header", level: 3, children: [{ text: "顶层展开" }] },
      {
        type: "bulleted-list",
        children: [
          { type: "list-item", children: [{ type: "paragraph", children: [{ text: "条目" }] }] },
        ],
      },
    ]);
  } finally {
    document.destroy();
  }
});

it("拦截 Agent 向 tau-text 写入 Markdown，原文未改动的字面量 tau-text 放行", async () => {
  const { document, snapshot, original } = await openDocument([
    paragraph("literal", "**原文保留的字面量**"),
    paragraph("editable", "待编辑"),
  ]);
  const pContract = String(original[1].tauContract);
  try {
    const before = Y.encodeStateAsUpdate(document);

    // 整篇 Markdown 塞进 tau-text：拒绝
    await expect(
      applyOperation(document, snapshot, {
        op: "replace",
        locator: { kind: "block-id", blockId: "editable" },
        text: [
          ':::tau {"type":"paragraph","collabId":"editable"}',
          '```tau-text {"type":"formatted"}',
          "## 标题",
          "",
          "**加粗** :styled-text[重点]{color=red}",
          "- 列表项",
          "```",
          ":::",
        ].join("\n"),
      })
    ).rejects.toMatchObject({ code: "RAW_TEXT_MARKDOWN_REJECTED" });

    // 单行 **加粗** 塞进 tau-text（严格模式）：拒绝
    await expect(
      applyOperation(document, snapshot, {
        op: "replace",
        locator: { kind: "block-id", blockId: "editable" },
        text: [
          ':::tau {"type":"paragraph","collabId":"editable"}',
          '```tau-text {"type":"formatted"}',
          "**单行误写加粗**",
          "```",
          ":::",
        ].join("\n"),
      })
    ).rejects.toMatchObject({ code: "RAW_TEXT_MARKDOWN_REJECTED" });

    expect(Y.encodeStateAsUpdate(document)).toEqual(before);

    // 仅编辑兄弟块，原文中已有的字面量 tau-text 保持不变且放行
    await applyOperation(document, snapshot, {
      op: "replace",
      locator: { kind: "block-id", blockId: "editable" },
      text: [
        `:::tau {"type":"paragraph","collabId":"editable","tauContract":"${pContract}"}`,
        "```tau-inline",
        "**正常加粗**",
        "```",
        ":::",
      ].join("\n"),
    });
    expect(readNodeDocument(document).content).toMatchObject([
      { type: "paragraph", collabId: "literal", children: [{ text: "**原文保留的字面量**" }] },
      { type: "paragraph", collabId: "editable", children: [{ text: "正常加粗", bold: true }] },
    ]);
  } finally {
    document.destroy();
  }
});
