// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { build } from "vite";
import type { OutlineItem } from "@embedpdf/engine";
import {
  buildOutlineTreeFromEngine,
  extractInlineWasmBase64,
  normalizeExtractedPageText,
} from "../pdf-extract-protocol";

function makeOutlineItem(
  objectNumber: number,
  parentObjNum: number | null,
  title: string,
  targetPageObjNum: number | null
): OutlineItem {
  return {
    ref: { kind: "objectNumber", objectNumber },
    parent: parentObjNum === null ? null : { kind: "objectNumber", objectNumber: parentObjNum },
    title,
    target:
      targetPageObjNum === null
        ? null
        : {
            kind: "goto",
            destination: {
              kind: "fit",
              page: { kind: "objectNumber", objectNumber: targetPageObjNum },
            },
          },
    action: null,
    open: false,
    color: null,
    bold: false,
    italic: false,
  };
}

describe("pdf-extract-protocol", () => {
  it("规范化单页提取文本的行尾、多余空格与连续空行", () => {
    expect(normalizeExtractedPageText("  Hello   world  \r\n  line 2 \t \n\n\n\n line 3  ")).toBe(
      "Hello world\nline 2\n\nline 3"
    );
  });

  it("将深度优先的 EmbedPDF 目录还原为嵌套树，空标题兜底、无页码返回 null、环引用断环不死循环", () => {
    const pageIndexByObjNum = new Map<number, number>([
      [10, 0],
      [11, 2],
      [12, 5],
    ]);
    const items: OutlineItem[] = [
      makeOutlineItem(1, null, "1 Introduction", 10),
      makeOutlineItem(2, 1, "1.1 Background", 11),
      makeOutlineItem(3, null, "   ", 12),
      makeOutlineItem(4, null, "External Link", null),
      // 构造环：5 ↔ 6
      makeOutlineItem(5, 6, "Cyclic A", 10),
      makeOutlineItem(6, 5, "Cyclic B", 11),
    ];

    const tree = buildOutlineTreeFromEngine(items, pageIndexByObjNum);

    expect(tree).toEqual([
      {
        id: "outline-0",
        title: "1 Introduction",
        pageNumber: 1,
        orderIndex: 0,
        children: [
          {
            id: "outline-0-0",
            title: "1.1 Background",
            pageNumber: 3,
            orderIndex: 0,
            children: [],
          },
        ],
      },
      {
        id: "outline-1",
        title: "未命名章节",
        pageNumber: 6,
        orderIndex: 1,
        children: [],
      },
      {
        id: "outline-2",
        title: "External Link",
        pageNumber: null,
        orderIndex: 2,
        children: [],
      },
      {
        id: "outline-3",
        title: "Cyclic A",
        pageNumber: 1,
        orderIndex: 3,
        children: [],
      },
      {
        id: "outline-4",
        title: "Cyclic B",
        pageNumber: 3,
        orderIndex: 4,
        children: [],
      },
    ]);
  });

  it("能从 Vite 打包后的 wasm-inline 模块源码中提取压缩 WASM base64 载荷", () => {
    const payload = "A".repeat(2048);
    expect(extractInlineWasmBase64(`export default '${payload}';`)).toBe(payload);
    expect(extractInlineWasmBase64(`const a="${payload}";export{a as default};`)).toBe(payload);
    // Oxc 会把真实构建产物中的大字符串压成模板字符串。
    expect(extractInlineWasmBase64(`const a=\`${payload}\`;export{a as default};`)).toBe(payload);
    expect(extractInlineWasmBase64("export default 'short';")).toBeNull();
  });

  it("压缩后的真实引擎载荷能还原为原始 WASM 字节", async () => {
    const require = createRequire(import.meta.url);
    const engineRequire = createRequire(require.resolve("@embedpdf/engine/package.json"));
    const output = await build({
      configFile: false,
      logLevel: "silent",
      build: {
        write: false,
        minify: "oxc",
        target: "esnext",
        rolldownOptions: {
          input: engineRequire.resolve("@embedpdf/engine-runtime-wasm32/wasm-inline"),
          preserveEntrySignatures: "strict",
        },
      },
    });
    if (Array.isArray(output) || !("output" in output)) {
      throw new Error("WASM 构建未返回单份产物");
    }
    const chunk = output.output.find(file => file.type === "chunk" && file.isEntry);
    if (!chunk || chunk.type !== "chunk") throw new Error("WASM 入口产物缺失");
    const payload = extractInlineWasmBase64(chunk.code);
    if (!payload) throw new Error("无法从实际构建产物提取 WASM 载荷");
    const binary = gunzipSync(Buffer.from(payload, "base64"));
    const original = readFileSync(
      engineRequire.resolve("@embedpdf/engine-runtime-wasm32/embedpdf.wasm")
    );
    expect(binary.equals(original)).toBe(true);
  });
});
