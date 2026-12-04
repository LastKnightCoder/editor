// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  type StoredPdfAnnotation,
} from "@/types";
import { ANNOTATION_HISTORY, annotationHistoryPlugin } from "../annotationHistory";
import { createAnnotationSync } from "../annotationSync";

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
  return {
    rows,
    getRecords: () => [...rows.values()],
    upsertObject: vi.fn(async (annotation: StoredPdfAnnotation, color?: EHighlightColor) => {
      const previous = rows.get(annotation.id) ?? {
        id: nextId++,
        pdfId: 1,
        createTime: 1,
        updateTime: 1,
        notes: [],
      };
      const saved: PdfAnnotation = { ...previous, annotation, color };
      rows.set(annotation.id, saved);
      return saved;
    }),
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
