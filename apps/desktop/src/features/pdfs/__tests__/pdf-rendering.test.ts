// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { localEngine, PortableImageEncoder, type LocalEngine } from "@embedpdf/engine/portable";
import type { Pdf } from "@/types";
import { loadPdfPage } from "../pdfPage";
import { saveThumbnailFromBytes } from "../thumbnails";

const runtime = vi.hoisted(() => ({
  engine: null as LocalEngine | null,
  readFile: vi.fn<() => Promise<Uint8Array>>(),
  saveThumbnail: vi.fn<(id: number, image: Uint8Array, pageCount: number) => Promise<void>>(),
}));
vi.mock("@/commands", () => ({
  readBinaryFile: runtime.readFile,
  savePdfThumbnail: runtime.saveThumbnail,
}));
vi.mock("../queries", () => ({ resolvePdfPath: async (pdf: Pdf) => pdf.filePath }));
vi.mock("@/queryClient", () => ({ queryClient: { invalidateQueries: vi.fn() } }));
vi.mock("@/services/command-context", () => ({
  bindDatabaseCommands: (commands: unknown) => commands,
  currentCommandScope: () => undefined,
}));
vi.mock("../reader/engine", () => ({
  getPdfEngine: () => {
    if (!runtime.engine) throw new Error("测试 PDF 引擎尚未启动");
    return runtime.engine;
  },
}));

beforeAll(() => {
  vi.stubGlobal("Worker", undefined);
  const encoder = new PortableImageEncoder();
  runtime.engine = localEngine({
    defaultFallbackFonts: false,
    // Node 没有 WebP canvas；保留真实 PDFium 光栅，通过 BMP 检查尺寸与像素方向。
    imageEncoder: {
      encode: (raster, options, signal) =>
        encoder.encode(raster, { ...options, format: "bmp" }, signal),
    },
  });
});

afterAll(async () => {
  await runtime.engine?.destroy();
  vi.unstubAllGlobals();
});

function rotatedPdf(rotation: number) {
  const content = "0 g 0 0 100 100 re f";
  return new TextEncoder().encode(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/Rotate ${rotation}/MediaBox[0 0 300 400]/Contents 4 0 R>>endobj
4 0 obj<</Length ${content.length}>>stream
${content}
endstream
endobj
trailer<</Root 1 0 R>>
%%EOF`);
}

function bitmapLayout(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes);
  const width = buffer.readInt32LE(18);
  const signedHeight = buffer.readInt32LE(22);
  const height = Math.abs(signedHeight);
  const pixelsOffset = buffer.readUInt32LE(10);
  const corners = [
    ["topLeft", 10, 10],
    ["topRight", width - 10, 10],
    ["bottomLeft", 10, height - 10],
    ["bottomRight", width - 10, height - 10],
  ] as const;
  const darkCorners = corners
    .filter(([, x, y]) => {
      const row = signedHeight < 0 ? y : height - 1 - y;
      const offset = pixelsOffset + (row * width + x) * 4;
      return buffer[offset] < 32 && buffer[offset + 1] < 32 && buffer[offset + 2] < 32;
    })
    .map(([name]) => name);
  return { width, height, darkCorners };
}

it.each([
  { rotation: 0, cardHeight: 640, thumbnailHeight: 480, corner: "bottomLeft" },
  { rotation: 90, cardHeight: 360, thumbnailHeight: 270, corner: "topLeft" },
  { rotation: 180, cardHeight: 640, thumbnailHeight: 480, corner: "topRight" },
  { rotation: 270, cardHeight: 360, thumbnailHeight: 270, corner: "bottomRight" },
])(
  "页面旋转 $rotation° 时卡面与缩略图保持文件的尺寸和方向",
  async ({ rotation, cardHeight, thumbnailHeight, corner }) => {
    const bytes = rotatedPdf(rotation);
    runtime.readFile.mockResolvedValueOnce(bytes);
    const pdf: Pdf = {
      id: rotation + 100,
      createTime: 1,
      updateTime: 1,
      filePath: `/${rotation}.pdf`,
      fileName: `${rotation}.pdf`,
      isLocal: true,
      tags: [],
      category: "",
      remoteUrl: "",
    };
    const page = await loadPdfPage("rotation", pdf, 1, 480);
    expect(bitmapLayout(new Uint8Array(await page.blob.arrayBuffer()))).toEqual({
      width: 480,
      height: cardHeight,
      darkCorners: [corner],
    });

    await saveThumbnailFromBytes(pdf.id, bytes);
    const saved = runtime.saveThumbnail.mock.lastCall;
    if (!saved) throw new Error("缩略图未保存");
    expect(bitmapLayout(saved[1])).toEqual({
      width: 360,
      height: thumbnailHeight,
      darkCorners: [corner],
    });
  }
);
