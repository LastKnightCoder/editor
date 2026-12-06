import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PdfReader } from "@/features/pdfs/reader/PdfReader";
import type { PdfFileSource } from "@/features/pdfs/reader/usePdfFile";
import type { Pdf, PdfAnnotation } from "@/types";
import type { VLResource } from "@/types/vibe-learning";

const boundary = vi.hoisted(() => ({
  database: "reader.db",
  pdf: null as Pdf | null,
  reader: null as Parameters<typeof PdfReader>[0] | null,
  file: null as PdfFileSource | null,
  annotations: vi.fn<() => Promise<PdfAnnotation[]>>(),
  readLines: vi.fn(),
  recordPage: vi.fn(),
  readFile: vi.fn(),
  context: vi.fn(),
}));
vi.mock("@/commands", async original => ({
  ...(await original<typeof import("@/commands")>()),
  getPdfById: async () => boundary.pdf,
  getPdfAnnotations: boundary.annotations,
  recordPdfPage: boundary.recordPage,
  readBinaryFile: boundary.readFile,
}));
vi.mock("@/commands/vibe-learning", async original => ({
  ...(await original<typeof import("@/commands/vibe-learning")>()),
  readVLResourceLines: boundary.readLines,
}));
vi.mock("@/commands/library-storage", async original => ({
  ...(await original<typeof import("@/commands/library-storage")>()),
  readLibraryFileContext: boundary.context,
}));
vi.mock("@/commands/extra", async original => ({
  ...(await original<typeof import("@/commands/extra")>()),
  resolvePath: async (path: string) => path,
}));
vi.mock("@/features/pdfs/queries", async original => ({
  ...(await original<typeof import("@/features/pdfs/queries")>()),
  useDatabaseReady: () => ({ database: boundary.database, ready: true }),
}));
vi.mock("@/features/pdfs/reader/PdfReader", async () => {
  const { usePdfFile } = await import("@/features/pdfs/reader/usePdfFile");
  return {
    PdfReader: (props: Parameters<typeof PdfReader>[0]) => {
      boundary.reader = props;
      boundary.file = usePdfFile(props.pdf, props.fallbackPath);
      return null;
    },
  };
});

import { PdfResourceViewer } from "../PdfResourceViewer";
import type { CitationJumpRequest } from "../../MarkdownReader";
import { invokingCommandScope, rememberDatabaseConnection } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import { lastPageKey } from "@/features/pdfs/lastPage";

const context = {
  databaseName: "reader.db",
  connectionId: "original",
  directory: "/library",
  home: "/home",
  locationId: "location",
};
const resource: VLResource = {
  id: 10,
  projectId: 1,
  sortIndex: 1,
  createTime: 1,
  updateTime: 1,
  name: "paper.pdf",
  originalPath: "/copy.pdf",
  markdownPath: "/paper.md",
  resourceType: "pdf",
  fileSize: 10,
  duration: null,
  sourceType: "local",
  sourceMetaInfo: JSON.stringify({ pdfId: 42 }),
};
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let previousSetting: ReturnType<typeof useSettingStore.getState>["setting"];
const onSwitch = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks();
  previousSetting = useSettingStore.getState().setting;
  useSettingStore.setState({
    setting: {
      ...previousSetting,
      database: { ...previousSetting.database, active: context.databaseName },
    },
  });
  rememberDatabaseConnection(context);
  boundary.database = context.databaseName;
  boundary.pdf = {
    id: 42,
    fileName: "paper.pdf",
    filePath: "/original.pdf",
    remoteUrl: "",
    isLocal: true,
    category: "",
    tags: [],
    createTime: 1,
    updateTime: 1,
    lastPage: 1,
    pageCount: 20,
  };
  boundary.reader = null;
  boundary.file = null;
  boundary.annotations.mockResolvedValue([]);
  boundary.context.mockResolvedValue(context);
  boundary.readFile.mockResolvedValue(new Uint8Array([1, 2, 3]));
  boundary.recordPage.mockResolvedValue("reading");
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  useSettingStore.setState({ setting: previousSetting });
  vi.useRealTimers();
  vi.restoreAllMocks();
});
async function render(jumpTarget: CitationJumpRequest | null = null) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <PdfResourceViewer
          resource={resource}
          projectId={1}
          mainDbName={context.databaseName}
          leftOpen={false}
          onLeftOpenChange={() => undefined}
          jumpTarget={jumpTarget}
          onSwitchToTextView={onSwitch}
        />
      </QueryClientProvider>
    )
  );
  await act(async () => {
    await vi.waitFor(() => expect(boundary.reader?.pdf.id).toBe(42));
  });
}

it("等待标注加载后，已删除的标注按摘录中保留的页码定位", async () => {
  const annotations = deferred<PdfAnnotation[]>();
  boundary.annotations.mockReturnValue(annotations.promise);
  await render({ resourceId: 10, seq: 1, page: 6, annotationId: 99 });
  expect(boundary.reader?.jumpTarget).toBeNull();
  vi.useFakeTimers();
  await act(async () => {
    annotations.resolve([]);
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(boundary.reader?.jumpTarget?.pageNumber).toBe(6);
  expect(boundary.reader?.jumpAnnotationId).toBeNull();
});

it("前一次搜索未命中的迟到回调不能覆盖后一次引用，重复点击可再次定位", async () => {
  await render({ resourceId: 10, seq: 1, previewText: "first reference appears here" });
  const obsolete = boundary.reader?.jumpTextFallback;
  expect(obsolete?.seq).toBe(1);
  const lines = deferred<{ content: string }>();
  boundary.readLines.mockReturnValue(lines.promise);
  await render({ resourceId: 10, seq: 2, startLine: 40 });
  await act(async () => obsolete?.onNotFound?.());
  expect(onSwitch).not.toHaveBeenCalled();
  await act(async () => lines.resolve({ content: "L40 | second reference appears here" }));
  expect(boundary.reader?.jumpTextFallback?.seq).toBe(2);
  await act(async () => boundary.reader?.jumpTextFallback?.onNotFound?.());
  expect(onSwitch).toHaveBeenCalledOnce();
  await render({ resourceId: 10, seq: 3, startLine: 40 });
  expect(boundary.reader?.jumpTextFallback?.seq).toBe(3);
});

it("哈希共享条目的原件丢失时读取 Notebook 副本，保持同一 PDF 身份", async () => {
  boundary.readFile.mockImplementation(async (path: string) => {
    if (path === "/original.pdf") throw new Error("ENOENT");
    return new Uint8Array([4, 5, 6]);
  });
  await render();
  await act(async () => {
    await vi.waitFor(() => expect(boundary.file?.resolvedPath).toBe(resource.originalPath));
  });
  expect(Array.from(boundary.file?.bytes ?? [])).toEqual([4, 5, 6]);
  expect(boundary.reader?.pdf.id).toBe(42);
  expect(boundary.pdf?.filePath).toBe("/original.pdf");
});

it("重连时丢弃旧代次尚未保存的页码，旧阅读器回调也不能写入新连接", async () => {
  await render();
  vi.useFakeTimers();
  const previous = boundary.reader?.onPositionChange;
  await act(async () => previous?.({ page: 6, y: 20 }));
  await act(async () => rememberDatabaseConnection({ ...context, connectionId: "replacement" }));
  await act(async () => {
    previous?.({ page: 9, y: 0 });
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(boundary.recordPage).not.toHaveBeenCalled();
  expect(client.getQueryData(lastPageKey(context.databaseName, 42, context.connectionId))).toBe(1);
});

it("保存失败后同一页仍可重试，成功时仅更新原连接的页码", async () => {
  const scopes: unknown[] = [];
  boundary.recordPage.mockImplementation(async () => {
    scopes.push(invokingCommandScope());
    return "reading";
  });
  boundary.recordPage.mockRejectedValueOnce(new Error("temporarily unavailable"));
  await render();
  vi.useFakeTimers();
  const save = async () =>
    act(async () => {
      boundary.reader?.onPositionChange?.({ page: 6, y: 20 });
      await vi.advanceTimersByTimeAsync(1000);
    });
  await save();
  expect(client.getQueryData(lastPageKey(context.databaseName, 42, context.connectionId))).toBe(1);
  await save();
  expect(client.getQueryData(lastPageKey(context.databaseName, 42, context.connectionId))).toBe(6);
  expect(scopes).toEqual([
    expect.objectContaining({ databaseName: context.databaseName, connectionId: "original" }),
  ]);
});

it("替换同名连接后原件从新库页码初始化，旧缓存不再触发错误翻页写回", async () => {
  if (!boundary.pdf) throw new Error("PDF 夹具尚未就绪");
  boundary.pdf = { ...boundary.pdf, lastPage: 6 };
  client.setQueryData(lastPageKey(context.databaseName, 42, context.connectionId), 6);
  await render();
  expect(boundary.reader?.initialPosition?.page).toBe(6);
  vi.useFakeTimers();
  boundary.pdf = { ...boundary.pdf, lastPage: 1 };
  boundary.context.mockResolvedValue({ ...context, connectionId: "replacement" });
  await act(async () => rememberDatabaseConnection({ ...context, connectionId: "replacement" }));
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
  }
  expect(boundary.reader?.initialPosition?.page).toBe(1);
  await act(async () => {
    boundary.reader?.onPositionChange?.({ page: 1, y: 0 });
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(boundary.recordPage).not.toHaveBeenCalled();
  expect(client.getQueryData(lastPageKey(context.databaseName, 42, "replacement"))).toBe(1);
});
