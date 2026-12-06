import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Node, type Descendant } from "slate";
import { prepareContentContracts, prepareContentMarkdown } from "@/services/editorKit";
import type { VLNote } from "@/types/vibe-learning";
import { appendExcerptToNotebookNote, buildExcerptSlateNodes } from "../readingExcerpt";
import { captureMaterialActionScope } from "@/services/material-action-scope";
import { invokingCommandScope, rememberDatabaseConnection } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";

const createContentMock = vi.hoisted(() => vi.fn());
const getContentByIdMock = vi.hoisted(() => vi.fn());
const replaceContentMock = vi.hoisted(() => vi.fn());
const createVLNoteMock = vi.hoisted(() => vi.fn());

vi.mock("@/commands/content", () => ({
  createContent: createContentMock,
  getContentById: getContentByIdMock,
  replaceContent: replaceContentMock,
}));

vi.mock("@/commands/vibe-learning", () => ({
  createVLNote: createVLNoteMock,
}));

const context = {
  databaseName: "main.db",
  connectionId: "excerpt-original",
  directory: "/library",
  home: "/home",
  locationId: "excerpt-location",
};
let previousSetting: ReturnType<typeof useSettingStore.getState>["setting"];

beforeEach(() => {
  createContentMock.mockReset();
  getContentByIdMock.mockReset();
  replaceContentMock.mockReset();
  createVLNoteMock.mockReset();
  previousSetting = useSettingStore.getState().setting;
  useSettingStore.setState({
    setting: { ...previousSetting, database: { ...previousSetting.database, active: "main.db" } },
  });
  rememberDatabaseConnection(context);
});
afterEach(() => useSettingStore.setState({ setting: previousSetting }));

it.each(["回调到达前", "读取笔记期间"])("%s重连后不将旧摘录追加到替换连接", async when => {
  const scope = captureMaterialActionScope({ databaseName: context.databaseName });
  let resolveRead!: (value: unknown) => void;
  const read = new Promise(resolve => {
    resolveRead = resolve;
  });
  const readScopes: unknown[] = [];
  getContentByIdMock.mockImplementation(() => {
    readScopes.push(invokingCommandScope());
    return read;
  });
  const reconnect = () =>
    rememberDatabaseConnection({ ...context, connectionId: "excerpt-replacement" });
  if (when === "回调到达前") reconnect();
  const pending = appendExcerptToNotebookNote({
    mainDbName: "main.db",
    projectId: 7,
    notes: [{ id: 91, contentId: 501, title: "阅读摘录", type: "note" } as VLNote],
    target: { kind: "note", noteId: 91 },
    defaultTitle: "阅读摘录",
    excerpt: { resourceId: 12, resourceName: "old.pdf", text: "旧连接的原文", page: 6 },
    scope,
  });
  const rejected = expect(pending).rejects.toThrow();
  if (when === "读取笔记期间") {
    expect(readScopes).toEqual([expect.objectContaining({ connectionId: context.connectionId })]);
    reconnect();
    resolveRead({
      revision: "old-revision",
      content: [{ type: "paragraph", children: [{ text: "旧笔记" }] }],
    });
  }
  await rejected;
  expect(replaceContentMock).not.toHaveBeenCalled();
  expect(createContentMock).not.toHaveBeenCalled();
  expect(createVLNoteMock).not.toHaveBeenCalled();
});

describe("readingExcerpt", () => {
  it("构造包含 blockquote 与末尾行内 :vlref 节点的摘录结构", () => {
    const nodes = buildExcerptSlateNodes({
      text: "第一段核心观点。\n\n第二段补充推导。",
      citation: {
        databaseName: "main",
        projectId: 7,
        resourceId: 12,
        resourceName: "DDIA-Ch9.pdf",
        startLine: 42,
        endLine: 44,
      },
    });

    expect(nodes).toHaveLength(2);
    const quote = nodes[0] as { type: string; children: Array<{ children: unknown[] }> };
    expect(quote.type).toBe("blockquote");
    expect(quote.children).toHaveLength(2);

    const lastParagraphChildren = quote.children[1].children;
    const citationNode = lastParagraphChildren[1] as {
      type: string;
      projectId: number;
      resourceId: number;
      startLine: number;
      endLine: number;
    };
    expect(citationNode).toMatchObject({
      type: "vl-citation",
      projectId: 7,
      resourceId: 12,
      startLine: 42,
      endLine: 44,
    });
  });

  it("目标摘录笔记不存在时自动新建默认笔记，存在时按修订号追加而非覆盖", async () => {
    createContentMock.mockResolvedValueOnce(501);
    createVLNoteMock.mockResolvedValueOnce({
      id: 91,
      projectId: 7,
      contentId: 501,
      title: "阅读摘录",
      type: "note",
    } as VLNote);

    const created = await appendExcerptToNotebookNote({
      mainDbName: "main.db",
      projectId: 7,
      notes: [],
      target: { kind: "default" },
      defaultTitle: "阅读摘录",
      excerpt: {
        resourceId: 12,
        resourceName: "DDIA.pdf",
        text: "线性一致性保证原子视图。",
        startLine: 42,
      },
    });

    expect(created.created).toBe(true);
    expect(created.note.id).toBe(91);
    expect(createVLNoteMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 7,
        contentId: 501,
        title: "阅读摘录",
        type: "note",
      })
    );

    // 已有「阅读摘录」笔记：读取旧正文与 revision，剥离末尾空行后经 replaceContent 追加
    const existingNote = created.note;
    getContentByIdMock.mockResolvedValueOnce({
      id: 501,
      revision: "rev-1",
      content: [
        { type: "blockquote", children: [{ type: "paragraph", children: [{ text: "旧摘录" }] }] },
        { type: "paragraph", children: [{ text: "" }] },
      ],
    });
    replaceContentMock.mockResolvedValueOnce({ id: 501, revision: "rev-2" });

    const appended = await appendExcerptToNotebookNote({
      mainDbName: "main.db",
      projectId: 7,
      notes: [existingNote],
      target: { kind: "default" },
      preferredNoteId: existingNote.id,
      defaultTitle: "阅读摘录",
      excerpt: {
        resourceId: 12,
        resourceName: "DDIA.pdf",
        text: "全序广播等价于共识。",
        startLine: 118,
      },
    });

    expect(appended.created).toBe(false);
    expect(replaceContentMock).toHaveBeenCalledTimes(1);
    const [calledContentId, input, revision] = replaceContentMock.mock.calls[0];
    expect(calledContentId).toBe(501);
    expect(revision).toBe("rev-1");
    expect(input.nodes).toHaveLength(3);
    expect(input.nodes[0].type).toBe("blockquote");
    expect(input.nodes[1].type).toBe("blockquote");
    expect(input.nodes[2].type).toBe("paragraph");
  });
});

it("摘录经过真实正文契约与 Markdown 往返后保留完整文本和来源", async () => {
  const text = "Long excerpt ".repeat(150);
  const source = {
    databaseName: "main",
    projectId: 7,
    resourceId: 12,
    resourceName: "book.md",
    startLine: 2,
    endLine: 5,
  };
  const nodes = buildExcerptSlateNodes({ text, citation: source });
  const catalog = await prepareContentContracts();
  const document = await catalog.createDocument(nodes);
  const processor = await prepareContentMarkdown(document.contracts);
  const restored = await processor.importDocument(processor.getMarkdown(document.content));
  const descendants = (content: Descendant[]) =>
    content.flatMap(node => [node, ...Array.from(Node.descendants(node), ([child]) => child)]);
  const findCitation = (content: Descendant[]) =>
    descendants(content).find(node => "type" in node && node.type === "vl-citation");
  expect(findCitation(restored.content)).toMatchObject(source);
  expect(Node.string(restored.content[0]).trim()).toBe(text.trim());
  for (const node of descendants(document.content)) {
    if ("text" in node) expect(node.type).toBe("formatted");
    else if ("tauContract" in node && typeof node.tauContract === "string") {
      expect(document.contracts[node.tauContract]).toMatchObject({ type: node.type });
    }
  }
});

it("原件 PDF 摘录（含页码、标注 ID、批注与区域截图）经 Markdown 往返后保留页码与标注坐标", async () => {
  const source = {
    databaseName: "main",
    projectId: 7,
    resourceId: 12,
    resourceName: "Attention.pdf",
    page: 6,
    annotationId: 42,
  };
  const nodes = buildExcerptSlateNodes({
    text: "Self-attention connects all positions with O(1) sequential operations.",
    note: "对比 RNN 的 O(n) 路径",
    imageUrl: "resources/area-p6.png",
    citation: source,
  });
  expect(nodes[0]).toMatchObject({ type: "image", url: "resources/area-p6.png" });
  expect(nodes[1]).toMatchObject({ type: "blockquote" });
  expect(Node.string(nodes[2])).toBe("对比 RNN 的 O(n) 路径");

  const catalog = await prepareContentContracts();
  const document = await catalog.createDocument(nodes);
  const processor = await prepareContentMarkdown(document.contracts);
  const restored = await processor.importDocument(processor.getMarkdown(document.content));
  const descendants = (content: Descendant[]) =>
    content.flatMap(node => [node, ...Array.from(Node.descendants(node), ([child]) => child)]);
  const citation = descendants(restored.content).find(
    node => "type" in node && node.type === "vl-citation"
  );
  expect(citation).toMatchObject(source);
});
