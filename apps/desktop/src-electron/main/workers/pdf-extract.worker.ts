/**
 * 主进程 PDF 文本与目录抽取工作线程（`worker_threads`）：
 * - 在独立线程运行 `@embedpdf/engine`（PDFium WASM），避免阻塞 Electron 主线程；
 * - 生产态直接解压复用渲染端构建出的单份 `dist/assets/embedpdf-wasm-inline.js`，避免应用内出现双份 WASM；
 * - 开发态 / 单测态回退读取 `node_modules/@embedpdf/engine-runtime-wasm32/embedpdf.wasm`。
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parentPort } from "node:worker_threads";
import { gunzipSync } from "node:zlib";
import { localEngine, type LocalEngine } from "@embedpdf/engine";
import {
  buildOutlineTreeFromEngine,
  extractInlineWasmBase64,
  normalizeExtractedPageText,
  type ExtractPdfResult,
  type PdfExtractWorkerMessage,
  type PdfExtractWorkerRequest,
  type PdfPageExtraction,
} from "../modules/pdf-extract-protocol";

let sharedEngine: LocalEngine | null = null;

function loadSharedWasmBinary(): Uint8Array {
  // 1. 生产态（dist-electron/main/pdf-extract-worker.js → dist/assets/embedpdf-wasm-inline.js）
  const sharedInlinePath = path.resolve(__dirname, "../../dist/assets/embedpdf-wasm-inline.js");
  if (fs.existsSync(sharedInlinePath)) {
    const source = fs.readFileSync(sharedInlinePath, "utf8");
    const base64 = extractInlineWasmBase64(source);
    if (!base64) throw new Error("共享 EmbedPDF WASM 产物缺少有效载荷");
    return new Uint8Array(gunzipSync(Buffer.from(base64, "base64")));
  }

  // 2. 开发态 / 测试态：直接从依赖目录读取原始 embedpdf.wasm（经 @embedpdf/engine 的模块作用域解析）
  const req = createRequire(__filename);
  const enginePkg = req.resolve("@embedpdf/engine/package.json");
  const engineReq = createRequire(enginePkg);
  const wasmPath = engineReq.resolve("@embedpdf/engine-runtime-wasm32/embedpdf.wasm");
  return new Uint8Array(fs.readFileSync(wasmPath));
}

function getWorkerEngine(): LocalEngine {
  if (!sharedEngine) {
    const wasmBinary = loadSharedWasmBinary();
    sharedEngine = localEngine({
      runtime: {
        prefer: "wasm",
        wasmBinary,
        // 程序名会按单字节写入 WASM 环境变量，不能沿用可能含中文的安装路径。
        wasm: { thisProgram: "tau-pdf-extract-worker" },
      },
    });
  }
  return sharedEngine;
}

function post(message: PdfExtractWorkerMessage) {
  if (!parentPort) throw new Error("PDF 抽取工作线程缺少 parentPort");
  parentPort.postMessage(message);
}

async function handleRequest(request: PdfExtractWorkerRequest): Promise<ExtractPdfResult> {
  const buffer = await fs.promises.readFile(request.resolvedPath);
  const engine = getWorkerEngine();
  const doc = await engine.open(
    { kind: "bytes", bytes: new Uint8Array(buffer) },
    { password: request.password }
  );
  try {
    const { pages: pageList, pageCount } = await doc.pages.list();
    const pages: PdfPageExtraction[] = [];
    const pageIndexByObjNum = new Map<number, number>();

    post({
      id: request.id,
      kind: "progress",
      progress: {
        currentStage: "extracting",
        progressCurrent: 0,
        progressTotal: pageCount,
        progressLabel: `解析页面 0/${pageCount}`,
      },
    });

    for (let index = 0; index < pageList.length; index += 1) {
      const pageInfo = pageList[index];
      const pageNumber = index + 1;
      pageIndexByObjNum.set(pageInfo.ref.objectNumber, index);

      const snapshot = await doc.page(pageInfo.ref).text.get();
      const content = normalizeExtractedPageText(snapshot.text);
      pages.push({
        pageNumber,
        content,
        charCount: content.length,
      });

      post({
        id: request.id,
        kind: "progress",
        progress: {
          currentStage: "extracting",
          progressCurrent: pageNumber,
          progressTotal: pageCount,
          progressLabel: `解析页面 ${pageNumber}/${pageCount}`,
        },
      });
    }

    let outlineItems: Awaited<ReturnType<typeof doc.outline.get>>["items"] = [];
    try {
      const rawOutline = await doc.outline.get();
      outlineItems = rawOutline.items;
    } catch {
      outlineItems = [];
    }

    return {
      pageCount,
      pages,
      outline: buildOutlineTreeFromEngine(outlineItems, pageIndexByObjNum),
    };
  } finally {
    await doc.close().catch(() => undefined);
  }
}

let queue: Promise<void> = Promise.resolve();

if (!parentPort) {
  throw new Error("PDF 抽取工作线程必须在 worker_threads 内运行");
}

parentPort.on("message", (request: PdfExtractWorkerRequest) => {
  queue = queue.then(async () => {
    try {
      const result = await handleRequest(request);
      post({ id: request.id, kind: "result", result });
    } catch (error) {
      post({
        id: request.id,
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
});
