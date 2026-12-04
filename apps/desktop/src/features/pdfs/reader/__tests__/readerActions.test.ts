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

import { convertPdfSelectionToCard, savePdfSnapshot } from "../readerActions";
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
