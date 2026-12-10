// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";
import { expect, it } from "vitest";
import {
  encryptedPdfFixture,
  PDF_FIXTURE_PASSWORD,
} from "@/features/pdfs/reader/__tests__/pdfEncryptedFixture";
import type { PdfExtractWorkerMessage } from "../../modules/pdf-extract-protocol";

// 中文安装路径曾触发 WASM 程序名的字符断言，阻止所有 PDF 索引。
it.each([
  { location: "英文", prefix: "tau-pdf-unlock-" },
  { location: "中文", prefix: "tau-pdf-中文安装-" },
])("$location路径的索引 worker 解锁失败后仍可按密码重新抽取", async ({ prefix }) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  let worker: Worker | undefined;
  try {
    const entry = path.resolve(__dirname, "../pdf-extract.worker.ts");
    const bundle = path.join(dir, "pdf-extract-worker.cjs");
    const require = createRequire(import.meta.url);
    const modules = path.resolve(
      path.dirname(require.resolve("@embedpdf/engine/package.json")),
      "../.."
    );
    await build({
      entryPoints: [entry],
      outfile: bundle,
      bundle: true,
      platform: "node",
      format: "cjs",
      packages: "external",
    });
    worker = new Worker(bundle, { env: { ...process.env, NODE_PATH: modules } });
    const file = path.join(dir, "encrypted.pdf");
    const original = encryptedPdfFixture();
    await writeFile(file, original);
    let nextId = 1;
    const extract = (password?: string) =>
      new Promise<PdfExtractWorkerMessage>((resolve, reject) => {
        const current = worker;
        if (!current) throw new Error("抽取线程未启动");
        const id = nextId++;
        const onError = (error: Error) => {
          current.off("message", onMessage);
          reject(error);
        };
        const onMessage = (message: PdfExtractWorkerMessage) => {
          if (message.id !== id || message.kind === "progress") return;
          current.off("message", onMessage);
          current.off("error", onError);
          resolve(message);
        };
        current.on("message", onMessage);
        current.once("error", onError);
        current.postMessage({ id, resolvedPath: file, password });
      });
    expect((await extract()).kind).toBe("error");
    const unlocked = await extract(PDF_FIXTURE_PASSWORD);
    if (unlocked.kind !== "result") throw new Error("会话密码未能恢复索引抽取");
    expect(unlocked.result.pages.map(page => page.content)).toEqual(["encrypted text"]);
    expect(new Uint8Array(await readFile(file))).toEqual(original);
  } finally {
    await worker?.terminate();
    await rm(dir, { recursive: true, force: true });
  }
});
