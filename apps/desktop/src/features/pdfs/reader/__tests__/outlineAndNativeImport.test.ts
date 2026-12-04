import { describe, expect, it } from "vitest";
import type { Annotation } from "@embedpdf/engine";
import {
  EHighlightColor,
  PDF_ANNOTATION_SUBTYPE,
  type PdfAnnotation,
  type PdfOutlineNode,
} from "@/types";
import {
  collapsibleOutlineKeys,
  filterOutlineRows,
  outlineRowsFromIndexed,
  type OutlineRow,
} from "../outline";
import {
  findImportableNativeAnnotations,
  nativeAnnotationKey,
  nativeAnnotationSourceKeys,
  matchesNativeSource,
  plainTextToNotes,
} from "../nativeAnnotationSource";

const SAMPLE_OUTLINE: OutlineRow[] = [
  { key: "1", title: "1 Introduction", page: 1, depth: 0, titleMissing: false },
  { key: "3", title: "3 Architecture", page: 3, depth: 0, titleMissing: false },
  { key: "3.1", title: "3.1 Encoder", page: 3, depth: 1, titleMissing: false },
  { key: "3.2", title: "3.2 Attention", page: 4, depth: 1, titleMissing: false },
  { key: "3.2.1", title: "3.2.1 Scaled Dot-Product", page: 4, depth: 2, titleMissing: false },
  { key: "4", title: "4 Results", page: 6, depth: 0, titleMissing: false },
];

describe("outline tree folding, search, and indexed fallback", () => {
  it("hides descendants of collapsed parents and reveals ancestors on search", () => {
    expect(collapsibleOutlineKeys(SAMPLE_OUTLINE)).toEqual(["3", "3.2"]);

    const collapsed = new Set(["3"]);
    const folded = filterOutlineRows(SAMPLE_OUTLINE, "", collapsed);
    expect(folded.map(r => r.row.key)).toEqual(["1", "3", "4"]);
    expect(folded[1].hasChildren).toBe(true);
    expect(folded[1].isCollapsed).toBe(true);

    // 搜索命中最深层时，必须保留其祖先链路且不受折叠状态隐藏
    const searched = filterOutlineRows(SAMPLE_OUTLINE, "scaled", collapsed);
    expect(searched.map(r => r.row.key)).toEqual(["3", "3.2", "3.2.1"]);
    expect(searched.every(r => !r.isCollapsed)).toBe(true);
  });

  it("converts backend indexed PdfOutlineNode tree into OutlineRow[]", () => {
    const nodes: PdfOutlineNode[] = [
      {
        id: "s1",
        title: "Chapter 1",
        pageNumber: 1,
        orderIndex: 0,
        children: [
          { id: "s1-1", title: "Section 1.1", pageNumber: 2, orderIndex: 1, children: [] },
        ],
      },
    ];
    const rows = outlineRowsFromIndexed(nodes);
    expect(rows).toEqual([
      { key: "idx-s1", title: "Chapter 1", titleMissing: false, page: 1, depth: 0 },
      { key: "idx-s1-1", title: "Section 1.1", titleMissing: false, page: 2, depth: 1 },
    ]);
  });
});

describe("native PDF annotation import detection", () => {
  const pageRef = { kind: "objectNumber" as const, objectNumber: 10 };
  const pageMap = new Map([[10, 0]]);

  const makeEngineAnn = (overrides: Record<string, unknown>) =>
    ({
      page: pageRef,
      ref: { kind: "objectNumber", page: pageRef, objectNumber: 99 },
      rect: { x: 10, y: 20, width: 100, height: 14 },
      color: "#fde58b",
      nm: null,
      contents: null,
      ...overrides,
    }) as unknown as Annotation;

  it("detects unimported native markups/squares/notes and deduplicates already-imported ids", () => {
    const hlWithNm = makeEngineAnn({ subtype: "highlight", nm: "ext-1" });
    const hlNoNm = makeEngineAnn({
      subtype: "underline",
      nm: null,
      rect: { x: 12, y: 40, width: 80, height: 12 },
    });
    const emptyText = makeEngineAnn({ subtype: "text", contents: "   " });
    const stickyNote = makeEngineAnn({
      subtype: "text",
      nm: "note-1",
      contents: "Reviewer comment",
    });
    const linkAnn = makeEngineAnn({ subtype: "link" });

    const existingRecord: PdfAnnotation = {
      id: 1,
      pdfId: 1,
      createTime: 0,
      updateTime: 0,
      color: EHighlightColor.Yellow,
      notes: [],
      annotation: {
        id: "ext-1",
        type: PDF_ANNOTATION_SUBTYPE.HIGHLIGHT,
        pageIndex: 0,
        rect: { origin: { x: 10, y: 20 }, size: { width: 100, height: 14 } },
      },
    };

    const candidates = findImportableNativeAnnotations(
      [hlWithNm, hlNoNm, emptyText, stickyNote, linkAnn],
      [existingRecord],
      pageMap,
      "source-file"
    );

    expect(candidates.map(c => c.annotation.subtype)).toEqual(["underline", "text"]);
    expect(candidates[0].key).toBe(nativeAnnotationKey(hlNoNm as never, 0, "source-file"));
    expect(candidates[1].key).toBe(nativeAnnotationKey(stickyNote as never, 0, "source-file"));
  });

  it("重新打开导出文件后，带内部 ID 的原生方框仍属于既有区域副本", () => {
    const source = makeEngineAnn({ subtype: "square" });
    const key = nativeAnnotationKey(source as never, 0, "original-file");
    const record: PdfAnnotation = {
      id: 1,
      pdfId: 1,
      createTime: 1,
      updateTime: 1,
      notes: [],
      type: "area",
      annotation: {
        id: key,
        nativeSourceKey: key,
        nativeSourceNm: null,
        type: 0,
        pageIndex: 0,
        rect: { origin: { x: 10, y: 20 }, size: { width: 100, height: 14 } },
      },
    };
    const exported = makeEngineAnn({ subtype: "square", nm: key });
    expect(matchesNativeSource(exported, record, 0, "exported-file")).toBe(true);
    expect(findImportableNativeAnnotations([exported], [record], pageMap, "exported-file")).toEqual(
      []
    );
    const suppressed = new Set(nativeAnnotationSourceKeys(record.annotation));
    expect(suppressed.has(nativeAnnotationKey(exported as never, 0, "exported-file"))).toBe(true);
    expect(matchesNativeSource(exported, record, 1, "exported-file")).toBe(false);
  });

  it("converts multi-line plain PDF /Contents to Slate notes", () => {
    const notes = plainTextToNotes("Line 1\r\nLine 2", "test");
    expect(notes).toHaveLength(1);
    expect(notes[0].note).toHaveLength(2);
    expect(plainTextToNotes("   ")).toEqual([]);
  });
});
