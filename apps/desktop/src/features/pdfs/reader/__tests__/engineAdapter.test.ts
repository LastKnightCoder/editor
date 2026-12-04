import { describe, expect, it } from "vitest";
import {
  EHighlightColor,
  PDF_ANNOTATION_SUBTYPE,
  PDF_BLEND_MODE,
  type PdfAnnotation,
  type StoredPdfAnnotation,
} from "@/types";
import { COLOR_SPECS } from "../annotationModel";
import {
  mergeEngineAnnotation,
  quadToRect,
  rectToQuad,
  toAnnotationBundle,
  toEngineBlendMode,
  toEnginePatch,
  toEngineRollbackPatch,
  toStoredBlendMode,
  type EnginePageInfo,
} from "../engineAdapter";

const pages: EnginePageInfo[] = [
  { ref: { kind: "objectNumber", objectNumber: 10 }, index: 0, size: { width: 595, height: 842 } },
  { ref: { kind: "objectNumber", objectNumber: 20 }, index: 1, size: { width: 595, height: 842 } },
  { ref: { kind: "objectNumber", objectNumber: 30 }, index: 2, size: { width: 612, height: 792 } },
];

const storedMarkup = (patch: Partial<StoredPdfAnnotation> = {}): StoredPdfAnnotation => ({
  id: "ann-1",
  type: PDF_ANNOTATION_SUBTYPE.HIGHLIGHT,
  pageIndex: 0,
  rect: { origin: { x: 72, y: 120 }, size: { width: 200, height: 28 } },
  segmentRects: [
    { origin: { x: 72, y: 120 }, size: { width: 200, height: 12 } },
    { origin: { x: 72, y: 136 }, size: { width: 140, height: 12 } },
  ],
  color: "#fde58b",
  opacity: 1,
  blendMode: PDF_BLEND_MODE.Multiply,
  created: "2026-01-10T08:00:00.000Z",
  custom: { text: "Attention is all you need" },
  ...patch,
});

const dbRecord = (id: number, patch: Partial<PdfAnnotation> = {}): PdfAnnotation => ({
  id,
  createTime: 1700000000000,
  updateTime: 1700000000000,
  pdfId: 42,
  annotation: storedMarkup({ id: `ann-${id}` }),
  color: EHighlightColor.Yellow,
  notes: [],
  ...patch,
});

describe("engineAdapter 几何转换", () => {
  it("矩形与 PageQuad 无损 round-trip", () => {
    const rect = { origin: { x: 48.5, y: 210.25 }, size: { width: 180, height: 14.5 } };
    const quad = rectToQuad(rect);
    expect(quad).toEqual({
      upperLeft: { x: 48.5, y: 210.25 },
      upperRight: { x: 228.5, y: 210.25 },
      lowerLeft: { x: 48.5, y: 224.75 },
      lowerRight: { x: 228.5, y: 224.75 },
    });
    expect(quadToRect(quad)).toEqual(rect);
  });
});

describe("toAnnotationBundle（DB 存量标注 → v3 引擎导入包）", () => {
  it("按页序打包四种文本标注，删除线携带 intent: null，过滤区域/页边/越界/无效几何记录", () => {
    const page2Underline = dbRecord(1, {
      annotation: storedMarkup({
        id: "uuid-p2",
        pageIndex: 2,
        type: PDF_ANNOTATION_SUBTYPE.UNDERLINE,
        color: "#b8d3ff",
        blendMode: undefined,
        custom: { text: "第二段摘录" },
      }),
    });
    const page0Highlight = dbRecord(2, {
      annotation: storedMarkup({
        id: "uuid-p0",
        pageIndex: 0,
        custom: { text: "   " },
        contents: "旧版存在 contents 里的摘录",
        segmentRects: undefined,
      }),
    });
    const page1Squiggly = dbRecord(3, {
      annotation: storedMarkup({
        id: "uuid-p1-sq",
        pageIndex: 1,
        type: PDF_ANNOTATION_SUBTYPE.SQUIGGLY,
        blendMode: undefined,
      }),
    });
    const page1Strikeout = dbRecord(4, {
      annotation: storedMarkup({
        id: "uuid-p1-st",
        pageIndex: 1,
        type: PDF_ANNOTATION_SUBTYPE.STRIKEOUT,
        blendMode: undefined,
      }),
    });
    const area = dbRecord(5, { type: "area" });
    const margin = dbRecord(6, { type: "margin" });
    const outOfRange = dbRecord(7, {
      annotation: storedMarkup({ id: "uuid-oob", pageIndex: 99 }),
    });
    const zeroRect = dbRecord(8, {
      annotation: storedMarkup({
        id: "uuid-empty",
        rect: { origin: { x: 0, y: 0 }, size: { width: 0, height: 0 } },
        segmentRects: [],
      }),
    });

    const bundle = toAnnotationBundle(
      [
        page2Underline,
        area,
        margin,
        outOfRange,
        zeroRect,
        page1Squiggly,
        page1Strikeout,
        page0Highlight,
      ],
      pages
    );

    expect(bundle.format).toBe("embedpdf/annotations");
    expect(bundle.version).toBe(1);
    expect(bundle.resources).toEqual({});
    expect(bundle.pages.map(p => p.position)).toEqual([0, 1, 2]);
    expect(bundle.items).toHaveLength(4);

    const [p0, p1Sq, p1St, p2] = bundle.items;
    // 第 0 页高亮：空白 custom.text 时不遮蔽非空 contents；缺少 segmentRects 时用 rect 兜底
    expect(p0.data.nm).toBe("uuid-p0");
    expect(p0.data.page).toEqual(pages[0].ref);
    expect(p0.data.subtype).toBe("highlight");
    expect(p0.data.blendMode).toBe("multiply");
    expect(p0.data.contents).toBe("旧版存在 contents 里的摘录");
    expect(p0.data.quadPoints).toEqual([rectToQuad(page0Highlight.annotation.rect)]);
    expect("intent" in p0.data).toBe(false);

    // 第 1 页波浪线与删除线（删除线必填 intent: null）
    expect(p1Sq.data.subtype).toBe("squiggly");
    expect("intent" in p1Sq.data).toBe(false);
    expect(p1St.data.subtype).toBe("strikeout");
    expect(p1St.data.subtype === "strikeout" ? p1St.data.intent : undefined).toBeNull();

    // 第 2 页下划线
    expect(p2.data.nm).toBe("uuid-p2");
    expect(p2.data.page).toEqual(pages[2].ref);
    expect(p2.data.subtype).toBe("underline");
    expect(p2.data.blendMode).toBe("normal");
    expect(p2.data.contents).toBe("第二段摘录");
    expect("intent" in p2.data).toBe(false);

    const refs = new Set(bundle.items.map(item => JSON.stringify(item.data.ref)));
    expect(refs.size).toBe(4);
  });
});

describe("mergeEngineAnnotation（v3 引擎变更 → DB 无损合并写回）", () => {
  it("存在不同的历史 contents 与 custom.text（含空白/换行）时，仅改色或切样式不互相覆盖也不归一化", () => {
    const legacyStored = {
      ...storedMarkup({
        id: "legacy-id",
        color: "#fde58b",
        created: "2025-05-01T12:00:00.000Z",
        contents: "  历史内容 B\n保留原始换行  ",
        custom: { text: "  原文 A\n第二行  ", extraFlag: true },
      }),
      legacyVendorTag: "keep-me",
    } as StoredPdfAnnotation & { legacyVendorTag: string };

    const bundle = toAnnotationBundle([dbRecord(1, { annotation: legacyStored })], pages);
    const imported = bundle.items[0].data;
    expect(imported.contents).toBe("  历史内容 B\n保留原始换行  ");

    const afterEngineUpdate = {
      ...imported,
      subtype: "underline" as const,
      color: "#ffb3b3",
      blendMode: "normal" as const,
      contents: null,
      modifiedAt: "2026-12-04T08:30:00.000Z",
    };

    const merged = mergeEngineAnnotation(
      legacyStored,
      afterEngineUpdate,
      0
    ) as StoredPdfAnnotation & {
      legacyVendorTag?: string;
    };

    expect(merged.id).toBe("legacy-id");
    expect(merged.type).toBe(PDF_ANNOTATION_SUBTYPE.UNDERLINE);
    expect(merged.color).toBe("#ffb3b3");
    expect(merged.blendMode).toBeUndefined();
    expect(merged.custom).toEqual({ text: "  原文 A\n第二行  ", extraFlag: true });
    expect(merged.contents).toBe("  历史内容 B\n保留原始换行  ");
    expect(merged.created).toBe("2025-05-01T12:00:00.000Z");
    expect(merged.modified).toBe("2026-12-04T08:30:00.000Z");
    expect(merged.legacyVendorTag).toBe("keep-me");
    expect(merged.segmentRects).toEqual(legacyStored.segmentRects);
  });

  it("全部 16 种混合模式无损往返，非默认混合模式与未知编码不被静默改写", () => {
    for (const storedCode of Object.values(PDF_BLEND_MODE)) {
      const engineMode = toEngineBlendMode("highlight", storedCode);
      expect(toStoredBlendMode(engineMode)).toBe(storedCode);
    }

    // Screen(2) 在高亮与下划线改色后都保持 Screen(2)
    for (const type of [PDF_ANNOTATION_SUBTYPE.HIGHLIGHT, PDF_ANNOTATION_SUBTYPE.UNDERLINE]) {
      const original = storedMarkup({ id: `bm-${type}`, type, blendMode: PDF_BLEND_MODE.Screen });
      const bundle = toAnnotationBundle([dbRecord(1, { annotation: original })], pages);
      expect(bundle.items[0].data.blendMode).toBe("screen");

      const merged = mergeEngineAnnotation(
        original,
        { ...bundle.items[0].data, color: "#b2f1b7" },
        0
      );
      expect(merged.blendMode).toBe(PDF_BLEND_MODE.Screen);
    }

    // 显式 Normal(0) 的旧下划线改色后仍保留 0
    const explicitNormal = storedMarkup({
      id: "bm-normal",
      type: PDF_ANNOTATION_SUBTYPE.UNDERLINE,
      blendMode: PDF_BLEND_MODE.Normal,
    });
    const normalBundle = toAnnotationBundle([dbRecord(2, { annotation: explicitNormal })], pages);
    expect(
      mergeEngineAnnotation(explicitNormal, { ...normalBundle.items[0].data, color: "#b8d3ff" }, 0)
        .blendMode
    ).toBe(PDF_BLEND_MODE.Normal);

    // 未知数值编码（如 99）在引擎仅返回默认回退值时不被覆盖
    const unknownBlend = storedMarkup({ id: "bm-unknown", blendMode: 99 });
    const unknownBundle = toAnnotationBundle([dbRecord(3, { annotation: unknownBlend })], pages);
    expect(unknownBundle.items[0].data.blendMode).toBe("multiply");
    expect(
      mergeEngineAnnotation(unknownBlend, { ...unknownBundle.items[0].data, color: "#ffb3b3" }, 0)
        .blendMode
    ).toBe(99);
  });

  it("新建标注时写入 nm 作为 id，并把选区原文同步写入 custom.text 与 contents", () => {
    const created = mergeEngineAnnotation(
      null,
      {
        subtype: "highlight",
        rect: { x: 10, y: 20, width: 100, height: 14 },
        quadPoints: [rectToQuad({ origin: { x: 10, y: 20 }, size: { width: 100, height: 14 } })],
        color: "#b2f1b7",
        opacity: 1,
        blendMode: "multiply",
        nm: "new-uuid",
        contents: null,
        createdAt: "2026-12-04T09:00:00.000Z",
        modifiedAt: "2026-12-04T09:00:00.000Z",
      },
      1,
      "  newly   selected  text "
    );

    expect(created.id).toBe("new-uuid");
    expect(created.type).toBe(PDF_ANNOTATION_SUBTYPE.HIGHLIGHT);
    expect(created.pageIndex).toBe(1);
    expect(created.blendMode).toBe(PDF_BLEND_MODE.Multiply);
    expect(created.custom?.text).toBe("newly selected text");
    expect(created.contents).toBe("newly selected text");
    expect(created.segmentRects).toEqual([
      { origin: { x: 10, y: 20 }, size: { width: 100, height: 14 } },
    ]);
  });
});

describe("回滚补丁（toEnginePatch & toEngineRollbackPatch）", () => {
  it("缺省 color 的旧记录按与导入一致的默认值回填色值，确保 DB 写失败时能恢复原色", () => {
    const colorlessWithRecordPurple = dbRecord(1, {
      color: EHighlightColor.Purple,
      annotation: storedMarkup({ color: undefined, blendMode: PDF_BLEND_MODE.Overlay }),
    });
    const colorlessDefaultYellow = dbRecord(2, {
      color: undefined,
      annotation: storedMarkup({ color: undefined }),
    });

    const bundle = toAnnotationBundle([colorlessWithRecordPurple, colorlessDefaultYellow], pages);
    const patchPurple = toEnginePatch(colorlessWithRecordPurple);
    const patchYellow = toEnginePatch(colorlessDefaultYellow);
    const patchStoredOnly = toEnginePatch(colorlessDefaultYellow.annotation);

    expect(patchPurple.color).toBe(COLOR_SPECS[EHighlightColor.Purple].pdfHex);
    expect(patchPurple.color).toBe(bundle.items[0].data.color);
    expect(patchPurple.blendMode).toBe("overlay");

    expect(patchYellow.color).toBe(COLOR_SPECS[EHighlightColor.Yellow].pdfHex);
    expect(patchYellow.color).toBe(bundle.items[1].data.color);
    expect(patchStoredOnly.color).toBe(COLOR_SPECS[EHighlightColor.Yellow].pdfHex);
  });

  it("优先从操作前引擎快照直接构造完整回滚补丁", () => {
    const beforeRecord = dbRecord(1, {
      color: EHighlightColor.Green,
      annotation: storedMarkup({ color: undefined, blendMode: PDF_BLEND_MODE.Screen }),
    });
    const beforeSnapshot = toAnnotationBundle([beforeRecord], pages).items[0].data;

    expect(toEngineRollbackPatch(beforeSnapshot)).toEqual({
      subtype: "highlight",
      color: COLOR_SPECS[EHighlightColor.Green].pdfHex,
      opacity: 1,
      blendMode: "screen",
      contents: "Attention is all you need",
      quadPoints: beforeSnapshot.quadPoints,
    });
  });
});
