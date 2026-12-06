import { beforeEach, describe, expect, it, vi } from "vitest";
import { EHighlightColor, type PdfAnnotation } from "@/types";

const boundary = vi.hoisted(() => ({
  databaseName: "reader-alpha.db",
  fileContext: vi.fn(),
  upload: vi.fn(),
  resolveMaterials: vi.fn(),
  createCard: vi.fn(),
  lineage: vi.fn(),
}));
vi.mock("@/commands/library-storage", () => ({ readLibraryFileContext: boundary.fileContext }));
vi.mock("@/hooks/useUploadResource", () => ({ uploadResource: boundary.upload }));
vi.mock("@/commands/card", () => ({ createScopedCard: boundary.createCard }));
vi.mock("@/commands/lineage", () => ({ recordLineage: boundary.lineage }));
vi.mock("@/services/open-material", () => ({ resolveMaterials: boundary.resolveMaterials }));
vi.mock("@/services/open-content", () => ({ openEntity: vi.fn() }));
vi.mock("@/stores/useSettingStore", () => ({
  default: { getState: () => ({ setting: { database: { active: boundary.databaseName } } }) },
}));
vi.mock("@/utils/markdown", () => ({ importFromMarkdown: (md: string) => [{ md }] }));
vi.mock("@/utils/helper", () => ({ getContentLength: () => 3 }));
vi.mock("@/utils/event-bus/card-event-bus", () => ({
  defaultCardEventBus: { createEditor: () => ({ publishCardEvent: vi.fn() }) },
}));

import {
  insertPdfSelectionExcerpt,
  convertPdfSelectionToCard,
  savePdfSnapshot,
  savePdfQuickAiNote,
  preparePdfQuickAiQuote,
} from "../readerActions";
import type { QuickAiBubbleState } from "../pdfQuickAi";
import { captureMaterialActionScope } from "@/services/material-action-scope";
import { currentCommandScope, rememberDatabaseConnection } from "@/services/command-context";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
const context = {
  databaseName: "reader-alpha.db",
  connectionId: "reader-connection-1",
  locationId: "reader-location",
  directory: "/alpha",
  home: "/home",
};
const snapshot = {
  pageIndex: 0,
  rect: { x: 20, y: 30, width: 80, height: 50 },
  blob: new Blob(["image"], { type: "image/png" }),
};
const created = { id: 7 } as PdfAnnotation;

beforeEach(() => {
  vi.resetAllMocks();
  boundary.databaseName = "reader-alpha.db";
  rememberDatabaseConnection(context);
  boundary.fileContext.mockResolvedValue(context);
  boundary.upload.mockResolvedValue("/alpha/capture.png");
  boundary.resolveMaterials.mockResolvedValue([{ quote: "原文", note: "", meta: "出处" }]);
  boundary.createCard.mockResolvedValue({ id: 42 });
});

function capture() {
  const controller = new AbortController();
  return { controller, scope: captureMaterialActionScope({ signal: controller.signal }) };
}
function leave(reason: string, controller: AbortController) {
  if (reason === "切库") boundary.databaseName = "reader-beta.db";
  else if (reason === "重连")
    rememberDatabaseConnection({ ...context, connectionId: "reader-connection-2" });
  else controller.abort(new Error("阅读器已关闭"));
}

describe("异步选区摘录的来源作用域", () => {
  it.each(["切库", "重连", "关闭"])("读取选区期间%s不把旧原文交给笔记写入", async reason => {
    const { scope, controller } = capture();
    const text = deferred<string>();
    const insert = vi.fn();
    const pending = insertPdfSelectionExcerpt(() => text.promise, insert, scope);
    const rejected = expect(pending).rejects.toThrow();
    leave(reason, controller);
    text.resolve("旧 PDF 的选区");
    await rejected;
    expect(insert).not.toHaveBeenCalled();
  });

  it("读到原文后把发起时的连接传到笔记层，保存期间重连不报告成功", async () => {
    const { scope, controller } = capture();
    const writing = deferred<boolean>();
    const began = deferred<void>();
    const pending = insertPdfSelectionExcerpt(
      async () => "原文",
      (text, receivedScope) => {
        expect(text).toBe("原文");
        expect(receivedScope).toBe(scope);
        began.resolve();
        return writing.promise;
      },
      scope
    );
    const rejected = expect(pending).rejects.toThrow();
    await began.promise;
    leave("重连", controller);
    writing.resolve(true);
    await rejected;
  });
});

describe("选区转卡片的来源作用域", () => {
  it.each(["切库", "重连", "关闭"])("落标期间%s不解析新库同 ID 的材料", async reason => {
    const { scope, controller } = capture();
    const gate = deferred<PdfAnnotation[]>();
    const pending = convertPdfSelectionToCard(() => gate.promise, scope);
    const rejected = expect(pending).rejects.toThrow();
    leave(reason, controller);
    gate.resolve([created]);
    await rejected;
    expect(boundary.resolveMaterials).not.toHaveBeenCalled();
    expect(boundary.createCard).not.toHaveBeenCalled();
  });

  it("落标后解析材料、建卡与谱系均使用入口捕获的连接", async () => {
    const { scope } = capture();
    const scopes: unknown[] = [];
    boundary.resolveMaterials.mockImplementation(async () => {
      scopes.push(currentCommandScope());
      return [{ quote: "原文", note: "", meta: "出处" }];
    });
    boundary.createCard.mockImplementation(async () => {
      scopes.push(currentCommandScope());
      return { id: 42 };
    });
    boundary.lineage.mockImplementation(async () => {
      scopes.push(currentCommandScope());
    });
    await convertPdfSelectionToCard(async () => [created], scope);
    expect(boundary.resolveMaterials).toHaveBeenCalledWith([{ kind: "pdf-annotation", id: 7 }]);
    expect(scopes).toHaveLength(3);
    expect(
      scopes.every(
        value =>
          value &&
          typeof value === "object" &&
          "connectionId" in value &&
          value.connectionId === "reader-connection-1"
      )
    ).toBe(true);
    expect(boundary.lineage).toHaveBeenCalledWith({
      src: { kind: "pdf-annotation", id: 7 },
      dst: { kind: "card", id: 42 },
      relation: "excerpt_of",
    });
  });
});

describe("区域截图的资源与标注归属", () => {
  it.each(["切库", "重连", "关闭"])("等待截图期间%s不上传或落标", async reason => {
    const { scope, controller } = capture();
    const gate = deferred<typeof snapshot>();
    const createArea = vi.fn();
    const pending = savePdfSnapshot(
      () => gate.promise,
      { createArea },
      scope,
      EHighlightColor.Yellow
    );
    const rejected = expect(pending).rejects.toThrow();
    leave(reason, controller);
    gate.resolve(snapshot);
    await rejected;
    expect(boundary.fileContext).toHaveBeenCalledWith({
      databaseName: scope.databaseName,
      connectionId: scope.connectionId,
      locationId: scope.locationId,
    });
    expect(boundary.upload).not.toHaveBeenCalled();
    expect(createArea).not.toHaveBeenCalled();
  });

  it.each(["切库", "重连", "关闭"])("上传期间%s不把旧截图提交到标注库", async reason => {
    const { scope, controller } = capture();
    const gate = deferred<string>();
    const began = deferred<void>();
    boundary.upload.mockImplementation((_file, signal, fileContext) => {
      expect(signal).toBe(controller.signal);
      expect(fileContext).toEqual(context);
      began.resolve();
      return gate.promise;
    });
    const createArea = vi.fn();
    const pending = savePdfSnapshot(
      async () => snapshot,
      { createArea },
      scope,
      EHighlightColor.Yellow
    );
    const rejected = expect(pending).rejects.toThrow();
    await began.promise;
    leave(reason, controller);
    gate.resolve("/alpha/capture.png");
    await rejected;
    expect(createArea).not.toHaveBeenCalled();
  });

  it("资源上传与区域标注保存使用同一来源库", async () => {
    const { scope } = capture();
    let saved: unknown;
    await savePdfSnapshot(
      async () => snapshot,
      {
        createArea: async area => {
          saved = area;
          return created;
        },
      },
      scope,
      EHighlightColor.Yellow
    );
    expect(boundary.upload.mock.calls[0].slice(1)).toEqual([scope.signal, context]);
    expect(saved).toEqual({ rect: snapshot.rect, pageIndex: 0, captureUrl: "/alpha/capture.png" });
  });
});

function areaBubble(scope = capture().scope): QuickAiBubbleState {
  return {
    id: "bubble",
    scope,
    action: "explain-area",
    pageRef: { kind: "objectNumber", objectNumber: 1 },
    pageNumber: 1,
    bounds: snapshot.rect,
    modelLabel: "model",
    status: "done",
    text: "answer",
    sourceText: "",
    sourceKind: "area",
    sourceArea: snapshot,
  };
}

it("截图交接上传失败时保留来源，并在重试成功后携带原图", async () => {
  const bubble = areaBubble();
  boundary.upload.mockRejectedValueOnce(new Error("offline"));
  await expect(preparePdfQuickAiQuote(bubble)).rejects.toThrow("offline");
  expect(bubble.sourceArea?.blob).toBe(snapshot.blob);
  expect(bubble.text).toBe("answer");
  const quote = await preparePdfQuickAiQuote(bubble);
  expect(quote).toEqual({ kind: "area", pageNumber: 1, text: "", imageUrl: "/alpha/capture.png" });
});

it.each(["切库", "重连", "关闭"])("截图交接上传期间%s不返回缺图引用", async reason => {
  const { controller, scope } = capture();
  const gate = deferred<string>();
  const started = deferred<void>();
  boundary.upload.mockImplementation(() => {
    started.resolve();
    return gate.promise;
  });
  const pending = preparePdfQuickAiQuote(areaBubble(scope));
  const rejected = expect(pending).rejects.toThrow();
  await started.promise;
  leave(reason, controller);
  gate.resolve("/alpha/capture.png");
  await rejected;
});

it("来源标注已删除时把回答兜底保存到原页，而落标失败不报告保存成功", async () => {
  const bubble: QuickAiBubbleState = {
    ...areaBubble(),
    sourceKind: "annotation",
    sourceArea: undefined,
    recordId: 7,
    pageNumber: 3,
  };
  let marginPage: number | undefined;
  const store = {
    updateNotes: async () => null,
    createArea: async () => {
      throw new Error("unexpected area");
    },
    createMargin: async (page: number) => {
      marginPage = page;
      return created;
    },
  };
  const saved = await savePdfQuickAiNote(
    bubble,
    store,
    async () => [],
    false,
    EHighlightColor.Yellow
  );
  expect(saved.id).toBe(7);
  expect(marginPage).toBe(2);
  const selected: QuickAiBubbleState = {
    ...bubble,
    recordId: undefined,
    sourceKind: "selection",
    sourceSelection: { range: null, pages: [], start: null, end: null, direction: "forward" },
  };
  marginPage = undefined;
  await expect(
    savePdfQuickAiNote(selected, store, async () => [], true, EHighlightColor.Yellow)
  ).rejects.toThrow();
  expect(marginPage).toBeUndefined();
});
