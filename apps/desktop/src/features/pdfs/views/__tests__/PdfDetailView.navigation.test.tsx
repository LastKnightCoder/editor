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
import type { Pdf, PdfMetaPatch, PdfReadingStatus } from "@/types";
import {
  rememberDatabaseConnection,
  invokingCommandScope,
  getWindowDatabaseConnection,
  getDatabaseConnection,
} from "@/services/command-context";
import { useReadingPositions } from "../../reader/readingPosition";
import { toast } from "@tau/ui";

const fixture = vi.hoisted(() => ({
  database: "",
  pdfs: new Map<number, Pdf>(
    [1, 2].map(id => [
      id,
      {
        id,
        fileName: `${id}.pdf`,
        title: id === 1 ? "自定义标题" : null,
        tags: [],
        readingStatus: "unread" as const,
        isLocal: true,
        filePath: `/tmp/${id}.pdf`,
        remoteUrl: "",
        category: "",
        createTime: 1,
        updateTime: 1,
        pageCount: 20,
        lastPage: 1,
      },
    ])
  ),
  readers: new Map<number, Parameters<typeof PdfReaderView>[0]>(),
  recordOpen: vi.fn<(id: number) => Promise<PdfReadingStatus | null>>(async () => "reading"),
  recordPage: vi.fn<(id: number, page: number) => Promise<PdfReadingStatus | null>>(
    async () => "reading"
  ),
  patchMeta: vi.fn<(id: number, patch: PdfMetaPatch) => Promise<void>>(async () => undefined),
}));
vi.mock("../../queries", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  return {
    detailKey: (database: string, id: number) => ["pdfs", "detail", database, id] as const,
    libraryKey: (database: string) => ["pdfs", "library", database] as const,
    invalidatePdfMeta: async () => undefined,
    usePdfDetail: (id: number) => {
      const query = useQuery({
        queryKey: ["pdfs", "detail", fixture.database, id],
        initialData: fixture.pdfs.get(id),
        queryFn: () => fixture.pdfs.get(id),
        staleTime: Infinity,
      });
      return { pdf: query.data, loading: false };
    },
    useDatabaseReady: () => ({ database: fixture.database, ready: true }),
    usePdfTagTree: () => ({ tree: [], hasFiles: false }),
    usePdfActions: () => ({
      patchMeta: fixture.patchMeta,
      batchUpdate: vi.fn(async () => ({ updatedIds: [], skippedIds: [] })),
    }),
  };
});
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
  getPdfById: async (id: number) => fixture.pdfs.get(id) ?? null,
  recordPdfOpen: fixture.recordOpen,
  recordPdfPage: fixture.recordPage,
  patchPdfMeta: fixture.patchMeta,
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
  const currentKey = page.state.back[page.state.back.length - 1]?.key;
  const crumb = currentKey ? page.breadcrumbs.get(currentKey) : null;
  return (
    <>
      <div data-testid="breadcrumb">{crumb}</div>
      <PageHost state={page.state} />
    </>
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.database = "";
  fixture.recordOpen.mockResolvedValue("reading");
  fixture.recordPage.mockResolvedValue("reading");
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
  toast.dismiss();
  vi.useRealTimers();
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

it("同名资料库连接换代时丢弃旧进度，新连接仍能保存后续位置", async () => {
  vi.useFakeTimers();
  fixture.database = "pdf-reconnected.db";
  rememberDatabaseConnection({ databaseName: fixture.database, connectionId: "pdf-old" });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ["pdfs", "detail", fixture.database, 1];
  query.setQueryData(key, { ...fixture.pdfs.get(1), readingStatus: "reading", lastPage: 1 });
  useReadingPositions.getState().save(1, { page: 3, y: 40 });
  fixture.recordPage.mockImplementation(async () => {
    if (
      invokingCommandScope()?.connectionId !== getDatabaseConnection(fixture.database)?.connectionId
    )
      throw new Error("DATABASE_CONNECTION_CHANGED");
    return "reading";
  });
  await act(async () =>
    root.render(
      <QueryClientProvider client={query}>
        <PageProvider initialKey="pdf-detail" initialParams={{ pdfId: 1 }}>
          <Pages />
        </PageProvider>
      </QueryClientProvider>
    )
  );
  const oldPositionChange = fixture.readers.get(1)?.onPositionChange;
  if (!oldPositionChange) throw new Error("旧连接阅读器未就绪");
  await act(async () => oldPositionChange({ page: 12, y: 80 }));
  await act(async () => {
    query.setQueryData<Pdf>(key, pdf =>
      pdf ? { ...pdf, lastPage: 3, title: "新连接的记录" } : pdf
    );
    rememberDatabaseConnection({ databaseName: fixture.database, connectionId: "pdf-new" });
  });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(query.getQueryData<Pdf>(key)).toMatchObject({ lastPage: 3, title: "新连接的记录" });
  expect(useReadingPositions.getState().positions[1]).toMatchObject({ page: 3, y: 40 });

  const newPositionChange = fixture.readers.get(1)?.onPositionChange;
  if (!newPositionChange) throw new Error("新连接阅读器未就绪");
  await act(async () => newPositionChange({ page: 1, y: 60 }));
  await act(async () => oldPositionChange({ page: 18, y: 90 }));
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(query.getQueryData<Pdf>(key)?.lastPage).toBe(1);
  expect(useReadingPositions.getState().positions[1]).toMatchObject({ page: 1, y: 60 });
});

it("面包屑展示自定义标题与阅读状态入口，首次打开时同步推进状态缓存", async () => {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const initialPdf = fixture.pdfs.get(1);
  if (initialPdf) query.setQueryData(["pdfs", "detail", "", 1], initialPdf);
  await act(async () =>
    root.render(
      <QueryClientProvider client={query}>
        <PageProvider initialKey="pdf-detail" initialParams={{ pdfId: 1 }}>
          <Pages />
        </PageProvider>
      </QueryClientProvider>
    )
  );
  expect(host.querySelector('[data-testid="breadcrumb"]')?.textContent).toContain("自定义标题");
  expect(fixture.recordOpen).toHaveBeenCalledWith(1);
  expect(
    query.getQueryData<{ readingStatus?: string }>(["pdfs", "detail", "", 1])?.readingStatus
  ).toBe("reading");
});

it("末页位置先保存、页数后补齐时仍推进已读，撤销后不会立即再次推进", async () => {
  vi.useFakeTimers();
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ["pdfs", "detail", "", 1];
  query.setQueryData(key, {
    ...fixture.pdfs.get(1),
    readingStatus: "reading",
    pageCount: null,
    lastPage: null,
  });
  fixture.recordPage.mockImplementation(async (_id, page) => {
    const pdf = query.getQueryData<Pdf>(key);
    if (!pdf) throw new Error("阅读中的 PDF 缓存缺失");
    return pdf.pageCount && page >= pdf.pageCount ? "done" : "reading";
  });
  await act(async () =>
    root.render(
      <QueryClientProvider client={query}>
        <PageProvider initialKey="pdf-detail" initialParams={{ pdfId: 1 }}>
          <Pages />
        </PageProvider>
      </QueryClientProvider>
    )
  );
  const onPositionChange = fixture.readers.get(1)?.onPositionChange;
  if (!onPositionChange) throw new Error("阅读器未就绪");
  await act(async () => onPositionChange({ page: 20, y: 0 }));
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(query.getQueryData<Pdf>(key)?.readingStatus).toBe("reading");
  await act(async () => query.setQueryData<Pdf>(key, pdf => pdf && { ...pdf, pageCount: 20 }));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(query.getQueryData<Pdf>(key)).toMatchObject({ lastPage: 20, readingStatus: "done" });
  const undo = toast.items().findLast(item => item.action)?.action;
  if (!undo) throw new Error("缺少自动已读的撤销动作");
  await act(async () => undo.onClick());
  expect(query.getQueryData<Pdf>(key)?.readingStatus).toBe("reading");
});

it("切库后点击自动阅读状态的撤销仍写回原库", async () => {
  fixture.database = "A.db";
  rememberDatabaseConnection({ databaseName: "A.db", connectionId: "connection-A" });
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
  const undo = toast.items().findLast(item => item.action)?.action;
  if (!undo) throw new Error("缺少自动在读的撤销动作");
  const statuses = new Map([
    ["A.db", "reading"],
    ["B.db", "done"],
  ]);
  fixture.patchMeta.mockImplementationOnce(async (_id, patch) => {
    const owner =
      invokingCommandScope()?.databaseName ?? getWindowDatabaseConnection()?.databaseName;
    if (!owner || !patch.readingStatus) throw new Error("撤销动作缺少资料库或阅读状态");
    statuses.set(owner, patch.readingStatus);
  });
  rememberDatabaseConnection({ databaseName: "B.db", connectionId: "connection-B" });
  await act(async () => undo.onClick());
  expect([...statuses.entries()]).toEqual([
    ["A.db", "unread"],
    ["B.db", "done"],
  ]);
});

it("撤销已确认后，迟到的翻页响应不能再次覆盖阅读状态", async () => {
  vi.useFakeTimers();
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ["pdfs", "detail", "", 1];
  let finish!: (status: PdfReadingStatus) => void;
  fixture.recordPage.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  await act(async () =>
    root.render(
      <QueryClientProvider client={query}>
        <PageProvider initialKey="pdf-detail" initialParams={{ pdfId: 1 }}>
          <Pages />
        </PageProvider>
      </QueryClientProvider>
    )
  );
  const undo = toast.items().findLast(item => item.action)?.action;
  const onPositionChange = fixture.readers.get(1)?.onPositionChange;
  if (!undo || !onPositionChange) throw new Error("阅读器及首次打开的撤销动作尚未就绪");
  await act(async () => onPositionChange({ page: 20, y: 0 }));
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  await act(async () => undo.onClick());
  await act(async () => finish("done"));
  expect(query.getQueryData<Pdf>(key)?.readingStatus).toBe("unread");
});
