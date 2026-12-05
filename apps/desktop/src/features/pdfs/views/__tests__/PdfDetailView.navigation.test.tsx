import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageProvider, usePage, type Navigator } from "@/page/PageProvider";
import { PageHost } from "@/page/PageHost";
import { registerPageMeta } from "@/page/core/pageMeta";
import { registerPageDefinition } from "@/page/registry";
import type { PdfReaderView } from "../../reader/PdfReader";
import { resetActivePageChatContexts } from "@/services/active-page-chat-context";
import { navigatePdfReference } from "@/services/pdf-reference";
import { setChatDatabase } from "@/services/chatDatabase";

const fixture = vi.hoisted(() => ({
  pdfs: new Map([1, 2].map(id => [id, { id, fileName: `${id}.pdf`, pageCount: 20, lastPage: 1 }])),
  readers: new Map<number, Parameters<typeof PdfReaderView>[0]>(),
}));
vi.mock("../../queries", () => ({
  usePdfDetail: (id: number) => ({ pdf: fixture.pdfs.get(id), loading: false }),
  useDatabaseReady: () => ({ database: "", ready: true }),
}));
vi.mock("../../reader/usePdfFile", () => ({ usePdfFile: () => ({ resolvedPath: null }) }));
vi.mock("../../reader/data", () => {
  const index = { status: { state: "ready" }, preparing: false, ensure: async () => true };
  return { usePdfAnnotationList: () => [], usePdfIndex: () => index };
});
vi.mock("../../reader/PdfReader", () => ({
  PdfReaderView: (props: Parameters<typeof PdfReaderView>[0]) => {
    fixture.readers.set(props.pdf.id, props);
    return null;
  },
}));
vi.mock("@/commands", () => ({
  recordPdfOpen: async () => undefined,
  recordPdfPage: async () => undefined,
  readBinaryFile: async () => new Uint8Array(),
}));
import "../../pages/pdf-detail.page";
registerPageMeta({ key: "reading-test-other", match: "single", label: "Other", fields: {} });
registerPageDefinition({
  key: "reading-test-other",
  match: "single",
  label: "Other",
  fields: {},
  component: () => null,
});

let root: Root;
let host: HTMLDivElement;
let navigator: Navigator;
function Pages() {
  const page = usePage();
  navigator = page.navigator;
  return <PageHost state={page.state} />;
}
beforeEach(() => {
  setChatDatabase("");
  fixture.readers.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetActivePageChatContexts();
});

it("首次和已保活的 PDF 都消费显式定位，返回时不覆盖后续阅读位置，相同引用可以再次打开", async () => {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={query}>
        <PageProvider
          initialKey="pdf-detail"
          initialParams={{ pdfId: 1, page: 4, charStart: 10, charEnd: 20 }}
        >
          <Pages />
        </PageProvider>
      </QueryClientProvider>
    )
  );
  const first = fixture.readers.get(1)?.jumpTarget;
  expect(first).toMatchObject({ pdfId: 1, pageNumber: 4, charStart: 10, charEnd: 20 });
  expect(navigator.current()?.params).toEqual({ pdfId: 1 });
  await act(async () => navigator.push("reading-test-other"));
  await act(async () => navigator.back());
  expect(fixture.readers.get(1)?.jumpTarget).toBe(first);
  await act(async () => navigator.push("pdf-detail", { pdfId: 2, page: 8 }));
  expect(fixture.readers.get(2)?.jumpTarget).toMatchObject({ pdfId: 2, pageNumber: 8 });
  await act(async () =>
    navigator.push("pdf-detail", { pdfId: 1, page: 4, charStart: 10, charEnd: 20 })
  );
  const repeated = fixture.readers.get(1)?.jumpTarget;
  expect(repeated).toEqual(first);
  expect(repeated).not.toBe(first);
  expect(navigator.current()?.params).toEqual({ pdfId: 1 });
});

it("来源标注已删除时回到摘录保存的页码，重复点击仍能重新定位", async () => {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={query}>
        <PageProvider initialKey="pdf-detail" initialParams={{ pdfId: 1 }}>
          <Pages />
        </PageProvider>
      </QueryClientProvider>
    )
  );
  const source = { pdfId: 1, annotationId: 99, pageNumber: 6 };
  await act(async () => navigatePdfReference(source));
  const first = fixture.readers.get(1)?.jumpTarget;
  expect(first).toMatchObject({ pdfId: 1, pageNumber: 6 });
  expect(fixture.readers.get(1)?.jumpAnnotationId).toBeNull();
  await act(async () => navigatePdfReference(source));
  expect(fixture.readers.get(1)?.jumpTarget).toEqual(first);
  expect(fixture.readers.get(1)?.jumpTarget).not.toBe(first);
});
