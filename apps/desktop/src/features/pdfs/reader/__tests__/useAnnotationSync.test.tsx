// @vitest-environment node

import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import { localEngine, type LocalEngine } from "@embedpdf/engine/portable";
import { annotationPlugin, AnnotationToken } from "@embedpdf/react/annotation";
import { interactionPlugin, InteractionToken } from "@embedpdf/react/interaction";
import { createKernel, type Kernel } from "@embedpdf/react/runtime";
import {
  selectionPlugin,
  SelectionToken,
  type SelectionCapability,
} from "@embedpdf/react/selection";
import { renderPlugin, RenderToken } from "@embedpdf/react/render";
import { createReaderInteraction, type ReaderSnapshot } from "../readerInteraction";
import { stagePlugin, StageToken } from "@embedpdf/react/stage";
import { readStagePosition, restoreStagePosition } from "../readingPosition";
import {
  EHighlightColor,
  PDF_ANNOTATION_SUBTYPE,
  type PdfAnnotation,
  type Note,
  type AreaAnnotationData,
  type StoredPdfAnnotation,
} from "@/types";
import { ANNOTATION_HISTORY, annotationHistoryPlugin } from "../annotationHistory";
import { rectToQuad } from "../engineAdapter";
import { createAnnotationSync } from "../annotationSync";
import { importNativeAnnotations } from "../nativeAnnotationImport";
import {
  findImportableNativeAnnotations,
  isNativeMarkup,
  pdfSourceFingerprint,
} from "../nativeAnnotationSource";
import { NATIVE_ANNOTATION_TEXT, nativeAnnotationTextPlugin } from "../nativeAnnotationText";
import { nativeAnnotationFixture } from "./nativeAnnotationFixture";
import { noteText } from "../annotationModel";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import type { RenderCapability } from "@embedpdf/react/render";

const upload = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useUploadResource", () => ({ uploadResource: upload }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function record(id: number): PdfAnnotation {
  return {
    id,
    pdfId: 1,
    createTime: 1,
    updateTime: 1,
    color: EHighlightColor.Yellow,
    notes: [
      {
        id: "note",
        note: [{ type: "paragraph", children: [{ type: "formatted", text: "保留笔记" }] }],
      },
    ],
    annotation: {
      id: `tau-${id}`,
      type: PDF_ANNOTATION_SUBTYPE.HIGHLIGHT,
      pageIndex: 0,
      rect: { origin: { x: 40, y: 38 }, size: { width: 60, height: 14 } },
      color: "#fde58b",
      custom: { text: "hello world", extra: "保留扩展字段" },
    },
  };
}

function database(initial: PdfAnnotation[]) {
  const rows = new Map(initial.map(row => [row.annotation.id, row]));
  let nextId = 100;
  const overlay = (
    type: "area" | "margin",
    pageIndex: number,
    rect: { x: number; y: number; width: number; height: number },
    notes: Note[],
    options?: { objectId?: string; nativeSourceKey?: string; nativeSourceNm?: string | null },
    areaData?: AreaAnnotationData,
    color?: EHighlightColor
  ) => {
    const id = options?.objectId ?? `overlay-${nextId}`;
    const saved: PdfAnnotation = {
      id: nextId++,
      pdfId: 1,
      createTime: 1,
      updateTime: 1,
      notes,
      type,
      areaData,
      color,
      annotation: {
        id,
        type: 0,
        pageIndex,
        nativeSourceKey: options?.nativeSourceKey,
        nativeSourceNm: options?.nativeSourceNm,
        rect: {
          origin: { x: rect.x, y: rect.y },
          size: { width: rect.width, height: rect.height },
        },
      },
    };
    rows.set(id, saved);
    return saved;
  };
  return {
    rows,
    createArea: async (
      area: AreaAnnotationData,
      color?: EHighlightColor,
      options?: {
        objectId?: string;
        nativeSourceKey?: string;
        nativeSourceNm?: string | null;
        notes?: Note[];
      }
    ) => overlay("area", area.pageIndex, area.rect, options?.notes ?? [], options, area, color),
    createMargin: async (
      pageIndex: number,
      point: { x: number; y: number },
      notes: Note[],
      options?: { objectId?: string; nativeSourceKey?: string; nativeSourceNm?: string | null }
    ) => overlay("margin", pageIndex, { ...point, width: 0, height: 0 }, notes, options),
    getRecords: () => [...rows.values()],
    upsertObject: vi.fn(
      async (annotation: StoredPdfAnnotation, color?: EHighlightColor, initialNotes?: Note[]) => {
        const previous = rows.get(annotation.id) ?? {
          id: nextId++,
          pdfId: 1,
          createTime: 1,
          updateTime: 1,
          notes: initialNotes ?? [],
        };
        const saved: PdfAnnotation = { ...previous, annotation, color };
        rows.set(annotation.id, saved);
        return saved;
      }
    ),
    remove: vi.fn(async (target: PdfAnnotation) => {
      rows.delete(target.annotation.id);
    }),
    restore: vi.fn(async (target: PdfAnnotation) => {
      rows.set(target.annotation.id, target);
      return target;
    }),
  };
}

let engine: LocalEngine;
let kernel: Kernel;
let sourceFingerprint: string;

beforeEach(async () => {
  vi.stubGlobal("Worker", undefined);
  engine = localEngine();
  kernel = createKernel({
    engine,
    plugins: [
      interactionPlugin(),
      selectionPlugin(),
      annotationPlugin({ editable: false }),
      annotationHistoryPlugin(),
      nativeAnnotationTextPlugin(),
      renderPlugin(),
      stagePlugin({
        zoom: { mode: "fit-width" },
        responsive: [],
        padding: { top: 24, left: 24, right: 24, bottom: 88 },
      }),
    ],
  });
  await kernel.start();
  const text = "BT /F1 14 Tf 40 740 Td (hello world) Tj ET";
  const bytes = new TextEncoder().encode(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Count 2/Kids[3 0 R 4 0 R]>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/Rotate 90/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 6 0 R>>endobj
4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 6 0 R>>endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
6 0 obj<</Length ${text.length}>>stream
${text}
endstream
endobj
trailer<</Root 1 0 R>>
%%EOF`);
  sourceFingerprint = await pdfSourceFingerprint(bytes);
  await kernel.documents.open({ kind: "bytes", bytes });
  await kernel.capability(AnnotationToken).refresh();
});

afterEach(async () => {
  await kernel.destroy();
  await engine.destroy();
  vi.unstubAllGlobals();
});

async function setup(initial = [record(1)]) {
  const store = database(initial);
  const annotation = kernel.capability(AnnotationToken);
  const selection = kernel.capability(SelectionToken);
  const history = kernel.capability(ANNOTATION_HISTORY);
  const errors = vi.fn();
  const sync = createAnnotationSync({
    annotation,
    selection,
    history,
    store,
    pages: () => kernel.documents.listPages(kernel.documents.getActiveId() ?? ""),
    sourceFingerprint,
    onError: errors,
  });
  await sync.restore();
  return { store, annotation, selection, history, sync, errors };
}

function engineColor() {
  const ann = kernel.capability(AnnotationToken).list()[0];
  return ann && "color" in ann ? ann.color : null;
}

async function selectText(cap: SelectionCapability) {
  cap.selectPage(0);
  await vi.waitFor(() => expect(cap.getSnapshot().pages[0]?.segments.length).toBeGreaterThan(0));
}

describe("标注持久化与原生历史", () => {
  it("异步到达的存量只恢复一次，打开后撤销不影响存量", async () => {
    const { store, annotation, sync } = await setup([]);
    store.rows.set("tau-1", record(1));
    await sync.restore();
    await sync.restore();
    expect(annotation.list().map(ann => ann.nm)).toEqual(["tau-1"]);
    expect(await sync.undo()).toBe(false);
    expect(store.getRecords()).toEqual([record(1)]);
  });

  it("不归 Tau 管理的引擎标注不会落库、显示 Tau 工具条或进入 Tau 撤销", async () => {
    const annotation = kernel.capability(AnnotationToken);
    const { annotation: foreign } = await annotation.create(0, {
      subtype: "square",
      rect: { x: 20, y: 30, width: 80, height: 50 },
    });
    const { store, sync } = await setup();
    expect(sync.recordForAnnotation(foreign)).toBeNull();
    expect(await sync.undo()).toBe(false);
    expect(annotation.get(foreign.ref)).toEqual(foreign);
    expect(store.getRecords()).toEqual([record(1)]);
  });

  it("重复选择当前颜色不会制造历史步骤", async () => {
    const { sync } = await setup();
    await sync.updateMarkup(record(1), { color: "#fde58b" }, EHighlightColor.Yellow);
    expect(await sync.undo()).toBe(false);
  });

  it("新建、撤销和重做保持摘录、记录身份与笔记", async () => {
    const { store, annotation, selection, sync } = await setup([]);
    await selectText(selection);
    const [saved] = await sync.createFromSelection("highlight", EHighlightColor.Yellow);
    expect(saved.annotation.custom?.text).toBe("hello world");
    const ref = annotation.list()[0].ref;
    const withNote = { ...saved, notes: record(1).notes };
    store.rows.set(saved.annotation.id, withNote);
    await sync.undo();
    expect(annotation.list()).toEqual([]);
    expect(store.getRecords()).toEqual([]);
    await sync.redo();
    expect(annotation.list()[0].ref).toEqual(ref);
    expect(store.getRecords()).toEqual([withNote]);
  });

  it("写入队列繁忙时连续完成的选区仍各自保留页面、颜色与样式", async () => {
    const { store, annotation, selection, history, sync } = await setup([]);
    const gate = deferred<void>();
    const entered = deferred<void>();
    const busy = history.run(async () => {
      entered.resolve();
      await gate.promise;
    });
    await entered.promise;
    // 连续划线曾在队列出队时读取新选区，导致前一段丢失、后一段用错颜色。
    await selectText(selection);
    const first = sync.createFromSelection("highlight", EHighlightColor.Yellow);
    selection.selectPage(1);
    await vi.waitFor(() =>
      expect(selection.getSnapshot().pages[0]?.segments.length).toBeGreaterThan(0)
    );
    const second = sync.createFromSelection("underline", EHighlightColor.Blue);
    gate.resolve();
    await Promise.all([busy, first, second]);

    expect(
      store.getRecords().map(row => ({ page: row.annotation.pageIndex, color: row.color }))
    ).toEqual([
      { page: 0, color: EHighlightColor.Yellow },
      { page: 1, color: EHighlightColor.Blue },
    ]);
    expect(annotation.list().map(ann => ann.subtype)).toEqual(["highlight", "underline"]);
    expect(selection.hasSelection()).toBe(false);
  });

  it("保存冻结选区与初始笔记时不改用后来选择的页面", async () => {
    const { store, selection, sync } = await setup([]);
    await selectText(selection);
    const snapshot = structuredClone(selection.getSnapshot());
    selection.selectPage(1);
    await vi.waitFor(() =>
      expect(selection.getSnapshot().pages[0]?.page).not.toEqual(snapshot.pages[0].page)
    );
    const laterPage = selection.getSnapshot().range?.end.page;
    const notes = record(1).notes;
    const saved = await sync.createFromSelection("highlight", EHighlightColor.Yellow, {
      snapshot,
      notes,
      signal: new AbortController().signal,
    });
    expect(saved.map(row => row.annotation.pageIndex)).toEqual([0]);
    expect(store.getRecords()[0].notes).toEqual(notes);
    expect(selection.hasSelection()).toBe(true);
    expect(selection.getSnapshot().range?.end.page).toEqual(laterPage);
    await sync.undo();
    expect(store.getRecords()).toEqual([]);
    await sync.redo();
    expect(store.getRecords()[0].notes).toEqual(notes);
  });

  it("新建落库失败没有幽灵标注，也没有失败操作可重做", async () => {
    const { store, annotation, selection, sync, errors } = await setup([]);
    store.upsertObject.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
    await selectText(selection);
    expect(await sync.createFromSelection("highlight", EHighlightColor.Yellow)).toEqual([]);
    expect(annotation.list()).toEqual([]);
    expect(store.getRecords()).toEqual([]);
    expect(await sync.redo()).toBe(false);
    expect(errors).toHaveBeenCalled();
  });

  it("较早改色失败后才执行后续改色，DB 与引擎保持一致", async () => {
    const { store, sync } = await setup();
    const pending = deferred<PdfAnnotation>();
    store.upsertObject.mockImplementationOnce(() => pending.promise);
    const first = sync.updateMarkup(record(1), { color: "#ffb3b3" }, EHighlightColor.Red);
    await vi.waitFor(() => expect(engineColor()).toBe("#ffb3b3"));
    const second = sync.updateMarkup(record(1), { color: "#b2f1b7" }, EHighlightColor.Green);
    pending.reject(new Error("红色写入失败"));
    await Promise.all([first, second]);
    expect(engineColor()).toBe("#b2f1b7");
    expect(store.getRecords()[0].annotation.color).toBe("#b2f1b7");
    await sync.undo();
    expect(engineColor()).toBe("#fde58b");
    await sync.redo();
    expect(engineColor()).toBe("#b2f1b7");
  });

  it("删除落库失败恢复原 ref，不重复导入也不覆盖先前历史", async () => {
    const { store, annotation, sync } = await setup();
    const ref = annotation.list()[0].ref;
    await sync.updateMarkup(record(1), { color: "#ffb3b3" }, EHighlightColor.Red);
    store.remove.mockRejectedValueOnce(new Error("删除失败"));
    expect(await sync.deleteMarkup(record(1))).toBeNull();
    expect(annotation.list().map(ann => ann.ref)).toEqual([ref]);
    await sync.undo();
    expect(annotation.list().map(ann => ("color" in ann ? ann.color : null))).toEqual(["#fde58b"]);
    expect(store.getRecords()[0].notes).toEqual(record(1).notes);
  });

  it("待提交删除期间的记录变化不会复活标注", async () => {
    const { store, annotation, sync } = await setup();
    const pending = deferred<void>();
    store.remove.mockImplementationOnce(async target => {
      await pending.promise;
      store.rows.delete(target.annotation.id);
    });
    const deleting = sync.deleteMarkup(record(1));
    await vi.waitFor(() => expect(annotation.list()).toEqual([]));
    const restoring = sync.restore();
    pending.resolve();
    await Promise.all([deleting, restoring]);
    expect(store.getRecords()).toEqual([]);
    expect(annotation.list()).toEqual([]);
  });

  it("Toast 与快捷键共用原删除操作，重复撤销不复制且保留记录 id", async () => {
    const { store, annotation, sync } = await setup();
    const ref = annotation.list()[0].ref;
    const deleted = await sync.deleteMarkup(record(1));
    if (!deleted) throw new Error("删除未成功");
    await deleted.undo();
    await deleted.undo();
    expect(annotation.list().map(ann => ann.ref)).toEqual([ref]);
    expect(store.getRecords()).toEqual([record(1)]);
    await sync.redo();
    expect(annotation.list()).toEqual([]);
    await sync.undo();
    expect(annotation.list().map(ann => ann.ref)).toEqual([ref]);
  });

  it("历史恢复落库失败时撤回引擎恢复，并允许重试", async () => {
    const { store, annotation, sync } = await setup();
    await sync.deleteMarkup(record(1));
    store.restore.mockRejectedValueOnce(new Error("恢复失败"));
    expect(await sync.undo()).toBe(false);
    expect(annotation.list()).toEqual([]);
    expect(store.getRecords()).toEqual([]);
    expect(await sync.undo()).toBe(true);
    expect(store.getRecords()).toEqual([record(1)]);
  });

  it("跨页创建某页保存失败只撤回该页，其他页仍可撤销重做", async () => {
    const { store, annotation, selection, sync } = await setup([]);
    selection.selectAll();
    await vi.waitFor(() =>
      expect(selection.getSnapshot().pages.filter(page => page.segments.length > 0)).toHaveLength(2)
    );
    const save = store.upsertObject.getMockImplementation();
    if (!save) throw new Error("数据库边界未准备好");
    store.upsertObject.mockImplementation(async (annotation, color) => {
      if (annotation.pageIndex === 1) throw new Error("第二页保存失败");
      return save(annotation, color);
    });
    const saved = await sync.createFromSelection("underline", EHighlightColor.Blue);
    expect(saved.map(row => row.annotation.pageIndex)).toEqual([0]);
    expect(annotation.list().map(ann => ann.nm)).toEqual(saved.map(row => row.annotation.id));
    await sync.undo();
    expect(annotation.list()).toEqual([]);
    await sync.redo();
    expect(annotation.list().map(ann => ann.nm)).toEqual(saved.map(row => row.annotation.id));
  });

  it("完整页面坐标在原文件旋转时仍能往返恢复阅读位置", async () => {
    const stage = kernel.capability(
      StageToken
    ) as import("@embedpdf/react/stage").StageCapability & {
      setViewportSize: (size: { width: number; height: number }) => void;
      placeInitial: () => void;
      getScrollMetrics: () => { scrollTop: number };
    };
    stage.setViewportSize({ width: 600, height: 300 });
    stage.placeInitial();
    stage.scrollTo({ top: 150, behavior: "instant" });
    const before = stage.getScrollMetrics().scrollTop;
    const pages = kernel.documents.listPages(kernel.documents.getActiveId() ?? "");
    const position = readStagePosition(
      stage,
      new Map(pages.map(page => [page.ref.objectNumber, page.index]))
    );
    if (!position) throw new Error("阅读位置未就绪");
    stage.scrollTo({ top: 0, behavior: "instant" });
    restoreStagePosition(stage, position);
    expect(Math.abs(stage.getScrollMetrics().scrollTop - before)).toBeLessThan(1);
  });

  it("临时工具按当前按键决定，非 LIFO 松键与失焦仍恢复抓手", async () => {
    const interaction = kernel.capability(InteractionToken);
    const tools = createReaderInteraction({
      interaction,
      render: kernel.capability(RenderToken),
      pageIndexOf: () => 0,
      rotationOf: () => 0,
      onSnapshotChange: () => undefined,
      onHandChange: () => undefined,
    });
    tools.toggleHand();
    tools.hold("space", true);
    tools.hold("alt", true);
    tools.hold("space", false);
    expect(interaction.getActiveToolId()).toBe("snapshot");
    tools.hold("alt", false);
    expect(interaction.getActiveToolId()).toBe("pan");
    tools.hold("alt", true);
    tools.releaseHeld();
    expect(interaction.getActiveToolId()).toBe("pan");
    tools.toggleHand();
    expect(interaction.getActiveToolId()).toBe("pointer");
  });

  it("松开 Alt 并清除页面选框后，进行中的截图仍可完成且只消费一次", async () => {
    const interaction = kernel.capability(InteractionToken);
    const page = kernel.documents.listPages(kernel.documents.getActiveId() ?? "")[0].ref;
    const snapshots: Array<ReaderSnapshot | null> = [];
    const tools = createReaderInteraction({
      interaction,
      render: kernel.capability(RenderToken),
      pageIndexOf: () => 0,
      rotationOf: () => 90,
      onSnapshotChange: value => snapshots.push(value),
      onHandChange: () => undefined,
    });
    const disconnect = tools.connect();
    const host = interaction as typeof interaction & {
      dispatchPointer: (sample: {
        phase: "down" | "move" | "up";
        viewport: { x: number; y: number };
        page: {
          ref: typeof page;
          point: { x: number; y: number };
          scale: number;
          rotation: number;
        };
        modifiers: { alt: boolean; shift: boolean; ctrl: boolean; meta: boolean };
      }) => void;
    };
    tools.hold("alt", true);
    for (const phase of ["down", "move", "up"] as const) {
      const point = phase === "down" ? { x: 20, y: 30 } : { x: 120, y: 130 };
      host.dispatchPointer({
        phase,
        viewport: point,
        page: { ref: page, point, scale: 1, rotation: 90 },
        modifiers: { alt: true, shift: false, ctrl: false, meta: false },
      });
    }
    tools.hold("alt", false);
    const captured = snapshots[snapshots.length - 1];
    if (!captured) throw new Error("未捕获快照");
    const saving = tools.takeSnapshot();
    tools.clearSnapshot();
    expect(await tools.takeSnapshot()).toBeNull();
    const saved = await saving;
    expect(saved?.pageIndex).toBe(0);
    expect(saved?.blob.type).toBe("image/png");
    expect(saved?.blob.size).toBeGreaterThan(0);
    disconnect();
  });

  it("离开阅读器后 Toast 仍可恢复数据库，重复点击不重复恢复", async () => {
    const { store, sync, errors } = await setup();
    const deleted = await sync.deleteMarkup(record(1));
    if (!deleted) throw new Error("删除未成功");
    await kernel.destroy();
    expect(await deleted.undo()).toBe(true);
    expect(await deleted.undo()).toBe(false);
    expect(store.getRecords()).toEqual([record(1)]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("文档关闭后迟到的 DB 失败不调用已关闭文档能力", async () => {
    const { store, sync, errors } = await setup();
    const pending = deferred<PdfAnnotation>();
    store.upsertObject.mockImplementationOnce(() => pending.promise);
    const updating = sync.updateMarkup(record(1), { color: "#ffb3b3" });
    await vi.waitFor(() => expect(store.upsertObject).toHaveBeenCalled());
    await kernel.destroy();
    pending.reject(new Error("关闭后保存失败"));
    expect(await updating).toBeNull();
    expect(errors.mock.calls[0][0]).toEqual(new Error("关闭后保存失败"));
  });
});

const fileContext: LibraryFileContext = {
  databaseName: "alpha.db",
  connectionId: "alpha-connection",
  locationId: "alpha-location",
  directory: "/alpha",
  home: "/home",
};

async function nativeSetup(options: Parameters<typeof nativeAnnotationFixture>[0] = {}) {
  await kernel.documents.closeAll();
  const bytes = nativeAnnotationFixture(options);
  sourceFingerprint = await pdfSourceFingerprint(bytes);
  await kernel.documents.open({ kind: "bytes", bytes });
  await kernel.capability(AnnotationToken).refresh();
  return setup([]);
}

function nativeImportOptions(store: ReturnType<typeof database>) {
  const pages = kernel.documents.listPages(kernel.documents.getActiveId() ?? "");
  const annotation = kernel.capability(AnnotationToken);
  const renderPage = vi.fn<RenderCapability["renderPage"]>().mockResolvedValue({
    blob: async () => new Blob(["image"], { type: "image/png" }),
  } as Awaited<ReturnType<RenderCapability["renderPage"]>>);
  return {
    candidates: findImportableNativeAnnotations(
      annotation.list(),
      store.getRecords(),
      new Map(pages.map(p => [p.ref.objectNumber, p.index])),
      sourceFingerprint
    ),
    readText: kernel.capability(NATIVE_ANNOTATION_TEXT).readText,
    render: { renderPage },
    pages,
    store,
    fileContext,
    signal: new AbortController().signal,
  };
}

describe("原 PDF 标注导入与来源绑定", () => {
  beforeEach(() => {
    upload.mockReset();
    upload.mockResolvedValue("~/.editor/native.png");
  });

  it.each([false, true])("提取原文并保留独立批注，不回写原生身份（只读=%s）", async readOnly => {
    const { store, sync, annotation } = await nativeSetup({ readOnly });
    const result = await importNativeAnnotations(nativeImportOptions(store));
    await sync.restore();
    const markup = store.getRecords().find(r => !r.type);
    assert(markup);
    expect(markup?.annotation.custom?.text).toBe("hello world");
    expect(noteText(markup)).toBe("Reviewer comment");
    expect(markup?.annotation.contents).toBe("Reviewer comment");
    expect(result.failures).toEqual([]);
    expect(annotation.list().find(isNativeMarkup)?.nm).toBeNull();
    expect(await sync.undo()).toBe(false);
    expect(
      store
        .getRecords()
        .map(r => r.type ?? "text-markup")
        .sort()
    ).toEqual(["area", "margin", "text-markup"]);
    expect(
      await importNativeAnnotations({
        ...nativeImportOptions(store),
        candidates: nativeImportOptions(database([])).candidates,
      })
    ).toEqual({ imported: 0, failures: [] });
    const prior = store.getRecords();
    await kernel.documents.closeAll();
    await kernel.documents.open({ kind: "bytes", bytes: nativeAnnotationFixture({ readOnly }) });
    await kernel.capability(AnnotationToken).refresh();
    const reopened = await setup(prior);
    expect(reopened.annotation.list().filter(isNativeMarkup)).toHaveLength(1);
    const reopenedMarkup = reopened.annotation.list().find(isNativeMarkup);
    assert(reopenedMarkup);
    expect(reopened.sync.recordForAnnotation(reopenedMarkup)).toEqual(markup);
    expect(nativeImportOptions(reopened.store).candidates).toEqual([]);
  });

  it.each([false, true])(
    "更新源文件复用无 NM 对象号时，旧摘录不覆盖新的外部标注（旧身份=%s）",
    async legacy => {
      const { store } = await nativeSetup();
      await importNativeAnnotations(nativeImportOptions(store));
      const prior = structuredClone(store.getRecords().filter(record => !record.type));
      if (legacy) {
        prior[0].annotation.id = "native-0-obj-6";
        prior[0].annotation.nativeSourceKey = "native-0-obj-6";
        delete prior[0].annotation.nativeSourceNm;
      }
      const changed = new TextEncoder().encode(
        new TextDecoder()
          .decode(nativeAnnotationFixture())
          .replace(
            "/Rect[40 738 120 756]/QuadPoints[40 756 120 756 40 738 120 738]",
            "/Rect[300 574 380 592]/QuadPoints[300 592 380 592 300 574 380 574]"
          )
          .replace("Reviewer comment", "New external annotation")
      );
      await kernel.documents.closeAll();
      sourceFingerprint = await pdfSourceFingerprint(changed);
      await kernel.documents.open({ kind: "bytes", bytes: changed });
      await kernel.capability(AnnotationToken).refresh();
      const reopened = await setup(prior);
      const external = reopened.annotation
        .list()
        .find(ann => ann.ref.kind === "objectNumber" && ann.ref.objectNumber === 6);
      expect(external?.rect).toEqual({ x: 300, y: 200, width: 80, height: 18 });
      expect(external?.contents).toBe("New external annotation");
      const candidate = nativeImportOptions(reopened.store).candidates.find(
        c => c.annotation.subtype === "highlight"
      );
      assert(candidate);
      await importNativeAnnotations({
        ...nativeImportOptions(reopened.store),
        candidates: [candidate],
      });
      expect(
        reopened.store
          .getRecords()
          .filter(r => !r.type)
          .map(noteText)
          .sort()
      ).toEqual(["New external annotation", "Reviewer comment"]);
    }
  );

  it("两页使用同一 NM 时分别导入，重开仍绑定各自页面", async () => {
    const bytes = new TextEncoder().encode(
      new TextDecoder()
        .decode(nativeAnnotationFixture())
        .replace("/Count 1/Kids[3 0 R]", "/Count 2/Kids[3 0 R 10 0 R]")
        .replace("/Subtype/Highlight/Rect", "/Subtype/Highlight/NM(shared)/Rect")
        .replace(
          "trailer",
          `10 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R/Annots[11 0 R]>>endobj
11 0 obj<</Type/Annot/Subtype/Highlight/NM(shared)/Rect[40 738 120 756]/QuadPoints[40 756 120 756 40 738 120 738]/C[1 1 0]/Contents(Second page)>>endobj
trailer`
        )
    );
    await kernel.documents.closeAll();
    sourceFingerprint = await pdfSourceFingerprint(bytes);
    await kernel.documents.open({ kind: "bytes", bytes });
    await kernel.capability(AnnotationToken).refresh();
    const { store, sync } = await setup([]);
    await importNativeAnnotations(nativeImportOptions(store));
    await sync.restore();
    const markups = store.getRecords().filter(r => !r.type);
    expect(markups.map(r => [r.annotation.pageIndex, noteText(r)])).toEqual([
      [0, "Reviewer comment"],
      [1, "Second page"],
    ]);
    expect(new Set(markups.map(r => r.annotation.id)).size).toBe(2);
    expect(markups.map(r => r.annotation.nativeSourceNm)).toEqual(["shared", "shared"]);
    await kernel.documents.closeAll();
    await kernel.documents.open({ kind: "bytes", bytes });
    await kernel.capability(AnnotationToken).refresh();
    const reopened = await setup(store.getRecords());
    const originals = reopened.annotation.list().filter(isNativeMarkup);
    expect(
      originals.map(ann => reopened.sync.recordForAnnotation(ann)?.annotation.pageIndex)
    ).toEqual([0, 1]);
    expect(nativeImportOptions(reopened.store).candidates).toEqual([]);
  });

  it("倾斜四边形在导入、样式历史和重开中保持四个顶点", async () => {
    const bytes = new TextEncoder().encode(
      new TextDecoder()
        .decode(nativeAnnotationFixture())
        .replace(
          "/Rect[40 738 120 756]/QuadPoints[40 756 120 756 40 738 120 738]",
          "/Rect[38 718 120 756]/QuadPoints[40 756 120 736 38 738 118 718]"
        )
    );
    await kernel.documents.closeAll();
    sourceFingerprint = await pdfSourceFingerprint(bytes);
    await kernel.documents.open({ kind: "bytes", bytes });
    await kernel.capability(AnnotationToken).refresh();
    const { store, sync, annotation } = await setup([]);
    const original = annotation.list().find(isNativeMarkup);
    assert(original);
    const expected = [
      {
        upperLeft: { x: 40, y: 36 },
        upperRight: { x: 120, y: 56 },
        lowerLeft: { x: 38, y: 54 },
        lowerRight: { x: 118, y: 74 },
      },
    ];
    expect(original.quadPoints).toEqual(expected);
    await importNativeAnnotations(nativeImportOptions(store));
    await sync.restore();
    const saved = store.getRecords().find(r => !r.type);
    assert(saved);
    await sync.setMarkupStyle(saved, "squiggly");
    await sync.undo();
    await sync.redo();
    expect(annotation.list().find(isNativeMarkup)?.quadPoints).toEqual(expected);
    expect(store.getRecords().find(r => !r.type)?.annotation.quadPoints).toEqual(expected);
    await kernel.documents.closeAll();
    await kernel.documents.open({ kind: "bytes", bytes });
    await kernel.capability(AnnotationToken).refresh();
    const reopened = await setup(store.getRecords());
    expect(reopened.annotation.list().find(isNativeMarkup)?.quadPoints).toEqual(expected);
    expect(reopened.errors).not.toHaveBeenCalled();
  });

  it("旧引用身份按原位置和批注升级，保留笔记与原记录 ID", async () => {
    const { store, annotation } = await nativeSetup();
    await importNativeAnnotations(nativeImportOptions(store));
    const saved = store.getRecords().find(r => !r.type);
    assert(saved);
    const legacy = structuredClone(store.getRecords());
    for (const item of legacy) {
      const number = item.type === "area" ? 7 : item.type === "margin" ? 8 : 6;
      item.annotation.id = `native-0-obj-${number}`;
      item.annotation.nativeSourceKey = item.annotation.id;
      delete item.annotation.nativeSourceNm;
      delete item.annotation.quadPoints;
    }
    const reopened = await setup(legacy);
    const migrated = reopened.store.getRecords();
    expect(migrated.map(r => r.id)).toEqual(legacy.map(r => r.id));
    expect(migrated.map(r => r.annotation.id)).toEqual(legacy.map(r => r.annotation.id));
    expect(migrated.map(r => r.notes)).toEqual(legacy.map(r => r.notes));
    expect(migrated.map(r => r.annotation.nativeSourceKey)).toEqual(
      store.getRecords().map(r => r.annotation.nativeSourceKey)
    );
    expect(migrated.find(r => !r.type)?.annotation.quadPoints).toEqual(saved.annotation.quadPoints);
    expect(annotation.list().filter(isNativeMarkup)).toHaveLength(1);
    expect(nativeImportOptions(reopened.store).candidates).toEqual([]);
  });

  it("没有外部批注时摘录仍来自正文，恢复不把正文写入原生 Contents", async () => {
    const { store, sync, annotation } = await nativeSetup({ comment: null });
    await importNativeAnnotations(nativeImportOptions(store));
    await sync.restore();
    const saved = store.getRecords().find(r => !r.type);
    assert(saved);
    expect(saved.annotation.custom?.text).toBe("hello world");
    expect(saved.notes).toEqual([]);
    expect(annotation.list().find(isNativeMarkup)?.contents).toBeNull();
  });

  it("离散四边形只提取各自覆盖的字形，退化四边形不选中整页", async () => {
    const { annotation } = await nativeSetup();
    const source = annotation.list().find(isNativeMarkup);
    assert(source);
    const text = kernel.capability(NATIVE_ANNOTATION_TEXT);
    expect(
      await text.readText({
        ...source,
        quadPoints: [
          rectToQuad({ origin: { x: 40, y: 36 }, size: { width: 30, height: 18 } }),
          rectToQuad({ origin: { x: 99, y: 36 }, size: { width: 8, height: 18 } }),
        ],
      })
    ).toBe("hello d");
    expect(
      await text.readText({
        ...source,
        quadPoints: [rectToQuad({ origin: { x: 40, y: 36 }, size: { width: 0, height: 0 } })],
      })
    ).toBe("");
  });

  it("同位但批注不同的两个原生对象分别导入", async () => {
    const { store, sync } = await nativeSetup({ duplicate: true });
    await importNativeAnnotations(nativeImportOptions(store));
    await sync.restore();
    const markups = store.getRecords().filter(r => !r.type);
    expect(markups.map(noteText).sort()).toEqual(["Other comment", "Reviewer comment"]);
    expect(new Set(markups.map(r => r.annotation.id)).size).toBe(2);
  });

  it.each(["squiggly", "strikeout"] as const)(
    "导入后切为 %s，撤销、重做及重开保持样式且不增加对象",
    async style => {
      const { store, sync, annotation } = await nativeSetup();
      await importNativeAnnotations(nativeImportOptions(store));
      await sync.restore();
      const saved = store.getRecords().find(r => !r.type);
      assert(saved);
      await sync.setMarkupStyle(saved, style);
      expect(annotation.list().find(isNativeMarkup)?.subtype).toBe(style);
      expect(annotation.list().find(isNativeMarkup)?.blendMode).toBe("normal");
      await sync.undo();
      expect(annotation.list().find(isNativeMarkup)?.subtype).toBe("highlight");
      await sync.redo();
      const prior = store.getRecords();
      await kernel.documents.closeAll();
      await kernel.documents.open({ kind: "bytes", bytes: nativeAnnotationFixture() });
      await kernel.capability(AnnotationToken).refresh();
      const reopened = await setup(prior);
      expect(
        reopened.annotation
          .list()
          .filter(isNativeMarkup)
          .map(a => a.subtype)
      ).toEqual([style]);
      expect(reopened.annotation.list().find(isNativeMarkup)?.blendMode).toBe("normal");
      expect(nativeImportOptions(reopened.store).candidates).toEqual([]);
    }
  );

  it("读取期间取消会话，不提交当前条目或继续导入后续条目", async () => {
    const { store } = await nativeSetup();
    const controller = new AbortController();
    const gate = deferred<string>();
    const pending = importNativeAnnotations({
      ...nativeImportOptions(store),
      readText: () => gate.promise,
      signal: controller.signal,
    });
    controller.abort(new Error("PDF 已关闭"));
    gate.resolve("hello world");
    await expect(pending).rejects.toThrow("PDF 已关闭");
    expect(store.getRecords()).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
  });

  it("上传期间取消不创建区域标注，上传使用来源资料库上下文", async () => {
    const { store } = await nativeSetup();
    const options = nativeImportOptions(store);
    const controller = new AbortController();
    const gate = deferred<string>();
    const began = deferred<void>();
    upload.mockImplementation((_file, signal, context) => {
      expect(signal).toBe(controller.signal);
      expect(context).toEqual(fileContext);
      began.resolve();
      return gate.promise;
    });
    const pending = importNativeAnnotations({
      ...options,
      candidates: options.candidates.filter(c => c.annotation.subtype === "square"),
      signal: controller.signal,
    });
    await began.promise;
    controller.abort(new Error("数据库已切换"));
    gate.resolve("~/.editor/native.png");
    await expect(pending).rejects.toThrow("数据库已切换");
    expect(store.getRecords()).toEqual([]);
  });

  it("单条失败可观察且不阻止其余条目，重试只补齐失败项", async () => {
    const { store } = await nativeSetup();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      store.upsertObject.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
      const first = await importNativeAnnotations(nativeImportOptions(store));
      expect(first.imported).toBe(2);
      expect(first.failures.map(f => String(f.error))).toEqual(["Error: SQLITE_BUSY"]);
      expect(nativeImportOptions(store).candidates.map(c => c.annotation.subtype)).toEqual([
        "highlight",
      ]);
      const retry = await importNativeAnnotations(nativeImportOptions(store));
      expect(retry).toEqual({ imported: 1, failures: [] });
      expect(store.getRecords().find(r => !r.type)?.annotation.custom?.text).toBe("hello world");
    } finally {
      log.mockRestore();
    }
  });

  it("全部条目失败会返回失败结果，不能解释为没有新标注", async () => {
    const { store } = await nativeSetup();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      store.upsertObject.mockRejectedValue(new Error("write denied"));
      const options = nativeImportOptions(store);
      options.render.renderPage.mockRejectedValue(new Error("render denied"));
      const result = await importNativeAnnotations({
        ...options,
        store: {
          ...store,
          createMargin: async () => {
            throw new Error("write denied");
          },
        },
      });
      expect(result.imported).toBe(0);
      expect(new Set(result.failures.map(f => f.key))).toEqual(
        new Set(options.candidates.map(c => c.key))
      );
      expect(store.getRecords()).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  it("选择已有标注时清空旧文本范围，后续快捷操作没有旧选区可提交", async () => {
    const { sync, selection, store } = await setup();
    await selectText(selection);
    expect(selection.getSnapshot().range).not.toBeNull();
    sync.selectRecord(store.getRecords()[0]);
    expect(selection.getSnapshot().range).toBeNull();
    expect(await sync.createFromSelection("highlight", EHighlightColor.Yellow)).toEqual([]);
  });
});
