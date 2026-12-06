import { describe, expect, it } from "vitest";
import type { VLResource } from "@/types/vibe-learning";
import {
  canUseNativePdfStage,
  extractPdfSearchSnippet,
  parsePdfResourceMeta,
  resolvePdfCitationJump,
  serializePdfResourceMeta,
} from "../pdfResourceBridge";

const baseResource: VLResource = {
  id: 10,
  projectId: 1,
  sortIndex: 0,
  createTime: 0,
  updateTime: 0,
  name: "paper.pdf",
  originalPath: "resources/paper.pdf",
  markdownPath: "resources/paper.md",
  resourceType: "pdf",
  fileSize: 1024,
  duration: null,
  sourceType: "local",
  sourceMetaInfo: null,
};

describe("pdfResourceBridge", () => {
  it("可靠解析与序列化 PdfResourceMeta，并拒绝非法或非 PDF 元数据", () => {
    const raw = serializePdfResourceMeta({ pdfId: 42, linkedFrom: "library" });
    expect(parsePdfResourceMeta(raw)).toEqual({ pdfId: 42, linkedFrom: "library" });
    expect(parsePdfResourceMeta(JSON.stringify({ pdfId: 7, linkedFrom: "unknown" }))).toEqual({
      pdfId: 7,
    });
    expect(parsePdfResourceMeta(JSON.stringify({ pdfId: 0 }))).toBeNull();
    expect(parsePdfResourceMeta(JSON.stringify({ url: "https://example.com" }))).toBeNull();
    expect(parsePdfResourceMeta("{broken")).toBeNull();
  });

  it("仅在桌面端且为带原件路径的 PDF 文件资料时启用原件舞台", () => {
    expect(canUseNativePdfStage(baseResource, true)).toBe(true);
    expect(canUseNativePdfStage(baseResource, false)).toBe(false);
    expect(canUseNativePdfStage({ ...baseResource, originalPath: "" }, true)).toBe(false);
    expect(canUseNativePdfStage({ ...baseResource, resourceType: "md" }, true)).toBe(false);
    expect(canUseNativePdfStage({ ...baseResource, sourceType: "note" }, true)).toBe(false);
  });

  it("清理 Markdown 语法与行号前缀，抽取可用于 PDF 搜索的正文片段", () => {
    const raw = [
      "L12 | --- | --- |",
      "L13 | ## 3.2 **Scaled Dot-Product** [Attention](https://example.com)",
      "L14 | We compute the dot products of the query with all keys.",
    ].join("\n");
    expect(extractPdfSearchSnippet(raw)).toBe("3.2 Scaled Dot-Product Attention");
    expect(extractPdfSearchSnippet("短")).toBe("");
  });

  it("按 annotationId → page → 全文搜索 → 回退文本 的优先级解析引用跳转", () => {
    expect(
      resolvePdfCitationJump({ resourceId: 10, page: 3, annotationId: 99, previewText: "abc" }, 42)
    ).toEqual({ kind: "annotation", annotationId: 99 });

    expect(
      resolvePdfCitationJump(
        { resourceId: 10, page: 6, previewText: "Self-Attention connects all positions" },
        42
      )
    ).toEqual({
      kind: "page",
      target: {
        pdfId: 42,
        pageNumber: 6,
        previewText: "Self-Attention connects all positions",
        label: undefined,
      },
    });

    expect(
      resolvePdfCitationJump(
        { resourceId: 10, startLine: 45, previewText: "**Multi-head attention** allows the model" },
        42
      )
    ).toEqual({
      kind: "search",
      snippet: "Multi-head attention allows the model",
    });

    expect(resolvePdfCitationJump({ resourceId: 10, startLine: 45 }, 42)).toEqual({
      kind: "fallback-markdown",
    });
  });

  it("标注已删除时保留页码定位，没有页码时继续按原文搜索", () => {
    const target = {
      resourceId: 10,
      page: 6,
      annotationId: 99,
      previewText: "Self-attention connects all positions",
    };
    expect(resolvePdfCitationJump(target, 42, { annotationExists: false })).toMatchObject({
      kind: "page",
      target: { pdfId: 42, pageNumber: 6 },
    });
    expect(
      resolvePdfCitationJump({ ...target, page: undefined }, 42, { annotationExists: false })
    ).toEqual({
      kind: "search",
      snippet: target.previewText,
    });
  });
});
