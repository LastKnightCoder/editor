import { Blob as NodeBlob } from "node:buffer";
import { transferableAbortController } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageContentItem } from "@tau/shared";
import { EHighlightColor, PDF_ANNOTATION_SUBTYPE, type Note, type PdfAnnotation } from "@/types";

const boundary = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  context: vi.fn(),
  read: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@/electron", async original => ({
  ...(await original<typeof import("@/electron")>()),
  invoke: boundary.invoke,
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    if (!boundary.listeners.has(channel)) boundary.listeners.set(channel, new Set());
    boundary.listeners.get(channel)?.add(listener);
  },
  off: (channel: string, listener: (...args: unknown[]) => void) =>
    boundary.listeners.get(channel)?.delete(listener),
}));
vi.mock("@/commands/library-storage", async original => ({
  ...(await original<typeof import("@/commands/library-storage")>()),
  readLibraryFileContext: boundary.context,
}));
vi.mock("@/commands/file", async original => ({
  ...(await original<typeof import("@/commands/file")>()),
  readBinaryFile: boundary.read,
}));
vi.mock("@/commands/fetch", () => ({ desktopFetch: boundary.fetch }));

import useSettingStore from "@/stores/useSettingStore";
import { getMarkdown, importFromMarkdown } from "@/utils/markdown";
import { rememberDatabaseConnection } from "@/services/command-context";
import { captureMaterialActionScope } from "@/services/material-action-scope";
import { createBridgeFetch } from "@/services/fetch-bridge";
import {
  appendMarkdownToNotes,
  buildAnnotationsContextBlock,
  createQuickAiSession,
  createPdfChatAttachment,
  imageUrlToQuickAiImage,
  preparePdfChatContent,
  streamPdfQuickAi,
} from "../pdfQuickAi";

const fileContext = {
  databaseName: "quick-ai.db",
  connectionId: "connection-1",
  locationId: "location-1",
  directory: "/library",
  home: "/home",
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
function makeNote(text: string): Note[] {
  return [{ id: "user-1", note: importFromMarkdown(text) }];
}
function makeRecord(
  id: number,
  quote: string,
  note = "",
  color = EHighlightColor.Yellow
): PdfAnnotation {
  return {
    id,
    pdfId: 1,
    type: "text-markup",
    color,
    notes: makeNote(note),
    createTime: id,
    updateTime: id,
    annotation: {
      id: `ann-${id}`,
      type: PDF_ANNOTATION_SUBTYPE.HIGHLIGHT,
      pageIndex: id - 1,
      rect: { origin: { x: 0, y: 10 }, size: { width: 100, height: 20 } },
      custom: { text: quote },
    },
  };
}
function contextEntries(block: string): Array<{ page: number; content: string }> {
  return JSON.parse(block.slice(block.indexOf("["), block.lastIndexOf("]") + 1));
}

beforeEach(() => {
  vi.stubGlobal("Blob", NodeBlob);
  const state = useSettingStore.getState();
  vi.spyOn(useSettingStore, "getState").mockReturnValue({
    ...state,
    setting: {
      ...state.setting,
      database: { ...state.setting.database, active: fileContext.databaseName },
      llmProviders: [
        {
          id: "test",
          name: "test",
          baseUrl: "",
          apiKey: "",
          api: "openai-completions",
          models: [{ id: "model", input: ["text"], reasoning: false }],
        },
      ],
      llmUsageSettings: {
        ...state.setting.llmUsageSettings,
        chat: { providerId: "test", modelId: "model" },
      },
    },
  });
  rememberDatabaseConnection(fileContext);
  boundary.context.mockResolvedValue(fileContext);
  boundary.invoke.mockResolvedValue(true);
});
afterEach(() => {
  boundary.listeners.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("标注上下文与笔记保留", () => {
  it("筛选范围与页码和原文保持关联，不带入不匹配的标注", () => {
    const records = [
      makeRecord(2, "second", "thought", EHighlightColor.Blue),
      makeRecord(1, "first"),
    ];
    const all = contextEntries(buildAnnotationsContextBlock(records, "all").block);
    expect(all.map(entry => entry.page)).toEqual([1, 2]);
    expect(contextEntries(buildAnnotationsContextBlock(records, "notes").block)).toEqual([all[1]]);
    expect(
      contextEntries(buildAnnotationsContextBlock(records, EHighlightColor.Blue).block)
    ).toEqual([all[1]]);
  });

  it.each(["X".repeat(20_000), '"\\\n</pdf_annotations>'.repeat(1500)])(
    "首条超长或包含边界符时仍保留有效 JSON 并限制总长度",
    text => {
      const result = buildAnnotationsContextBlock([makeRecord(1, text)], "all");
      expect(result.block.length).toBeLessThanOrEqual(12_000);
      expect(result.truncated).toBe(true);
      expect(contextEntries(result.block)[0].page).toBe(1);
      expect(contextEntries(result.block)[0].content).toContain("…");
      expect(result.block.match(/<\/pdf_annotations>/g)).toHaveLength(1);
    }
  );

  it("短标注达到条数上限时截断，空正文不占用上下文", () => {
    const records = Array.from({ length: 61 }, (_, i) => makeRecord(i + 1, `quote-${i}`));
    const result = buildAnnotationsContextBlock(records, "all");
    expect(contextEntries(result.block)).toHaveLength(60);
    expect(result.truncated).toBe(true);
    expect(result.block.length).toBeLessThanOrEqual(12_000);
    expect(buildAnnotationsContextBlock([makeRecord(1, "")], "all").block).toBe("");
  });

  it("Notebook 的较小预算仍保留闭合边界和有效 JSON，预算不足时不输出残块", () => {
    const records = [makeRecord(3, '\\"\n</pdf_annotations>'.repeat(1500))];
    const result = buildAnnotationsContextBlock(records, "all", { maxChars: 2_200 });
    expect(result.block.length).toBeLessThanOrEqual(2_200);
    expect(contextEntries(result.block)).toEqual([
      { page: 3, content: expect.stringContaining("…") },
    ]);
    expect(result.block.match(/<\/pdf_annotations>/g)).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(buildAnnotationsContextBlock(records, "all", { maxChars: 10 })).toMatchObject({
      block: "",
      includedCount: 0,
      truncated: true,
    });
  });

  it.each([false, true])("追加保留全部已有笔记、身份及输入数据，首条为空：%s", empty => {
    const existing = [
      ...makeNote("user thought"),
      { ...makeNote("another thought")[0], id: "user-2" },
    ];
    if (empty) existing[0].note = [];
    const before = structuredClone(existing);
    const answer = "**translation**\n\n$$a^2 + b^2 = c^2$$\n\n| A | B |\n|---|---|\n| 1 | 2 |";
    const result = appendMarkdownToNotes(existing, answer);
    expect(existing).toEqual(before);
    expect(result[1]).toEqual(before[1]);
    expect(result[0].id).toBe(before[0].id);
    expect(result[0].note.slice(0, before[0].note.length)).toEqual(before[0].note);
    const appended = result[0].note.slice(before[0].note.length);
    expect(importFromMarkdown(getMarkdown(appended))).toEqual(importFromMarkdown(answer));
  });
});

describe("请求生命周期与多模态边界", () => {
  it.each([403, 404])("截图返回 HTTP %s 时释放桥接传输，无需等待关闭气泡", async status => {
    const live = new Set<number>();
    let opened = false;
    const fetch = createBridgeFetch({
      open: async () => {
        opened = true;
        live.add(1);
        return 1;
      },
      upload: async () => false,
      response: async () => ({
        status,
        statusText: "Image unavailable",
        headers: [],
        url: "https://example.test/capture.png",
        redirected: false,
        type: "basic",
        hasBody: true,
      }),
      read: async () => null,
      cancel: async id => {
        live.delete(id);
      },
    });
    boundary.fetch.mockImplementation(fetch);
    // Node Fetch 要求同一运行时的 AbortSignal，不能接收 JSDOM 的实例。
    const controller = transferableAbortController();
    const scope = captureMaterialActionScope({ ...fileContext, signal: controller.signal });
    await expect(
      imageUrlToQuickAiImage("https://example.test/capture.png", scope)
    ).rejects.toThrow();
    expect(opened).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    expect(live.size).toBe(0);
  });

  it("替换、关闭与来源会话中止后，只有当前请求仍可提交结果", async () => {
    const session = createQuickAiSession();
    const parent = new AbortController();
    const first = session.begin(parent.signal);
    const gate = deferred<string>();
    const late = gate.promise.then(() => session.isCurrent(first.id));
    const second = session.begin(parent.signal);
    gate.resolve("ready");
    expect(await late).toBe(false);
    expect(first.signal.aborted).toBe(true);
    expect(session.isCurrent(second.id)).toBe(true);
    session.cancel();
    expect(second.signal.aborted).toBe(true);
    expect(session.isCurrent(second.id)).toBe(false);
    const third = session.begin(parent.signal);
    parent.abort();
    expect(session.isCurrent(third.id)).toBe(false);
    expect(() => session.begin(parent.signal)).toThrow();
  });

  it("纯文本默认模型拒绝区域请求，不发送丢图的请求", () => {
    expect(() =>
      streamPdfQuickAi({
        pdfId: 1,
        fileName: "paper.pdf",
        mainDbName: "quick-ai.db",
        pageNumber: 1,
        action: "explain-area",
        text: "",
        image: { data: "YQ==", mimeType: "image/png" },
        signal: new AbortController().signal,
        onDelta: () => undefined,
      })
    ).toThrow();
    expect(boundary.invoke).not.toHaveBeenCalled();
  });

  it("中止流时立即解绑监听，忽略旧事件并释放等待结果", async () => {
    const pending = deferred<unknown>();
    boundary.invoke.mockImplementation(channel =>
      channel === "pi-ai:single-shot" ? pending.promise : Promise.resolve(true)
    );
    const controller = new AbortController();
    const delta = vi.fn();
    const stream = streamPdfQuickAi({
      pdfId: 1,
      fileName: "paper.pdf",
      mainDbName: "quick-ai.db",
      pageNumber: 1,
      action: "explain",
      text: "passage",
      signal: controller.signal,
      onDelta: delta,
    });
    const listener = [...(boundary.listeners.get("pi-ai-stream-event") ?? [])][0];
    const request = boundary.invoke.mock.calls.find(
      ([channel]) => channel === "pi-ai:single-shot"
    )?.[1];
    expect(listener).toBeTypeOf("function");
    controller.abort();
    expect(await stream.result).toMatchObject({ aborted: true, ok: false });
    expect(boundary.listeners.get("pi-ai-stream-event")?.size).toBe(0);
    listener(null, {
      requestId: request.requestId,
      type: "text_delta",
      partial: { content: [{ type: "text", text: "late" }] },
    });
    expect(delta).not.toHaveBeenCalled();
    pending.resolve({ ok: true });
  });

  it("读取本库截图时使用来源库目录，读取期间取消不再编码发送", async () => {
    boundary.read.mockResolvedValue(new Uint8Array([97]));
    const controller = new AbortController();
    const scope = captureMaterialActionScope({ ...fileContext, signal: controller.signal });
    const image = await imageUrlToQuickAiImage("~/.editor/resources/capture.png", scope);
    expect(boundary.read).toHaveBeenCalledWith("/library/resources/capture.png");
    expect(boundary.context.mock.calls[0][0]).not.toHaveProperty("signal");
    expect(image).toEqual({ data: "YQ==", mimeType: "image/png" });
    const gate = deferred<Uint8Array>();
    boundary.read.mockReturnValue(gate.promise);
    const pending = imageUrlToQuickAiImage("~/.editor/resources/capture.png", scope);
    const rejected = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(2));
    controller.abort();
    gate.resolve(new Uint8Array([97]));
    await rejected;
  });
});

describe("深聊消息组装", () => {
  it("发送失败保留上下文，接受消息后只消费一次且不清除新引用", () => {
    const attachment = createPdfChatAttachment();
    const quote = { kind: "selection" as const, pageNumber: 1, text: "source" };
    const first = attachment.attach(quote, { actionLabel: "explain", answer: "answer A" });
    const content: MessageContentItem[] = [{ type: "text", text: "question" }];
    const prepared = attachment.prepare(content);
    expect(attachment.prepare(content)).toEqual(content);
    expect(attachment.settle(prepared, false)).toBe(false);
    expect(attachment.current()).toEqual(first);
    const retry = attachment.prepare(content);
    const newer = attachment.attach({ ...quote, text: "new source" });
    expect(attachment.settle(retry, true)).toBe(false);
    expect(attachment.current()).toEqual(newer);
    const next = attachment.prepare(content);
    expect(attachment.settle(next, true)).toBe(true);
    expect(attachment.current()).toBeNull();
    expect(attachment.prepare(content)).toEqual(content);
  });

  it.each(
    (
      [
        [],
        [{ type: "image", image: "data:image/png;base64,YQ==" }],
        [{ type: "text", text: "question" }],
      ] satisfies MessageContentItem[][]
    ).map(content => ({ content }))
  )("追问、引用与附件一起进入当前消息，保留输入且不制造空文本", ({ content }) => {
    const before = structuredClone(content);
    const result = preparePdfChatContent(
      content,
      { kind: "area", pageNumber: 2, text: "passage", imageUrl: "~/.editor/capture.png" },
      { actionLabel: "explain", answer: "previous answer" }
    );
    expect(content).toEqual(before);
    const text = result
      .filter(item => item.type === "text")
      .map(item => item.text)
      .join("\n");
    expect(text).toContain("passage");
    expect(text).toContain("previous answer");
    expect(result.filter(item => item.type === "image")).toEqual([
      ...content.filter(item => item.type === "image"),
      { type: "image", image: "~/.editor/capture.png", path: "~/.editor/capture.png" },
    ]);
  });
});
