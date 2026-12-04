import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Pdf, PdfIndexStatus } from "@/types";

const boundary = vi.hoisted(() => ({ database: "alpha.db", ensure: vi.fn(), statuses: vi.fn() }));
vi.mock("../../queries", () => ({
  useDatabaseReady: () => ({ database: boundary.database, ready: true }),
}));
vi.mock("@/commands", () => ({
  ensurePdfIndex: boundary.ensure,
  rebuildPdfIndex: boundary.ensure,
  getPdfIndexStatuses: boundary.statuses,
  addPdfAnnotation: vi.fn(),
  addPdfBookmark: vi.fn(),
  getPdfAnnotations: vi.fn(),
  getPdfBookmarks: vi.fn(),
  removePdfAnnotation: vi.fn(),
  removePdfBookmark: vi.fn(),
  updatePdfAnnotation: vi.fn(),
}));

import { usePdfIndex } from "../data";

interface PendingRequest {
  params: { pdfId: number; mainDbName: string; resolvedPath: string };
  resolve: (status: PdfIndexStatus) => void;
  reject: (error: Error) => void;
}
const pdf: Pdf = {
  id: 1,
  updateTime: 1,
  createTime: 1,
  fileName: "first.pdf",
  filePath: "/first.pdf",
  remoteUrl: "",
  isLocal: true,
  category: "",
  tags: [],
};
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let pending: PendingRequest[];

beforeEach(() => {
  vi.useFakeTimers();
  boundary.database = "alpha.db";
  pending = [];
  boundary.statuses.mockResolvedValue([]);
  boundary.ensure.mockImplementation(
    (params: PendingRequest["params"]) =>
      new Promise<PdfIndexStatus>((resolve, reject) => pending.push({ params, resolve, reject }))
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => {
    for (const request of pending)
      request.resolve({ pdfId: request.params.pdfId, state: "ready", pageCount: 1, updatedAt: 1 });
  });
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function Probe({ document }: { document: Pdf }) {
  usePdfIndex(document, document.filePath);
  return null;
}
async function render(document = pdf) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe document={document} />
      </QueryClientProvider>
    )
  );
}

it.each(["ready", "failed"] as const)(
  "切换文档后，旧请求的 %s 结果只回到原文档缓存",
  async state => {
    await render();
    await act(async () => {
      await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
    });
    const original = pending[0];
    await render({ ...pdf, id: 2, filePath: "/second.pdf" });
    await act(async () => {
      if (state === "ready") original.resolve({ pdfId: 1, state, pageCount: 7, updatedAt: 1 });
      else original.reject(new Error("first PDF is locked"));
    });
    expect(client.getQueryData<PdfIndexStatus>(["pdfs", "index-one", "alpha.db", 1])?.state).toBe(
      state
    );
    expect(
      client.getQueryData<PdfIndexStatus>(["pdfs", "index-one", "alpha.db", 2])?.pdfId
    ).not.toBe(1);
  }
);

it("切换资料库后，旧请求结果只回到原资料库缓存", async () => {
  await render();
  await act(async () => {
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
  });
  const original = pending[0];
  boundary.database = "beta.db";
  await render();
  await act(async () => original.resolve({ pdfId: 1, state: "ready", pageCount: 7, updatedAt: 1 }));
  expect(client.getQueryData<PdfIndexStatus>(["pdfs", "index-one", "alpha.db", 1])?.pageCount).toBe(
    7
  );
  expect(
    client.getQueryData<PdfIndexStatus>(["pdfs", "index-one", "beta.db", 1])?.pageCount
  ).not.toBe(7);
});

it("新文件版本完成后，旧版本的迟到结果不能覆盖当前索引", async () => {
  await render();
  await act(async () => {
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
  });
  const original = pending[0];
  await render({ ...pdf, updateTime: 2 });
  await act(async () => {
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(1));
  });
  await act(async () =>
    pending[1].resolve({ pdfId: 1, state: "ready", pageCount: 9, updatedAt: 2, fingerprint: "new" })
  );
  await act(async () =>
    original.resolve({ pdfId: 1, state: "ready", pageCount: 7, updatedAt: 1, fingerprint: "old" })
  );
  expect(
    client.getQueryData<PdfIndexStatus>(["pdfs", "index-one", "alpha.db", 1])?.fingerprint
  ).toBe("new");
});
