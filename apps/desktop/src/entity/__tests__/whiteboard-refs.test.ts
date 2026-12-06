import { describe, expect, it } from "vitest";
import {
  extractWhiteboardEmbeds,
  extractWhiteboardRefs,
  migrateWhiteboardEmbedKeys,
} from "../whiteboard-refs";

const link = (contentType: string, refId: number, contentId?: number) => ({
  type: "content-link",
  contentType,
  refId,
  contentId,
  contentTitle: "标题",
  children: [{ text: "" }],
});

describe("extractWhiteboardRefs", () => {
  it("按元素类型取文档卡、文本块、思维导图深层节点关联的笔记", () => {
    const data = {
      children: [
        { id: "a", type: "document", entityRef: { kind: "card", id: 12 } },
        { id: "b", type: "richtext", contentId: 30, linkedCardId: 13, linkedArticleId: 4 },
        {
          id: "c",
          type: "mind-node",
          contentId: 40,
          text: [{ type: "paragraph", children: [{ text: "根" }] }],
          children: [
            {
              id: "d",
              type: "mind-node",
              text: [],
              children: [{ id: "e", type: "mind-node", contentId: 41, text: [], children: [] }],
            },
          ],
        },
        {
          id: "f",
          type: "frame",
          children: [{ id: "g", type: "document", entityRef: { kind: "card", id: 14 } }],
        },
      ],
    };
    expect(extractWhiteboardRefs(data)).toEqual([
      { dstKind: "card", dstId: 12, via: "entity" },
      { dstKind: "content", dstId: 30, via: "richtext" },
      { dstKind: "card", dstId: 13, via: "richtext" },
      { dstKind: "article", dstId: 4, via: "richtext" },
      { dstKind: "content", dstId: 40, via: "mind-node" },
      { dstKind: "content", dstId: 41, via: "mind-node" },
      { dstKind: "card", dstId: 14, via: "entity" },
    ]);
  });

  it("思维导图节点文字里的内联引用记为 inline；Slate 里 content-link 的 contentId 不当作放入", () => {
    const data = JSON.stringify({
      children: [
        {
          id: "m",
          type: "mind-node",
          text: [{ type: "paragraph", children: [link("card", 7, 70)] }],
          children: [],
        },
        {
          id: "r",
          type: "richtext",
          content: [{ type: "paragraph", children: [link("article", 8, 80)] }],
        },
      ],
    });
    expect(extractWhiteboardRefs(data)).toEqual([
      { dstKind: "card", dstId: 7, via: "inline" },
      { dstKind: "content", dstId: 70, via: "inline" },
    ]);
  });

  it("按约定带 entityRef 的元素无需改解析即可识别；不认识的 kind 忽略", () => {
    expect(
      extractWhiteboardRefs({
        children: [
          { id: "a", type: "article-embed", entityRef: { kind: "article", id: 8 } },
          { id: "p", type: "doc-card", entityRef: { kind: "project_item", id: 9 } },
          { id: "d", type: "document", entityRef: { kind: "diary-moment", id: 5 } },
          { id: "x", type: "pdf", entityRef: { kind: "pdf", id: 1 } },
        ],
      })
    ).toEqual([
      { dstKind: "article", dstId: 8, via: "entity" },
      { dstKind: "project-item", dstId: 9, via: "entity" },
      { dstKind: "diary-moment", dstId: 5, via: "entity" },
    ]);
  });

  it("无效数据、重复与非法 id 被忽略", () => {
    expect(extractWhiteboardRefs("{坏的")).toEqual([]);
    expect(extractWhiteboardRefs(null)).toEqual([]);
    expect(
      extractWhiteboardRefs({
        children: [
          { type: "document", entityRef: { kind: "card", id: 3 } },
          { type: "document", entityRef: { kind: "card", id: 3 } },
          { type: "document", entityRef: { kind: "card", id: "x" } },
          { type: "richtext", contentId: 0 },
        ],
      })
    ).toEqual([{ dstKind: "card", dstId: 3, via: "entity" }]);
  });

  it("解析 v3 托管投影的稳定 entity、body 行内引用与 recovery 元素", () => {
    const resolve = (ref: { sourceId: string; kind: string; entityId: string }) => {
      const table: Record<string, number> = {
        "lib:card:c1": 11,
        "lib:content:n1": 22,
        "lib:article:a1": 33,
      };
      return table[`${ref.sourceId}:${ref.kind}:${ref.entityId}`] ?? null;
    };
    const v3 = {
      version: 3,
      children: [
        {
          id: "d1",
          type: "document",
          entity: { sourceId: "lib", kind: "card", entityId: "c1" },
        },
        {
          id: "m1",
          type: "mind-node",
          entity: { sourceId: "lib", kind: "content", entityId: "n1" },
          body: [{ type: "paragraph", children: [link("card", 5, 50)] }],
          children: [],
        },
      ],
      recovery: [
        {
          id: "d2",
          type: "document",
          entity: { sourceId: "lib", kind: "article", entityId: "a1" },
        },
      ],
    };
    expect(extractWhiteboardRefs(v3, resolve)).toEqual([
      { dstKind: "card", dstId: 11, via: "entity" },
      { dstKind: "content", dstId: 22, via: "mind-node" },
      { dstKind: "card", dstId: 5, via: "inline" },
      { dstKind: "content", dstId: 50, via: "inline" },
      { dstKind: "article", dstId: 33, via: "entity" },
    ]);
  });
});

describe("extractWhiteboardEmbeds", () => {
  it("取文档里嵌入的白板块指向的页", () => {
    const content = [
      { type: "paragraph", children: [{ text: "a" }] },
      { type: "whiteboard", whiteboardContentId: 5, children: [{ text: "" }] },
      {
        type: "callout",
        children: [{ type: "whiteboard", whiteboardContentId: "6", children: [{ text: "" }] }],
      },
      { type: "whiteboard", whiteboardContentId: 5, children: [{ text: "" }] },
    ];
    expect(extractWhiteboardEmbeds(content)).toEqual([5, 6]);
  });

  it("解析新格式白板块的稳定 entityRef", () => {
    const content = [
      {
        type: "whiteboard",
        entityRef: { sourceId: "lib", kind: "whiteboard-content", entityId: "p1" },
        children: [{ text: "" }],
      },
    ];
    expect(extractWhiteboardEmbeds(content, ref => (ref.entityId === "p1" ? 19 : null))).toEqual([
      19,
    ]);
  });

  it("旧 key 的白板块读入仍指向原页，迁移后只输出新 key", () => {
    const legacy = [{ type: "whiteboard", whiteBoardContentId: 5, children: [{ text: "" }] }];
    expect(extractWhiteboardEmbeds(legacy)).toEqual([5]);
    const migrated = migrateWhiteboardEmbedKeys(legacy);
    expect(migrated).toEqual([
      { type: "whiteboard", whiteboardContentId: 5, children: [{ text: "" }] },
    ]);
    expect(extractWhiteboardEmbeds(migrated)).toEqual([5]);
    // 两 key 并存时新 key 优先，旧 key 删除
    expect(
      migrateWhiteboardEmbedKeys([
        { type: "whiteboard", whiteBoardContentId: 7, whiteboardContentId: 8, children: [] },
      ])
    ).toEqual([{ type: "whiteboard", whiteboardContentId: 8, children: [] }]);
    // 自愈流程靠引用相等短路：没有旧 key 的正文原样返回
    const fresh = [{ type: "paragraph", children: [{ text: "" }] }];
    expect(migrateWhiteboardEmbedKeys(fresh)).toBe(fresh);
    // 迁移不改动原对象（原始字节由正文自愈管线备份）
    expect(legacy[0]).toHaveProperty("whiteBoardContentId", 5);
  });
});
