import { desktopLocaleSource } from "@/app/i18n/runtime";
import { ARTICLE_STYLES } from "../../generate/styles";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  startVLTaskMock,
  getResourcesMock,
  createContentMock,
  createVLNoteMock,
  recordLineageMock,
} = vi.hoisted(() => ({
  startVLTaskMock: vi.fn(),
  getResourcesMock: vi.fn(),
  createContentMock: vi.fn(),
  createVLNoteMock: vi.fn(),
  recordLineageMock: vi.fn(),
}));

vi.mock("../../tasks/runner", () => ({ startVLTask: startVLTaskMock }));
vi.mock("@/commands", () => ({ createContent: createContentMock }));
vi.mock("@/commands/lineage", () => ({ recordLineage: recordLineageMock }));
vi.mock("@/commands/vibe-learning", () => ({
  getVLResourcesByProjectId: getResourcesMock,
  createVLNote: createVLNoteMock,
}));
vi.mock("@/utils", () => ({
  importFromMarkdown: (md: string) => [{ type: "paragraph", children: [{ text: md }] }],
  getContentLength: () => 1,
}));

import { PPT_TEMPLATES } from "@/constants/ppt-templates";
import { useVLTaskStore } from "../../tasks/store";
import { createVibeLearningProductTools } from "../productTools";
import { VL_PRODUCT_RENDERER_KEY } from "../productPayload";

const [generateTool, saveNoteTool] = createVibeLearningProductTools(7, "main");

interface Result {
  content: string;
  isParameterError?: boolean;
  metadata: { render: { rendererKey: string; payload: Record<string, unknown> } };
}
const generate = async (args: Record<string, unknown>) =>
  (await generateTool.executor(args)) as unknown as Result;
const saveNote = async (args: Record<string, unknown>, conversationKey?: string) =>
  (await saveNoteTool.executor(
    args,
    conversationKey
      ? { toolCallId: "t", toolName: "vibe_learning_save_note", source: "test", conversationKey }
      : undefined
  )) as unknown as Result;

const resources = [
  { id: 1, name: "第一章.pdf", markdownPath: "/a.md" },
  { id: 2, name: "第二章.pdf", markdownPath: "/b.md" },
  { id: 3, name: "处理中.pdf", markdownPath: "" },
];

beforeEach(() => {
  vi.clearAllMocks();
  getResourcesMock.mockResolvedValue(resources);
  startVLTaskMock.mockImplementation(async () => {
    useVLTaskStore.getState().put({ id: "t1", title: "学习大纲" } as never);
    return { taskId: "t1", note: { id: 42 } };
  });
});

describe("vibe_learning_generate", () => {
  it("默认用全部已就绪资料，brief 作为生成要求，结果带产物卡片", async () => {
    const result = await generate({ kind: "outline", brief: "侧重第二章的递归" });
    expect(startVLTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "outline",
        projectId: 7,
        resourceIds: [1, 2],
        userPrompt: "侧重第二章的递归",
      })
    );
    expect(result.metadata.render.rendererKey).toBe(VL_PRODUCT_RENDERER_KEY);
    expect(result.metadata.render.payload).toMatchObject({
      projectId: 7,
      kind: "outline",
      taskId: "t1",
      noteId: 42,
      title: "学习大纲",
    });
  });

  it("PPT 没选风格时返回参数错误，引导用 ask-question 让用户选", async () => {
    const result = await generate({ kind: "ppt", brief: "x" });
    expect(result.isParameterError).toBe(true);
    expect(result.content).toContain("ask-question");
    expect(result.content).toContain(PPT_TEMPLATES[0].name);
    expect(startVLTaskMock).not.toHaveBeenCalled();
  });

  it("风格按名称换算成模板 id，未知名称报错并列出可选", async () => {
    const template = PPT_TEMPLATES[1];
    await generate({ kind: "ppt", brief: "x", style: template.name });
    expect(startVLTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: template.id })
    );

    const bad = await generate({ kind: "ppt", brief: "x", style: "不存在" });
    expect(bad.isParameterError).toBe(true);
  });

  it("文章缺省杂志长文；指定资料按名称匹配，未就绪 / 不存在的报错", async () => {
    await generate({ kind: "article", brief: "x", resources: ["第二章.pdf"] });
    expect(startVLTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ style: "magazine", resourceIds: [2] })
    );

    const bad = await generate({
      kind: "outline",
      brief: "x",
      resources: ["处理中.pdf"],
    });
    expect(bad.isParameterError).toBe(true);
    expect(bad.content).toContain("第一章.pdf");
  });

  it("不开放播客", async () => {
    const result = await generate({ kind: "podcast", brief: "x" });
    expect(result.isParameterError).toBe(true);
  });
});

describe("vibe_learning_save_note", () => {
  it("直接建内容与产物并刷新列表", async () => {
    createContentMock.mockResolvedValue(9);
    createVLNoteMock.mockResolvedValue({ id: 50 });
    const before = useVLTaskStore.getState().productVersion[7] ?? 0;

    const result = await saveNote({
      type: "outline",
      title: "递归大纲",
      markdown: "# 递归",
    });

    expect(createVLNoteMock).toHaveBeenCalledWith({
      projectId: 7,
      contentId: 9,
      title: "递归大纲",
      type: "outline",
    });
    expect(useVLTaskStore.getState().productVersion[7]).toBe(before + 1);
    expect(result.metadata.render.payload).toMatchObject({ noteId: 50, mode: "save" });
    expect(recordLineageMock).not.toHaveBeenCalled();
  });

  it("在对话里保存时，产物记谱系 saved_from（对话 → Notebook 笔记）", async () => {
    createContentMock.mockResolvedValue(9);
    createVLNoteMock.mockResolvedValue({ id: 51 });
    await saveNote(
      { type: "note", title: "要点", markdown: "要点" },
      "main\u0000vibe-learning-chat:chat-1"
    );
    expect(recordLineageMock).toHaveBeenCalledWith({
      src: { kind: "chat-session", id: "chat-1" },
      dst: { kind: "vl-note", id: 51 },
      relation: "saved_from",
    });
  });

  // 回归：工具保存笔记必须与 UI 保存按钮一致，按资料范围清洗跨源 :vlref，导图去除引用指令。
  it("保存产物时按资料范围清洗跨源引用，导图移除全部引用指令", async () => {
    createContentMock.mockResolvedValue(9);
    createVLNoteMock.mockResolvedValue({ id: 52 });
    const [, scopedSave] = createVibeLearningProductTools(7, "main", [2]);

    await scopedSave.executor({
      type: "outline",
      title: "带引用大纲",
      markdown:
        "有效 :vlref[第二章｜有效摘要]{databaseName=main projectId=7 resourceId=2 startLine=1 endLine=2} " +
        "越界 :vlref[外源｜越界摘要]{databaseName=main projectId=99 resourceId=1 startLine=1 endLine=2}",
    });
    const savedOutlineNodes = createContentMock.mock.calls[0]?.[0] as Array<{
      children: Array<{ text: string }>;
    }>;
    const savedOutlineText = savedOutlineNodes[0]?.children[0]?.text ?? "";
    expect(savedOutlineText).toContain("resourceId=2");
    expect(savedOutlineText).not.toContain("projectId=99");

    createContentMock.mockClear();
    await scopedSave.executor({
      type: "mindmap",
      title: "导图",
      markdown: "- 根\n  - 节点 :vlref[第二章｜摘要]{databaseName=main projectId=7 resourceId=2}",
    });
    const savedMapNodes = createContentMock.mock.calls[0]?.[0] as Array<{
      children: Array<{ text: string }>;
    }>;
    expect(savedMapNodes[0]?.children[0]?.text ?? "").not.toContain(":vlref");
  });
});

it("换语只改变风格显示，工具schema与原风格名称协议保持一致", async () => {
  const original = desktopLocaleSource.getSnapshot();
  const before = createVibeLearningProductTools(7, "main").map(tool => ({
    description: tool.description,
    parameters: tool.parameters,
  }));
  const style = ARTICLE_STYLES.find(item => item.value === "academic");
  if (!style) throw new Error("Missing article style");
  const toolName = style.toolLabel;
  try {
    for (const locale of ["zh-TW", "en-US"]) {
      desktopLocaleSource.setLocale(locale);
      expect(
        createVibeLearningProductTools(7, "main").map(tool => ({
          description: tool.description,
          parameters: tool.parameters,
        }))
      ).toEqual(before);
      expect(style.toolLabel).toBe(toolName);
      await generate({ kind: "article", brief: "原始生成要求", style: toolName });
      expect(startVLTaskMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ style: "academic", userPrompt: "原始生成要求" })
      );
    }
  } finally {
    desktopLocaleSource.setLocale(original);
  }
});

it("对话生成仅能使用勾选范围，不能按名称重新纳入排除资料", async () => {
  const [tool] = createVibeLearningProductTools(7, "main", [2]);
  if (!tool) throw new Error("缺少生成工具");
  await tool.executor({ kind: "outline", brief: "整理资料" });
  expect(startVLTaskMock).toHaveBeenCalledWith(expect.objectContaining({ resourceIds: [2] }));
  startVLTaskMock.mockClear();
  const result = await tool.executor({
    kind: "outline",
    brief: "整理资料",
    resources: ["第一章.pdf"],
  });
  expect(result).toMatchObject({ isParameterError: true });
  expect(startVLTaskMock).not.toHaveBeenCalled();
});
