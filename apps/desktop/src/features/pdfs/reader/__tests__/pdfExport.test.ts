import { assert, afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { Node, Text, type Descendant } from "slate";
import {
  AbortablePromise,
  createLocalEngine,
  pageTransform,
  PortableImageEncoder,
  type Annotation,
  type LocalEngine,
  type PageImageHandle,
} from "@embedpdf/engine/portable";
import type { RenderCapability } from "@embedpdf/react/render";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import {
  EHighlightColor,
  PDF_ANNOTATION_SUBTYPE,
  type Note,
  type PdfAnnotation,
  type PdfAnnotationType,
  type IArticle,
  type ICreateArticle,
} from "@/types";
import { nativeAnnotationFixture } from "./nativeAnnotationFixture";
import {
  nativeAnnotationKey,
  pdfSourceFingerprint,
  isImportableNativeAnnotation,
  isNativeMarkup,
} from "../nativeAnnotationSource";
import { mergeEngineAnnotation } from "../engineAdapter";
import { filterAnnotations } from "../annotationModel";
import { encryptedPdfFixture, PDF_FIXTURE_PASSWORD } from "./pdfEncryptedFixture";
import { getMarkdown, importFromMarkdown } from "@/utils/markdown";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import { pdfText } from "../../i18n";
import useSettingStore from "@/stores/useSettingStore";
import {
  currentCommandScope,
  getWindowDatabaseConnection,
  rememberDatabaseConnection,
} from "@/services/command-context";
import type { OutlineRow } from "../outline";
import {
  filterExportRecords,
  formatAnnotationsMarkdown,
  layoutMarginStickyRects,
  partitionExportRecords,
  selectPdfExportRecords,
  suggestedExportFileName,
  buildAnnotatedPdfBytes,
  createArticleFromPdfAnnotations,
  isPdfExportScopeActive,
  openPdfExportArticle,
  PdfAreaImageError,
  type ExportMarkdownLabels,
} from "../pdfExport";

const mocks = vi.hoisted(() => ({
  createArticle: vi.fn<(input: ICreateArticle) => Promise<IArticle>>(),
  uploadResource:
    vi.fn<(file: File, signal?: AbortSignal, context?: LibraryFileContext) => Promise<string>>(),
  readLibraryFileContext: vi.fn<() => Promise<LibraryFileContext>>(),
  openEntity: vi.fn<() => Promise<void>>(),
}));
vi.mock("@/commands/article", () => ({ createArticle: mocks.createArticle }));
vi.mock("@/commands/library-storage", () => ({
  readLibraryFileContext: mocks.readLibraryFileContext,
}));
vi.mock("@/hooks/useUploadResource", () => ({ uploadResource: mocks.uploadResource }));
vi.mock("@/services/open-content", () => ({ openEntity: mocks.openEntity }));

const LABELS: ExportMarkdownLabels = {
  titleSuffix: "阅读摘录",
  pageHeading: page => `第 ${page} 页`,
  pageBadge: page => `p.${page}`,
  areaLabel: "区域标注",
  marginLabel: "页边批注",
  colorLabel: color =>
    ({
      [EHighlightColor.Yellow]: "黄色",
      [EHighlightColor.Red]: "红色",
      [EHighlightColor.Green]: "绿色",
      [EHighlightColor.Blue]: "蓝色",
      [EHighlightColor.Purple]: "紫色",
      [EHighlightColor.Pink]: "粉色",
    })[color],
};

function makeNote(text: string): Note[] {
  return [
    {
      id: "note-1",
      note: [{ type: "paragraph", children: [{ type: "formatted", text }] }],
    },
  ];
}

function makeRecord(
  id: number,
  opts: {
    type?: PdfAnnotationType;
    pageIndex: number;
    y: number;
    color?: EHighlightColor;
    quote?: string;
    note?: string;
  }
): PdfAnnotation {
  const type: PdfAnnotationType = opts.type ?? "text-markup";
  const color = opts.color ?? EHighlightColor.Yellow;
  return {
    id,
    pdfId: 1,
    type,
    color,
    notes: opts.note ? makeNote(opts.note) : [],
    createTime: id * 1000,
    updateTime: id * 1000,
    areaData:
      type === "area"
        ? {
            pageIndex: opts.pageIndex,
            rect: { x: 40, y: opts.y, width: 200, height: 24 },
            captureUrl: "",
          }
        : undefined,
    annotation: {
      id: `ann-${id}`,
      type:
        type === "text-markup" ? PDF_ANNOTATION_SUBTYPE.HIGHLIGHT : PDF_ANNOTATION_SUBTYPE.UNKNOWN,
      pageIndex: opts.pageIndex,
      rect: { origin: { x: 40, y: opts.y }, size: { width: 200, height: 24 } },
      custom: opts.quote ? { text: opts.quote } : undefined,
    },
  };
}

const OUTLINE: OutlineRow[] = [
  { key: "1", title: "1 Introduction", page: 1, depth: 0, titleMissing: false },
  { key: "2", title: "3.2 Attention", page: 4, depth: 1, titleMissing: false },
];

describe("pdfExport pure logic", () => {
  it("filters by onlyWithNotes + multi-select colors and partitions cleanly", () => {
    const records = [
      makeRecord(1, { pageIndex: 3, y: 120, color: EHighlightColor.Blue, quote: "Q2" }),
      makeRecord(2, {
        pageIndex: 0,
        y: 80,
        color: EHighlightColor.Yellow,
        quote: "Q1",
        note: "N1",
      }),
      makeRecord(3, {
        type: "area",
        pageIndex: 3,
        y: 200,
        color: EHighlightColor.Purple,
        note: "Eq",
      }),
      makeRecord(4, {
        type: "margin",
        pageIndex: 3,
        y: 260,
        color: EHighlightColor.Red,
        note: "M1",
      }),
    ];

    const filtered = filterExportRecords(records, {
      onlyWithNotes: true,
      colors: new Set([EHighlightColor.Yellow, EHighlightColor.Purple]),
    });
    expect(filtered.map(r => r.id)).toEqual([2, 3]);

    const parts = partitionExportRecords(records);
    expect(parts.markups.map(r => r.id)).toEqual([1, 2]);
    expect(parts.areas.map(r => r.id)).toEqual([3]);
    expect(parts.margins.map(r => r.id)).toEqual([4]);

    const selected = selectPdfExportRecords(records, { markup: true, area: false, margin: true });
    expect(selected.markups).toHaveLength(2);
    expect(selected.areas).toHaveLength(0);
    expect(selected.margins).toHaveLength(1);
  });

  it("formats Markdown by section, embeds area images when provided, and falls back cleanly", () => {
    const records = [
      makeRecord(1, {
        pageIndex: 0,
        y: 60,
        color: EHighlightColor.Yellow,
        quote: "Hello",
        note: "Note A",
      }),
      makeRecord(2, {
        type: "area",
        pageIndex: 3,
        y: 120,
        color: EHighlightColor.Purple,
        note: "Formula",
      }),
      makeRecord(3, {
        type: "margin",
        pageIndex: 3,
        y: 180,
        color: EHighlightColor.Green,
        note: "Side thought",
      }),
    ];

    const mdPlain = formatAnnotationsMarkdown({
      title: "Paper",
      records,
      outline: OUTLINE,
      options: { groupBy: "section", showPage: true, showColor: true },
      labels: LABELS,
    });
    expect(mdPlain).toContain("# Paper — 阅读摘录");
    expect(mdPlain).toContain("## 1 Introduction");
    expect(mdPlain).toContain("> Hello *(p.1 · 黄色)*");
    expect(mdPlain).toContain("Note A");
    expect(
      importFromMarkdown(mdPlain)
        .filter(node => node.type === "header")
        .map(node => Node.string(node))
    ).toContain(OUTLINE[1].title);
    expect(mdPlain).toContain("> [区域标注] *(p.4 · 紫色)*");
    expect(
      importFromMarkdown(mdPlain).some(
        node => node.type === "paragraph" && Node.string(node) === "Side thought"
      )
    ).toBe(true);

    const mdWithImages = formatAnnotationsMarkdown({
      title: "Paper",
      records,
      outline: [],
      options: { groupBy: "section", showPage: true, showColor: false },
      labels: LABELS,
      areaImageUrls: new Map([[2, "local://area-2.png"]]),
    });
    // 无目录时自动退回按页分组，且区域标注嵌入真实图片
    expect(mdWithImages).toContain("## 第 4 页");
    expect(importFromMarkdown(mdWithImages).find(node => node.type === "image")).toMatchObject({
      url: "local://area-2.png",
    });
  });

  it("lays out colliding margin sticky notes near the right edge without overlapping or overflowing", () => {
    const margins = [
      makeRecord(1, { type: "margin", pageIndex: 0, y: 100 }),
      makeRecord(2, { type: "margin", pageIndex: 0, y: 105 }),
      makeRecord(3, { type: "margin", pageIndex: 0, y: 790 }),
    ];
    const rects = layoutMarginStickyRects(margins, { width: 612, height: 792 });
    for (const { rect } of rects) {
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(612);
      expect(rect.y + rect.height).toBeLessThanOrEqual(792);
    }
    for (let i = 1; i < rects.length; i++) {
      expect(rects[i].rect.y).toBeGreaterThanOrEqual(
        rects[i - 1].rect.y + rects[i - 1].rect.height
      );
    }
  });

  it("derives clean export file names", () => {
    expect(suggestedExportFileName("Attention Is All You Need.PDF", "-annotated", "pdf")).toBe(
      "Attention Is All You Need-annotated.pdf"
    );
    expect(suggestedExportFileName("a/b:c?.pdf", "-notes", ".md")).toBe("a_b_c_-notes.md");
    expect(suggestedExportFileName("   ", "-notes", "md")).toBe("document-notes.md");
  });
});

const FLAT_OPTIONS = { groupBy: "flat", showPage: false, showColor: false } as const;

function literalNote(): Descendant[] {
  return [
    {
      type: "paragraph",
      children: [
        { type: "formatted", text: "**字面星号** ![图片语法](image.png) # 标题 <b>HTML</b>" },
      ],
    },
    {
      type: "paragraph",
      children: [
        { type: "formatted", text: "真实粗体 *字面星号*", bold: true },
        { type: "formatted", text: " 与 " },
        { type: "formatted", text: "a`b", code: true },
      ],
    },
    {
      type: "blockquote",
      children: [{ type: "paragraph", children: [{ type: "formatted", text: "- 字面列表" }] }],
    },
    {
      type: "bulleted-list",
      children: [
        {
          type: "list-item",
          children: [
            { type: "paragraph", children: [{ type: "formatted", text: "# 列表内的字面标题" }] },
          ],
        },
      ],
    },
    {
      type: "code-block",
      language: "JavaScript",
      uuid: "note-code",
      children: [
        {
          type: "code-step",
          code: "const literal = `**code**`;\n// ```",
          children: [{ type: "formatted", text: "" }],
        },
      ],
    },
  ];
}

function markdownFor(
  records: PdfAnnotation[],
  extra: Partial<Parameters<typeof formatAnnotationsMarkdown>[0]> = {}
) {
  return formatAnnotationsMarkdown({
    title: "PDF",
    records,
    outline: [],
    options: FLAT_OPTIONS,
    labels: LABELS,
    ...extra,
  });
}

describe("标注导出的格式与筛选契约", () => {
  it("手写富文本笔记导出 Markdown 后保留字面语法、真实标记与代码内容", () => {
    const original = literalNote();
    const record = makeRecord(1, { type: "margin", pageIndex: 0, y: 0 });
    record.notes = [{ id: "note", note: original }];
    const restored = importFromMarkdown(markdownFor([record])).slice(2);
    expect(restored.map(node => node.type)).toEqual(original.map(node => node.type));
    expect(Node.string(restored[0])).toBe(Node.string(original[0]));
    expect(restored[1]).toMatchObject({
      children: [
        { text: "真实粗体 *字面星号*", bold: true },
        { text: " 与 " },
        { text: "a`b", code: true },
      ],
    });
    expect(restored[2]).toEqual(original[2]);
    expect(restored[3]).toEqual(original[3]);
    expect(restored[4]).toMatchObject({
      children: [{ code: "const literal = `**code**`;\n// ```" }],
    });
    expect(record.notes[0].note).toEqual(original);
  });

  it.each([
    { text: " literal ", bold: true },
    { text: " a`b ", code: true },
    { text: "line one\n\n# literal heading" },
  ])("手写文本的空白与标记经 Markdown 往返保留：%j", leaf => {
    const original: Descendant[] = [
      { type: "paragraph", children: [{ type: "formatted", ...leaf }] },
    ];
    const record = makeRecord(1, { type: "margin", pageIndex: 0, y: 0 });
    record.notes = [{ id: "note", note: original }];
    const restored = importFromMarkdown(markdownFor([record])).slice(2);
    expect(restored).toEqual(original);
  });

  it("空文本的格式标记不会导出为分隔线或可见符号", () => {
    const record = makeRecord(1, { type: "margin", pageIndex: 0, y: 0 });
    record.notes = [
      {
        id: "note",
        note: [
          { type: "paragraph", children: [{ type: "formatted", text: "", bold: true }] },
          { type: "paragraph", children: [{ type: "formatted", text: "", code: true }] },
          { type: "paragraph", children: [{ type: "formatted", text: "正文" }] },
        ],
      },
    ];
    expect(importFromMarkdown(markdownFor([record])).slice(2)).toEqual([
      { type: "paragraph", children: [{ type: "formatted", text: "正文" }] },
    ]);
  });

  it.each(["notes", EHighlightColor.Yellow, EHighlightColor.Blue] as const)(
    "继承 %s 筛选时与左面板选择相同记录",
    filter => {
      const records = [
        makeRecord(1, { pageIndex: 0, y: 10, color: EHighlightColor.Yellow, note: "有笔记" }),
        makeRecord(2, { pageIndex: 0, y: 20, color: EHighlightColor.Blue }),
        makeRecord(3, { type: "margin", pageIndex: 0, y: 30, note: "默认黄色的页边批注" }),
      ];
      const actual = filterExportRecords(records, {
        onlyWithNotes: filter === "notes",
        colors: new Set(filter === "notes" ? [] : [filter]),
      });
      expect(actual.map(record => record.id)).toEqual(
        filterAnnotations(records, filter).map(record => record.id)
      );
    }
  );

  it.each([
    "> 引用",
    "- 列表",
    "# 标题",
    "```js\nlet x = 1\n```",
    "**第一段**\n\n第二段\n\n> 引用\n\n- 列表",
  ])("页边笔记的块结构经 Markdown 往返保留：%s", source => {
    const original = importFromMarkdown(source);
    const record = makeRecord(1, { type: "margin", pageIndex: 0, y: 0 });
    record.notes = [{ id: "note", note: original }];
    const restored = importFromMarkdown(markdownFor([record]));
    // 前两块是导出标题与页边标签，之后的笔记应保持独立的块语义。
    expect(getMarkdown(restored.slice(2))).toBe(getMarkdown(original));
  });

  it("摘录中的 Markdown、HTML 和指令语法保持纯文本", () => {
    const quote =
      "![图](https://example.com/a.png) **粗体** # 标题 <b>HTML</b> :tau-node[x]{type=image}";
    const record = makeRecord(1, { pageIndex: 0, y: 0, quote });
    const restored = importFromMarkdown(markdownFor([record]));
    expect(restored[1].type).toBe("blockquote");
    expect(Node.string(restored[1])).toBe(quote);
    // GFM 可以自动链接 URL，但不能把原文中的语法变成图片、标题或富文本标记。
    for (const [node] of Node.descendants(restored[1])) {
      if (Text.isText(node)) {
        expect(node.bold ?? false).toBe(false);
        expect(node.italic ?? false).toBe(false);
        expect(node.code ?? false).toBe(false);
      } else {
        expect(["paragraph", "link"]).toContain(node.type);
      }
    }
  });

  it.each([
    [
      String.raw`C:\Users\读者\Tau Library\resources\截图 (1).png`,
      "C:/Users/读者/Tau Library/resources/截图 (1).png",
    ],
    [
      "/Users/读者/Tau Library/resources/截图 (1).png",
      "/Users/读者/Tau Library/resources/截图 (1).png",
    ],
    [String.raw`~\.editor\resources\截图.png`, "~/.editor/resources/截图.png"],
  ])("截图地址 %s 经 Markdown 导入后仍为图片节点", (url, expected) => {
    const record = makeRecord(1, { type: "area", pageIndex: 0, y: 0 });
    const restored = importFromMarkdown(
      markdownFor([record], { areaImageUrls: new Map([[record.id, url]]) })
    );
    expect(restored.find(node => node.type === "image")).toMatchObject({ url: expected });
  });

  it("同名章节保持独立身份与阅读顺序", () => {
    const outline: OutlineRow[] = [
      { key: "a", title: "练习", page: 1, depth: 0, titleMissing: false },
      { key: "b", title: "正文", page: 2, depth: 0, titleMissing: false },
      { key: "c", title: "练习", page: 4, depth: 0, titleMissing: false },
    ];
    const records = [0, 1, 3].map((pageIndex, id) =>
      makeRecord(id, { pageIndex, y: 0, quote: `原文${id}` })
    );
    const restored = importFromMarkdown(
      markdownFor(records, { outline, options: { ...FLAT_OPTIONS, groupBy: "section" } })
    );
    expect(
      restored
        .filter(node => node.type === "header" && node.level === 2)
        .map(node => Node.string(node))
    ).toEqual(outline.map(row => row.title));
    expect(
      restored.filter(node => node.type === "blockquote").map(node => Node.string(node))
    ).toEqual(records.map(record => record.annotation.custom?.text));
  });

  it.each([0, 90, 180, 270] as const)(
    "旋转 %s 度、页底密集及微小页面的便签均在显示右侧且互不重叠",
    rotation => {
      for (const pageSize of [
        { width: 612, height: 792 },
        { width: 15, height: 12 },
      ]) {
        const margins = Array.from({ length: 40 }, (_, id) =>
          makeRecord(id, { type: "margin", pageIndex: 0, y: 790 + id })
        );
        const rects = layoutMarginStickyRects(margins, pageSize, rotation);
        const transform = pageTransform({ size: pageSize }, { rotation });
        const displayed = rects.map(({ rect }) => transform.pageToPixels(rect));
        expect(rects.map(item => item.record.id).sort((a, b) => a - b)).toEqual(
          margins.map(record => record.id)
        );
        for (const { rect } of rects) {
          expect(rect.width).toBeGreaterThan(0);
          expect(rect.height).toBeGreaterThan(0);
          expect(rect.x).toBeGreaterThanOrEqual(-1e-8);
          expect(rect.y).toBeGreaterThanOrEqual(-1e-8);
          expect(rect.x + rect.width).toBeLessThanOrEqual(pageSize.width + 1e-8);
          expect(rect.y + rect.height).toBeLessThanOrEqual(pageSize.height + 1e-8);
        }
        for (const rect of displayed)
          expect(rect.x + rect.width / 2).toBeGreaterThan(transform.width / 2);
        for (let i = 1; i < displayed.length; i++) {
          expect(displayed[i].y + 1e-8).toBeGreaterThanOrEqual(
            displayed[i - 1].y + displayed[i - 1].height
          );
        }
      }
    }
  );
});

let engine: LocalEngine;
beforeAll(() => {
  vi.stubGlobal("crypto", webcrypto);
  // jsdom 的 Blob 缺少 stream，真实 PNG 编码和上传文件改用 Node 的 Web API。
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("File", NodeFile);
  engine = createLocalEngine({
    runtime: { prefer: "wasm" },
    imageEncoder: new PortableImageEncoder(),
  });
});
afterAll(async () => {
  await engine.destroy();
  vi.unstubAllGlobals();
});

function pdfFixture(rotation = 90) {
  return new TextEncoder().encode(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Count 2/Kids[3 0 R 4 0 R]>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj
4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 300]/Rotate ${rotation}>>endobj
trailer<</Root 1 0 R>>
%%EOF`);
}

async function annotationsIn(bytes: Uint8Array) {
  const doc = await engine.open({ kind: "bytes", bytes });
  try {
    return (await doc.annotations.list()).annotations;
  } finally {
    await doc.close();
  }
}

const INCLUDE_ALL = { markup: true, area: true, margin: true };

describe("离屏 PDF 写入契约", () => {
  it("导入的无 NM 标注导出时更新原对象，重复导出不叠加方框或便签", async () => {
    const bytes = new TextEncoder().encode(
      new TextDecoder()
        .decode(nativeAnnotationFixture())
        .replace(
          "/Rect[40 738 120 756]/QuadPoints[40 756 120 756 40 738 120 738]",
          "/Rect[38 718 120 756]/QuadPoints[40 756 120 736 38 738 118 718]"
        )
    );
    const originals = await annotationsIn(bytes);
    const fingerprint = await pdfSourceFingerprint(bytes);
    const records: PdfAnnotation[] = originals
      .filter(isImportableNativeAnnotation)
      .map((ann, index) => {
        const key = nativeAnnotationKey(ann, 0, fingerprint);
        const annotation = isNativeMarkup(ann)
          ? mergeEngineAnnotation(null, { ...ann, nm: key }, 0, "hello world")
          : {
              id: key,
              type: 0,
              pageIndex: 0,
              rect: {
                origin: { x: ann.rect.x, y: ann.rect.y },
                size: { width: ann.rect.width, height: ann.rect.height },
              },
            };
        annotation.nativeSourceKey = key;
        return {
          id: index + 1,
          pdfId: 1,
          createTime: 1,
          updateTime: 1,
          annotation,
          color: EHighlightColor.Yellow,
          notes: [],
          type:
            ann.subtype === "square" ? "area" : ann.subtype === "text" ? "margin" : "text-markup",
          ...(ann.subtype === "square"
            ? { areaData: { pageIndex: 0, rect: ann.rect, captureUrl: "~/.editor/area.png" } }
            : {}),
        };
      });
    const once = await buildAnnotatedPdfBytes({
      engine,
      fileBytes: bytes,
      records,
      include: INCLUDE_ALL,
    });
    const twice = await buildAnnotatedPdfBytes({
      engine,
      fileBytes: once,
      records,
      include: INCLUDE_ALL,
    });
    expect((await annotationsIn(once)).map(a => a.subtype).sort()).toEqual([
      "highlight",
      "square",
      "text",
    ]);
    expect((await annotationsIn(twice)).map(a => a.nm).sort()).toEqual(
      records.map(r => r.annotation.id).sort()
    );
    expect((await annotationsIn(bytes)).every(a => a.nm === null)).toBe(true);
    expect((await annotationsIn(twice)).find(isNativeMarkup)?.quadPoints).toEqual([
      {
        upperLeft: { x: 40, y: 36 },
        upperRight: { x: 120, y: 56 },
        lowerLeft: { x: 38, y: 54 },
        lowerRight: { x: 118, y: 74 },
      },
    ]);
  });

  it("跨页同名 NM 导出各自更新原对象并保留外部身份", async () => {
    const doc = await engine.open({ kind: "bytes", bytes: pdfFixture(0) });
    let bytes: Uint8Array;
    try {
      const { pages } = await doc.pages.list();
      for (const page of pages) {
        await doc.page(page.ref).annotations.create({
          subtype: "highlight",
          nm: "shared",
          quadPoints: [
            {
              upperLeft: { x: 40, y: 36 },
              upperRight: { x: 120, y: 36 },
              lowerLeft: { x: 40, y: 54 },
              lowerRight: { x: 120, y: 54 },
            },
          ],
          contents: `Page ${page.index + 1}`,
          color: "#ffff00",
        });
      }
      bytes = await doc.download({ mode: "rewrite" });
    } finally {
      await doc.close();
    }
    const source = await engine.open({ kind: "bytes", bytes });
    let records: PdfAnnotation[];
    try {
      const pages = (await source.pages.list()).pages;
      const pageIndices = new Map(pages.map(page => [page.ref.objectNumber, page.index]));
      const fingerprint = await pdfSourceFingerprint(bytes);
      records = (await source.annotations.list()).annotations.filter(isNativeMarkup).map(ann => {
        const pageIndex = pageIndices.get(ann.page.objectNumber);
        assert(pageIndex !== undefined);
        const key = nativeAnnotationKey(ann, pageIndex, fingerprint);
        return {
          id: pageIndex + 1,
          pdfId: 1,
          createTime: 1,
          updateTime: 1,
          notes: [],
          annotation: {
            ...mergeEngineAnnotation(
              null,
              { ...ann, nm: key, subtype: pageIndex ? "strikeout" : "squiggly" },
              pageIndex
            ),
            nativeSourceKey: key,
            nativeSourceNm: ann.nm,
          },
        };
      });
    } finally {
      await source.close();
    }
    const output = await buildAnnotatedPdfBytes({
      engine,
      fileBytes: bytes,
      records,
      include: INCLUDE_ALL,
    });
    const rewritten = await buildAnnotatedPdfBytes({
      engine,
      fileBytes: output,
      records,
      include: INCLUDE_ALL,
    });
    const result = (await annotationsIn(rewritten)).filter(isNativeMarkup);
    expect(result.map(ann => ann.nm)).toEqual(["shared", "shared"]);
    expect(result.map(ann => ann.subtype)).toEqual(["squiggly", "strikeout"]);
    expect(result.map(ann => ann.contents)).toEqual(["Page 1", "Page 2"]);
  });

  it("会话密码可导出加密 PDF 的标注且不改写原始文档", async () => {
    const bytes = encryptedPdfFixture();
    const original = bytes.slice();
    const record = makeRecord(1, { pageIndex: 0, y: 40, note: "encrypted annotation" });
    const output = await buildAnnotatedPdfBytes({
      engine,
      fileBytes: bytes,
      password: PDF_FIXTURE_PASSWORD,
      records: [record],
      include: INCLUDE_ALL,
    });
    const exported = await engine.open(
      { kind: "bytes", bytes: output },
      { password: PDF_FIXTURE_PASSWORD }
    );
    const source = await engine.open(
      { kind: "bytes", bytes: bytes.slice() },
      { password: PDF_FIXTURE_PASSWORD }
    );
    try {
      const annotations = (await exported.annotations.list()).annotations;
      expect(
        annotations.some(
          ann => ann.nm === record.annotation.id && ann.contents === "encrypted annotation"
        )
      ).toBe(true);
      expect((await source.annotations.list()).annotations).toEqual([]);
      expect(bytes).toEqual(original);
    } finally {
      await exported.close();
      await source.close();
    }
  });

  it("同页同名注释更新、异类型冲突保留原注释、跨页同名互不干扰且重复导出不增殖", async () => {
    const source = await engine.open({ kind: "bytes", bytes: pdfFixture() });
    let bytes: Uint8Array;
    try {
      const { pages } = await source.pages.list();
      const quadPoints = [
        {
          upperLeft: { x: 40, y: 100 },
          upperRight: { x: 240, y: 100 },
          lowerLeft: { x: 40, y: 124 },
          lowerRight: { x: 240, y: 124 },
        },
      ];
      for (const [index, page] of pages.entries()) {
        await source.page(page.ref).annotations.create({
          subtype: "highlight",
          quadPoints,
          nm: "ann-1",
          contents: `原始批注${index}`,
        });
      }
      for (const id of [2, 4, 6])
        await source.page(pages[0].ref).annotations.create({
          subtype: "square",
          box: { x: 10, y: 10, width: 30, height: 30 },
          nm: `ann-${id}`,
          contents: `原始方框${id}`,
        });
      for (const id of [3, 5])
        await source.page(pages[0].ref).annotations.create({
          subtype: "text",
          rect: { x: 10, y: 50, width: 20, height: 20 },
          nm: `ann-${id}`,
          contents: `原始便签${id}`,
        });
      bytes = await source.download({ mode: "rewrite" });
    } finally {
      await source.close();
    }
    const original = await annotationsIn(bytes);
    const originalBytes = bytes.slice();
    const records = ["text-markup", "area", "margin", "text-markup", "area", "margin"].map(
      (type, i) =>
        makeRecord(i + 1, {
          type: type as PdfAnnotationType,
          pageIndex: 0,
          y: 120,
          note: `新批注${i + 1}`,
        })
    );
    records[0].annotation.type = PDF_ANNOTATION_SUBTYPE.UNDERLINE;
    const output = await buildAnnotatedPdfBytes({
      engine,
      fileBytes: bytes,
      records,
      include: INCLUDE_ALL,
    });
    const annotations = await annotationsIn(output);
    expect(bytes).toEqual(originalBytes);
    expect((await annotationsIn(bytes)).map(a => a.contents)).toEqual(
      original.map(a => a.contents)
    );
    expect(annotations.find(a => a.nm === "ann-1" && a.page.objectNumber === 3)).toMatchObject({
      subtype: "underline",
      contents: "新批注1",
    });
    expect(annotations.find(a => a.nm === "ann-1" && a.page.objectNumber === 4)?.contents).toBe(
      "原始批注1"
    );
    for (const id of [2, 3]) {
      expect(annotations.filter(a => a.nm === `ann-${id}`)).toHaveLength(1);
      expect(annotations.find(a => a.nm === `ann-${id}`)?.contents).toBe(`新批注${id}`);
    }
    for (const id of [4, 5, 6]) {
      expect(annotations.find(a => a.nm === `ann-${id}`)?.contents).toBe(
        id === 5 ? `原始便签${id}` : `原始方框${id}`
      );
      expect(annotations.some(a => a.contents === `新批注${id}`)).toBe(true);
    }
    const repeated = await annotationsIn(
      await buildAnnotatedPdfBytes({ engine, fileBytes: output, records, include: INCLUDE_ALL })
    );
    const semantic = (items: Annotation[]) =>
      items.map(({ page, nm, subtype, contents, rect }) => ({ page, nm, subtype, contents, rect }));
    expect(semantic(repeated)).toEqual(semantic(annotations));
    records[3].annotation.type = PDF_ANNOTATION_SUBTYPE.UNDERLINE;
    const restyled = await annotationsIn(
      await buildAnnotatedPdfBytes({ engine, fileBytes: output, records, include: INCLUDE_ALL })
    );
    expect(restyled.filter(a => a.contents === "新批注4")).toHaveLength(1);
    expect(restyled.find(a => a.contents === "新批注4")?.subtype).toBe("underline");
  });

  it("写入失败后关闭离屏文档，空选择仍保留原文件中的注释", async () => {
    const source = await engine.open({ kind: "bytes", bytes: pdfFixture() });
    const { pages } = await source.pages.list();
    await source.page(pages[0].ref).annotations.create({
      subtype: "text",
      rect: { x: 10, y: 10, width: 20, height: 20 },
      contents: "原内嵌注释",
    });
    const bytes = await source.download({ mode: "rewrite" });
    await source.close();
    const originalOpen = engine.open.bind(engine);
    const closeSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const openSpy = vi.spyOn(engine, "open").mockImplementation((...args) => {
      const pending = originalOpen(...args);
      void pending.then(doc => {
        closeSpies.push(vi.spyOn(doc, "close"));
      });
      return pending;
    });
    try {
      const invalid = makeRecord(1, { type: "area", pageIndex: 0, y: 10 });
      if (!invalid.areaData) throw new Error("区域夹具缺少数据");
      invalid.areaData.rect.width = Number.NaN;
      await expect(
        buildAnnotatedPdfBytes({
          engine,
          fileBytes: bytes,
          records: [invalid],
          include: INCLUDE_ALL,
        })
      ).rejects.toThrow();
      expect(closeSpies).toHaveLength(1);
      expect(closeSpies[0]).toHaveBeenCalledOnce();
    } finally {
      openSpy.mockRestore();
    }
    const copy = await buildAnnotatedPdfBytes({
      engine,
      fileBytes: bytes,
      records: [],
      include: INCLUDE_ALL,
    });
    expect(copy).not.toBe(bytes);
    expect((await annotationsIn(copy)).map(a => a.contents)).toContain("原内嵌注释");
  });
});

const FILE_CONTEXT: LibraryFileContext = {
  databaseName: "pdf-source",
  connectionId: "pdf-connection",
  locationId: "pdf-location",
  directory: "/library",
  home: "/home",
};

function activateLibrary(
  databaseName = FILE_CONTEXT.databaseName,
  connectionId = FILE_CONTEXT.connectionId
) {
  const { setting } = useSettingStore.getState();
  useSettingStore.setState({
    setting: { ...setting, database: { ...setting.database, active: databaseName } },
  });
  rememberDatabaseConnection({ databaseName, connectionId });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function imageResult(): PageImageHandle {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  return {
    width: 1,
    height: 1,
    format: "png",
    mimeType: "image/png",
    source: { kind: "bytes", bytes },
    blob: () => AbortablePromise.resolveValue(new Blob([bytes], { type: "image/png" })),
    objectUrl: () => {
      throw new Error("此流程不创建 object URL");
    },
  };
}

function articleInput(
  renderPage: RenderCapability["renderPage"],
  signal?: AbortSignal
): Parameters<typeof createArticleFromPdfAnnotations>[0] {
  return {
    title: "PDF",
    records: [makeRecord(1, { type: "area", pageIndex: 0, y: 0 })],
    outline: [],
    options: FLAT_OPTIONS,
    labels: LABELS,
    render: { renderPage },
    pages: [{ index: 0, ref: { kind: "objectNumber" as const, objectNumber: 3 }, rotation: 0 }],
    scope: { ...getWindowDatabaseConnection(), signal },
  };
}

describe("生成文章的资料库与取消契约", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    activateLibrary();
    mocks.readLibraryFileContext.mockResolvedValue(FILE_CONTEXT);
    mocks.uploadResource.mockResolvedValue("~/.editor/resources/capture.png");
    mocks.createArticle.mockImplementation(async article => ({
      ...article,
      id: 42,
      contentId: 12,
      create_time: 1,
      update_time: 1,
    }));
    mocks.openEntity.mockResolvedValue();
  });

  it("生成文章直接保留原笔记的字面文本、节点格式及元数据", async () => {
    const input = articleInput(vi.fn<RenderCapability["renderPage"]>());
    const original = literalNote();
    const record = makeRecord(1, { type: "margin", pageIndex: 0, y: 0 });
    record.notes = [{ id: "note", note: original }];
    input.records = [record];
    const article = await createArticleFromPdfAnnotations(input);
    expect(article.content.slice(2)).toEqual(original);
    expect(article.content[2]).not.toBe(original[0]);
    expect(record.notes[0].note).toEqual(original);
  });

  it.each([0, 90, 180, 270] as const)(
    "原生旋转 %s 度的区域兜底截图上传正确方向的 PNG",
    async rotation => {
      const doc = await engine.open({ kind: "bytes", bytes: pdfFixture(rotation) });
      try {
        const { pages } = await doc.pages.list();
        const renderPage = vi
          .fn<RenderCapability["renderPage"]>()
          .mockImplementation(async (page, options = {}) => {
            if (typeof page === "number") throw new Error("截图应按页面身份寻址");
            const image = await doc.page(page).render.image({
              viewport: { kind: "scale", scale: options.scale ?? 1 },
              target: options.rect ? { kind: "rect", rect: options.rect } : undefined,
              rotation: options.rotation,
              format: "png",
            });
            return image;
          });
        const input = articleInput(renderPage);
        const record = makeRecord(1, { type: "area", pageIndex: 1, y: 20 });
        if (!record.areaData) throw new Error("区域夹具缺少数据");
        record.areaData.rect = { x: 10, y: 20, width: 80, height: 40 };
        input.records = [record];
        input.pages = pages;
        await createArticleFromPdfAnnotations(input);
        expect(renderPage.mock.calls[0][1]?.rotation).toBe(rotation);
        const uploaded = mocks.uploadResource.mock.calls[0][0];
        const view = new DataView(await uploaded.arrayBuffer());
        const expected =
          rotation === 90 || rotation === 270
            ? { width: 80, height: 160 }
            : { width: 160, height: 80 };
        expect({ width: view.getUint32(16), height: view.getUint32(20) }).toEqual(expected);
        expect(mocks.uploadResource.mock.calls[0][0].type).toBe("image/png");
      } finally {
        await doc.close();
      }
    }
  );

  it("截图期间热切换语言仍使用同一份导出文案快照", async () => {
    const previousLocale = desktopLocaleSource.getSnapshot();
    desktopLocaleSource.setLocale("zh-CN");
    try {
      const gate = deferred<PageImageHandle>();
      const renderPage = vi.fn<RenderCapability["renderPage"]>().mockReturnValue(gate.promise);
      const input = articleInput(renderPage);
      const expected = {
        suffix: pdfText("export.notesTitleSuffix"),
        page: pdfText("page.number", { page: "1" }),
        area: pdfText("export.areaPlaceholder"),
        margin: pdfText("note.margin"),
        color: pdfText("color.yellow"),
      };
      input.labels = {
        titleSuffix: expected.suffix,
        areaLabel: expected.area,
        marginLabel: expected.margin,
        pageHeading: page => pdfText("page.number", { page: String(page) }),
        pageBadge: page => `p.${page}`,
        colorLabel: color => pdfText(`color.${color}`),
      };
      input.options = { groupBy: "page", showPage: true, showColor: true };
      input.records = [
        ...input.records,
        makeRecord(2, { type: "margin", pageIndex: 0, y: 30, note: "笔记" }),
      ];
      const pending = createArticleFromPdfAnnotations(input);
      await vi.waitFor(() => expect(renderPage).toHaveBeenCalled());
      desktopLocaleSource.setLocale("en-US");
      gate.resolve(imageResult());
      const article = await pending;
      expect(article.title).toContain(expected.suffix);
      expect(
        article.content.find(node => node.type === "header" && node.level === 2)
      ).toMatchObject({ children: [{ text: expected.page }] });
      expect(article.content.find(node => node.type === "image")).toMatchObject({
        alt: `${expected.area} (p.1)`,
      });
      const text = article.content.map(node => Node.string(node)).join("\n");
      expect(text).toContain(expected.margin);
      expect(text).toContain(expected.color);
    } finally {
      desktopLocaleSource.setLocale(previousLocale);
    }
  });

  it.each(["切库", "重连", "卸载"] as const)("截图期间%s 后不会上传或创建文章", async action => {
    const gate = deferred<PageImageHandle>();
    const renderPage = vi.fn<RenderCapability["renderPage"]>().mockReturnValue(gate.promise);
    const controller = new AbortController();
    const pending = createArticleFromPdfAnnotations(articleInput(renderPage, controller.signal));
    const rejected = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(renderPage).toHaveBeenCalled());
    if (action === "卸载") controller.abort();
    else activateLibrary(action === "切库" ? "other" : FILE_CONTEXT.databaseName, "new-connection");
    gate.resolve(imageResult());
    await rejected;
    expect(mocks.uploadResource).not.toHaveBeenCalled();
    expect(mocks.createArticle).not.toHaveBeenCalled();
  });

  it("图片与文章提交绑定来源库，旧 toast 在切库或重连后不能打开同 ID 文章", async () => {
    const scopes: unknown[] = [];
    mocks.createArticle.mockImplementation(async article => {
      scopes.push(currentCommandScope());
      return { ...article, id: 42, contentId: 12, create_time: 1, update_time: 1 };
    });
    const renderPage = vi.fn<RenderCapability["renderPage"]>().mockResolvedValue(imageResult());
    const input = articleInput(renderPage);
    const article = await createArticleFromPdfAnnotations(input);
    expect(article.content.find(node => node.type === "image")).toMatchObject({
      url: "~/.editor/resources/capture.png",
    });
    expect(scopes).toEqual([
      expect.objectContaining({
        databaseName: FILE_CONTEXT.databaseName,
        connectionId: FILE_CONTEXT.connectionId,
      }),
    ]);
    expect(mocks.uploadResource.mock.calls[0][2]).toEqual(FILE_CONTEXT);
    await openPdfExportArticle(input.scope, article.id);
    mocks.openEntity.mockClear();
    activateLibrary(FILE_CONTEXT.databaseName, "reconnected");
    expect(isPdfExportScopeActive(input.scope)).toBe(false);
    await expect(openPdfExportArticle(input.scope, article.id)).rejects.toThrow();
    activateLibrary("other", "other-connection");
    await expect(openPdfExportArticle(input.scope, article.id)).rejects.toThrow();
    expect(mocks.openEntity).not.toHaveBeenCalled();
  });

  it.each(["渲染", "上传"])("区域%s 失败时不创建只有占位符的文章", async boundary => {
    const renderPage = vi.fn<RenderCapability["renderPage"]>().mockResolvedValue(imageResult());
    if (boundary === "渲染") renderPage.mockRejectedValue(new Error("render failed"));
    else mocks.uploadResource.mockRejectedValue(new Error("upload failed"));
    await expect(createArticleFromPdfAnnotations(articleInput(renderPage))).rejects.toBeInstanceOf(
      PdfAreaImageError
    );
    expect(mocks.createArticle).not.toHaveBeenCalled();
  });

  it("复用已有本地截图，取消后不能通过旧打开动作导航", async () => {
    const renderPage = vi.fn<RenderCapability["renderPage"]>();
    const controller = new AbortController();
    const input = articleInput(renderPage, controller.signal);
    const area = input.records[0].areaData;
    if (!area) throw new Error("区域夹具缺少数据");
    area.captureUrl = "/library/Tau Images/capture (1).png";
    const article = await createArticleFromPdfAnnotations(input);
    expect(article.content.find(node => node.type === "image")).toMatchObject({
      url: area.captureUrl,
    });
    expect(renderPage).not.toHaveBeenCalled();
    expect(mocks.uploadResource).not.toHaveBeenCalled();
    controller.abort();
    await expect(openPdfExportArticle(input.scope, article.id)).rejects.toThrow();
    expect(mocks.openEntity).not.toHaveBeenCalled();
  });
});
