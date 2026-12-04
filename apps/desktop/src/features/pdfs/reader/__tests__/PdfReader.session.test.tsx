import { Activity, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { localEngine, type LocalEngine } from "@embedpdf/engine/portable";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Pdf } from "@/types";
import { encryptedPdfFixture, PDF_FIXTURE_PASSWORD } from "./pdfEncryptedFixture";

const boundary = vi.hoisted(() => ({ engine: null as LocalEngine | null }));
vi.mock("../engine", () => ({ getPdfEngine: () => boundary.engine }));
vi.mock("../../queries", () => ({
  useDatabaseReady: () => ({ database: "original.db", ready: true }),
}));
vi.mock("../ReaderLayout", async () => {
  const { useDocumentId } = await import("@embedpdf/react/runtime");
  return { ReaderLayout: () => <output data-document-id={useDocumentId()} /> };
});

import { rememberDatabaseConnection } from "@/services/command-context";
import { PdfReaderView } from "../PdfReader";

const pdf: Pdf = {
  id: 24,
  updateTime: 1,
  createTime: 1,
  fileName: "encrypted.pdf",
  filePath: "/encrypted.pdf",
  remoteUrl: "",
  isLocal: true,
  category: "",
  tags: [],
};
const index = {
  status: null,
  preparing: false,
  ensure: async () => ({ pdfId: pdf.id, state: "ready" as const, pageCount: 1, updatedAt: 1 }),
  rebuild: () => undefined,
};
let root: Root;
let host: HTMLDivElement;
let file: { bytes: Uint8Array; resolvedPath: string; error: null };

beforeEach(() => {
  rememberDatabaseConnection({ databaseName: "original.db", connectionId: "original-connection" });
  vi.stubGlobal("Worker", undefined);
  boundary.engine = localEngine();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  file = { bytes: encryptedPdfFixture(), resolvedPath: pdf.filePath, error: null };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await boundary.engine?.destroy();
  vi.unstubAllGlobals();
});

async function render(mode: "visible" | "hidden", document = pdf) {
  await act(async () =>
    root.render(
      <Activity mode={mode}>
        <PdfReaderView pdf={document} file={file} index={index} />
      </Activity>
    )
  );
}

async function passwordInput(previous?: HTMLInputElement) {
  await act(async () => {
    await vi.waitFor(() => {
      const input = host.querySelector("input");
      expect(input).not.toBeNull();
      if (previous) expect(input).not.toBe(previous);
    });
  });
  const input = host.querySelector("input");
  if (!input) throw new Error("密码卡未就绪");
  return input;
}

async function enterPassword(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function readerReady(previousId?: string) {
  await act(async () => {
    await vi.waitFor(() => {
      const reader = host.querySelector<HTMLOutputElement>("output");
      expect(reader).not.toBeNull();
      if (previousId) expect(reader?.dataset.documentId).not.toBe(previousId);
      expect(host.querySelector("input")).toBeNull();
    });
  });
  const documentId = host.querySelector<HTMLOutputElement>("output")?.dataset.documentId;
  if (!documentId) throw new Error("阅读文档身份未就绪");
  return documentId;
}

it("保活重建内核后继续阅读已解锁的 PDF，切换文档时不复用密码", async () => {
  await render("visible");
  await enterPassword(await passwordInput(), PDF_FIXTURE_PASSWORD);
  await act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  const originalId = await readerReady();
  await render("hidden");
  await render("visible");
  await readerReady(originalId);

  await render("visible", { ...pdf, id: pdf.id + 1 });
  expect((await passwordInput()).value).toBe("");
});

it("未提交的密码输入跨保活保留，文件版本变化时清空", async () => {
  await render("visible");
  const input = await passwordInput();
  await enterPassword(input, " draft $<> ");
  await render("hidden");
  await render("visible");
  const restored = await passwordInput(input);
  expect(restored.value).toBe(" draft $<> ");

  await render("visible", { ...pdf, updateTime: pdf.updateTime + 1 });
  expect((await passwordInput(restored)).value).toBe("");
});

it("同名资料库重连后重建阅读会话，不沿用旧连接的内核和输入", async () => {
  await render("visible");
  const previous = await passwordInput();
  await enterPassword(previous, "旧连接草稿");
  await act(async () => {
    rememberDatabaseConnection({
      databaseName: "original.db",
      connectionId: "replacement-connection",
    });
  });
  expect((await passwordInput(previous)).value).toBe("");
});
