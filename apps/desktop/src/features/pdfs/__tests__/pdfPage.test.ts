import { afterEach, expect, it, vi } from "vitest";
import type { Pdf } from "@/types";
import { getPdfPageCount, loadPdfPage } from "../pdfPage";

const { readFile, beforeRender } = vi.hoisted(() => ({
  readFile: vi.fn(async () => Uint8Array.of(8)),
  beforeRender: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/commands", () => ({ readBinaryFile: readFile }));
vi.mock("../queries", () => ({ resolvePdfPath: async (pdf: Pdf) => pdf.filePath }));
vi.mock("../reader/engine", () => ({
  getPdfEngine: () => ({
    open: async ({ bytes }: { kind: "bytes"; bytes: Uint8Array }) => {
      const pageCount = bytes[0];
      let closed = false;
      const pages = Array.from({ length: pageCount }, (_, index) => ({
        index,
        ref: { kind: "objectNumber" as const, objectNumber: index + 1 },
        label: String(index + 1),
        size: { width: 100, height: 100 },
        rotation: 0,
        userUnit: 1,
      }));
      return {
        pages: {
          list: async () => ({ pageCount, pages }),
        },
        page: () => ({
          render: {
            image: async () => {
              await beforeRender();
              if (closed) throw new Error("PDF 在页面绘制完成前已关闭");
              return { blob: async () => new Blob() };
            },
          },
        }),
        close: async () => {
          closed = true;
        },
      };
    },
  }),
}));

const pdfFile = (id: number): Pdf => ({
  id,
  updateTime: 1,
  createTime: 1,
  filePath: `/${id}.pdf`,
  fileName: `${id}.pdf`,
  isLocal: true,
  tags: [],
  category: "",
  remoteUrl: "",
});

afterEach(() => vi.restoreAllMocks());

it("其他文档被打开时，在途页面仍能完成绘制", async () => {
  let finish!: () => void;
  let started!: () => void;
  const rendering = new Promise<void>(resolve => {
    started = resolve;
  });
  beforeRender.mockImplementationOnce(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
        started();
      })
  );
  const page = loadPdfPage("concurrent", pdfFile(1), 3, 320);
  await rendering;
  try {
    for (let id = 2; id <= 9; id++) await getPdfPageCount("concurrent", pdfFile(id));
  } finally {
    finish();
  }
  expect((await page).page).toBe(3);
});

it("两个库同号同时间的 PDF 各自按真实文件的末页取图", async () => {
  const pdf = pdfFile(20);
  readFile.mockResolvedValueOnce(Uint8Array.of(2)).mockResolvedValueOnce(Uint8Array.of(5));
  const first = await loadPdfPage("first", pdf, 7, 320);
  const second = await loadPdfPage("second", pdf, 7, 320);
  expect([first.page, second.page]).toEqual([2, 5]);
});
