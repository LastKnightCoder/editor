import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Pdf, PdfIndexStatus, PdfAnnotation, CreatePdfAnnotation } from "@/types";

const boundary = vi.hoisted(() => ({
  database: "alpha.db",
  ensure: vi.fn(),
  statuses: vi.fn(),
  add: vi.fn(),
  annotations: vi.fn(),
  update: vi.fn(),
}));
vi.mock("../../queries", () => ({
  useDatabaseReady: () => ({ database: boundary.database, ready: true }),
}));
vi.mock("@/commands", () => ({
  ensurePdfIndex: boundary.ensure,
  rebuildPdfIndex: boundary.ensure,
  getPdfIndexStatuses: boundary.statuses,
  addPdfAnnotation: boundary.add,
  addPdfBookmark: vi.fn(),
  getPdfAnnotations: boundary.annotations,
  getPdfBookmarks: vi.fn(),
  removePdfAnnotation: vi.fn(),
  removePdfBookmark: vi.fn(),
  updatePdfAnnotation: boundary.update,
}));

import {
  usePdfAnnotationList,
  usePdfIndex,
  useReaderAnnotations,
  type ReaderAnnotations,
} from "../data";
import { currentCommandScope, rememberDatabaseConnection } from "@/services/command-context";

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
  rememberDatabaseConnection({ databaseName: "alpha.db", connectionId: "alpha-connection" });
  boundary.annotations.mockResolvedValue([]);
  boundary.add.mockImplementation(async (input: CreatePdfAnnotation) => ({
    ...input,
    id: 7,
    createTime: 1,
    updateTime: 1,
  }));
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

let annotationStore: ReaderAnnotations;
let readonlyAnnotations: PdfAnnotation[] | undefined;
function AnnotationProbe({ id }: { id: number }) {
  annotationStore = useReaderAnnotations(id);
  readonlyAnnotations = usePdfAnnotationList(id);
  return null;
}
async function renderAnnotations(id = 1) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <AnnotationProbe id={id} />
      </QueryClientProvider>
    )
  );
}

it.each(["资料库", "文档"])(
  "标注写入期间切换%s，写入作用域和迟到缓存仍属于原来源",
  async target => {
    await renderAnnotations();
    let finish!: (record: PdfAnnotation) => void;
    let began!: (input: CreatePdfAnnotation) => void;
    const started = new Promise<CreatePdfAnnotation>(resolve => {
      began = resolve;
    });
    let source: ReturnType<typeof currentCommandScope>;
    boundary.add.mockImplementation((value: CreatePdfAnnotation) => {
      source = currentCommandScope();
      began(value);
      return new Promise<PdfAnnotation>(resolve => {
        finish = resolve;
      });
    });
    const original = annotationStore;
    const pending = original.createMargin(0, { x: 1, y: 2 }, []);
    const input = await started;
    if (target === "资料库") {
      boundary.database = "beta.db";
      rememberDatabaseConnection({ databaseName: "beta.db", connectionId: "beta-connection" });
    }
    await renderAnnotations(target === "文档" ? 2 : 1);
    await act(async () => {
      finish({ ...input, id: 7, createTime: 1, updateTime: 1 });
      await pending;
    });
    expect(source).toMatchObject({ databaseName: "alpha.db", connectionId: "alpha-connection" });
    expect(
      client
        .getQueryData<PdfAnnotation[]>([
          "pdfs",
          "annotations",
          "alpha.db",
          1,
          { connectionId: "alpha-connection" },
        ])
        ?.map(r => r.pdfId)
    ).toEqual([1]);
    expect(annotationStore.getRecords()).toEqual([]);
  }
);

it("同一原生方框或便签重复提交只创建一条记录", async () => {
  await renderAnnotations();
  const store = annotationStore;
  let id = 1;
  boundary.add.mockImplementation(async (input: CreatePdfAnnotation) => ({
    ...input,
    id: id++,
    createTime: 1,
    updateTime: 1,
  }));
  await act(async () => {
    await Promise.all([
      store.createArea(
        {
          pageIndex: 0,
          rect: { x: 1, y: 2, width: 30, height: 40 },
          captureUrl: "~/.editor/a.png",
        },
        undefined,
        { objectId: "square", nativeSourceKey: "square" }
      ),
      store.createArea(
        {
          pageIndex: 0,
          rect: { x: 1, y: 2, width: 30, height: 40 },
          captureUrl: "~/.editor/a.png",
        },
        undefined,
        { objectId: "square", nativeSourceKey: "square" }
      ),
      store.createMargin(0, { x: 1, y: 2 }, [], { objectId: "note", nativeSourceKey: "note" }),
      store.createMargin(0, { x: 1, y: 2 }, [], { objectId: "note", nativeSourceKey: "note" }),
    ]);
  });
  expect(
    store
      .getRecords()
      .map(r => r.annotation.nativeSourceKey)
      .sort()
  ).toEqual(["note", "square"]);
});

it("同名资料库重连后，旧连接的迟到写入不能进入新缓存或复活已清理缓存", async () => {
  await renderAnnotations();
  let finish!: (record: PdfAnnotation) => void;
  let started!: (input: CreatePdfAnnotation) => void;
  const began = new Promise<CreatePdfAnnotation>(resolve => {
    started = resolve;
  });
  boundary.add.mockImplementation((input: CreatePdfAnnotation) => {
    started(input);
    return new Promise<PdfAnnotation>(resolve => {
      finish = resolve;
    });
  });
  const oldStore = annotationStore;
  const writing = oldStore.createMargin(0, { x: 1, y: 2 }, []);
  const input = await began;
  await act(async () => root.render(null));
  client.clear();
  boundary.annotations.mockResolvedValue([{ ...input, id: 99, createTime: 1, updateTime: 1 }]);
  rememberDatabaseConnection({ databaseName: "alpha.db", connectionId: "alpha-reconnected" });
  await renderAnnotations();
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(annotationStore.getRecords().map(r => r.id)).toEqual([99]);
  await act(async () => {
    finish({ ...input, id: 7, createTime: 1, updateTime: 1 });
    await writing;
  });
  expect(annotationStore.getRecords().map(r => r.id)).toEqual([99]);
  expect(
    client.getQueryData([
      "pdfs",
      "annotations",
      "alpha.db",
      1,
      { connectionId: "alpha-connection" },
    ])
  ).toBeUndefined();
});

it("阅读器与白板共享标注缓存，并在同名库重连时一起切到新连接", async () => {
  await renderAnnotations();
  await act(async () => {
    await annotationStore.createMargin(0, { x: 1, y: 2 }, []);
    await vi.runAllTimersAsync();
  });
  expect(readonlyAnnotations?.map(r => r.id)).toEqual([7]);
  const fresh = { ...annotationStore.getRecords()[0], id: 99 };
  boundary.annotations.mockResolvedValue([fresh]);
  await act(async () => {
    rememberDatabaseConnection({ databaseName: "alpha.db", connectionId: "alpha-reconnected" });
    await vi.runAllTimersAsync();
  });
  expect(annotationStore.getRecords().map(r => r.id)).toEqual([99]);
  expect(readonlyAnnotations?.map(r => r.id)).toEqual([99]);
});

it("排队追加笔记读取前一笔写入后的内容，删除后的追加不复活记录", async () => {
  await renderAnnotations();
  const saved = await annotationStore.createMargin(0, { x: 1, y: 2 }, []);
  const note = (text: string) => [
    {
      id: "note",
      note: [{ type: "paragraph" as const, children: [{ type: "formatted" as const, text }] }],
    },
  ];
  let finish!: (value: PdfAnnotation) => void;
  let submitted!: (value: PdfAnnotation) => void;
  const started = new Promise<PdfAnnotation>(resolve => {
    submitted = resolve;
  });
  boundary.update
    .mockImplementationOnce((value: PdfAnnotation) => {
      submitted(value);
      return new Promise<PdfAnnotation>(resolve => {
        finish = resolve;
      });
    })
    .mockImplementation(async value => value);
  let first!: Promise<PdfAnnotation | null>;
  let second!: Promise<PdfAnnotation | null>;
  await act(async () => {
    first = annotationStore.updateNotes(saved.id, note("user update"));
    second = annotationStore.updateNotes(saved.id, latest => [
      { ...latest[0], note: [...latest[0].note, ...note("AI answer")[0].note] },
    ]);
    const pending = await started;
    finish(pending);
    await Promise.all([first, second]);
  });
  expect(annotationStore.getRecords()[0].notes[0].note).toEqual([
    ...note("user update")[0].note,
    ...note("AI answer")[0].note,
  ]);
  const count = boundary.update.mock.calls.length;
  await act(async () => {
    const removed = annotationStore.remove(annotationStore.getRecords()[0]);
    const late = annotationStore.updateNotes(saved.id, latest => latest);
    await removed;
    expect(await late).toBeNull();
  });
  expect(boundary.update).toHaveBeenCalledTimes(count);
  expect(annotationStore.getRecords()).toEqual([]);
});
