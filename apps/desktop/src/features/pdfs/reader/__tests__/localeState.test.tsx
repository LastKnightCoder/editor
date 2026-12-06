import { act, Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Descendant } from "slate";
import type { ReaderLayoutProps } from "../ReaderLayout";
import type { AnyPlugin, Kernel } from "@embedpdf/react/runtime";
import type { Note, Pdf } from "@/types";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import { rememberDatabaseConnection } from "@/services/command-context";

const boundary = vi.hoisted(() => ({
  read: vi.fn(),
  resolve: vi.fn(),
  fileContext: vi.fn(),
  statuses: vi.fn(),
  ensure: vi.fn(),
  open: vi.fn(),
  engine: {},
  layout: vi.fn<(props: ReaderLayoutProps) => void>(),
}));
vi.mock("@/commands", () => ({
  readBinaryFile: boundary.read,
  getPdfIndexStatuses: boundary.statuses,
  ensurePdfIndex: boundary.ensure,
  rebuildPdfIndex: vi.fn(),
  addPdfAnnotation: vi.fn(),
  addPdfBookmark: vi.fn(),
  getPdfAnnotations: vi.fn(),
  getPdfBookmarks: vi.fn(),
  removePdfAnnotation: vi.fn(),
  removePdfBookmark: vi.fn(),
  updatePdfAnnotation: vi.fn(),
}));
vi.mock("@/commands/library-storage", () => ({ readLibraryFileContext: boundary.fileContext }));
vi.mock("../../queries", () => ({
  useDatabaseReady: () => ({ database: "original.db", ready: true }),
  resolvePdfPath: boundary.resolve,
}));
vi.mock("../engine", () => ({
  getPdfEngine: () => boundary.engine,
}));

let capturedPlugins: AnyPlugin[] | undefined;
vi.mock("@embedpdf/react/runtime", async importOriginal => {
  const actual = await importOriginal<typeof import("@embedpdf/react/runtime")>();
  return {
    ...actual,
    // Simulate only the foreign engine host; PdfReader, file/query/index hooks, and plugin registration are real.
    Viewer: ({
      plugins,
      onReady,
      children,
    }: {
      plugins: AnyPlugin[];
      onReady?: (kernel: { documents: Pick<Kernel["documents"], "open"> }) => void;
      children?: ReactNode;
    }) => {
      capturedPlugins = plugins;
      const readyRef = useRef(onReady);
      readyRef.current = onReady;
      useEffect(() => {
        readyRef.current?.({ documents: { open: boundary.open } });
      }, []);
      const [page, setPage] = useState(7);
      return (
        <section>
          <button type="button" onClick={() => setPage(page + 1)} />
          <output>{page}</output>
          <Fragment key={page}>{children}</Fragment>
        </section>
      );
    },
    DocumentGate: ({ children }: { children?: ReactNode }) => <>{children}</>,
  };
});
vi.mock("../ReaderLayout", () => ({
  ReaderLayout: (props: ReaderLayoutProps) => {
    boundary.layout(props);
    return null;
  },
}));
vi.mock("@/services/editorKit", () => ({ getDescriptionKit: () => ({}) }));
vi.mock("@/page/PageProvider", () => ({ useOverlayDismiss: () => undefined }));
vi.mock("@tau/editor", () => ({
  Editor: ({
    initValue,
    onChange,
  }: {
    initValue: Descendant[];
    onChange: (value: Descendant[]) => void;
  }) => (
    <textarea
      value={JSON.stringify(initValue)}
      onChange={event => onChange(JSON.parse(event.target.value))}
    />
  ),
}));

import { PdfReader } from "../PdfReader";
import { NoteCard } from "../components/NoteCard";

const pdf: Pdf = {
  id: 24,
  updateTime: 1,
  createTime: 1,
  fileName: "原始文件.pdf",
  filePath: "/raw/original.pdf",
  remoteUrl: "",
  isLocal: true,
  category: "",
  tags: [],
};
const status = { pdfId: pdf.id, state: "ready", pageCount: 12, updatedAt: 1 };
const context = {
  databaseName: "original.db",
  connectionId: "locale-reader-connection",
  locationId: "locale-reader-location",
  directory: "/library",
  home: "/home",
};
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let original: string;
beforeEach(() => {
  vi.useFakeTimers();
  rememberDatabaseConnection(context);
  original = desktopLocaleSource.getSnapshot();
  capturedPlugins = undefined;
  boundary.read.mockResolvedValue(Uint8Array.of(1, 2));
  boundary.resolve.mockResolvedValue(pdf.filePath);
  boundary.fileContext.mockResolvedValue(context);
  boundary.statuses.mockResolvedValue([status]);
  boundary.ensure.mockResolvedValue(status);
  boundary.open.mockResolvedValue({});
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  desktopLocaleSource.setLocale(original);
  vi.clearAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("换语不重读文件、重建注册或重启索引，保留外部阅读实例的页码", async () => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <PdfReader pdf={pdf} />
      </QueryClientProvider>
    )
  );
  await act(async () => {
    await vi.waitFor(() => expect(boundary.ensure).toHaveBeenCalledTimes(1));
  });
  const button = host.querySelector("button");
  if (!button || !capturedPlugins) throw new Error("阅读器尚未就绪");
  act(() => button.click());
  const instance = host.querySelector("output");
  const plugins = capturedPlugins;
  const queries = client
    .getQueryCache()
    .getAll()
    .map(query => query.queryKey);
  for (const locale of ["zh-TW", "en-US"]) {
    await act(async () => desktopLocaleSource.setLocale(locale));
    expect(host.querySelector("output")).toBe(instance);
    expect(instance?.textContent).toBe("8");
    expect(capturedPlugins).toBe(plugins);
    expect(boundary.open).toHaveBeenCalledTimes(1);
    expect(boundary.read).toHaveBeenCalledExactlyOnceWith(pdf.filePath);
    expect(boundary.resolve).toHaveBeenCalledExactlyOnceWith(pdf, context);
    expect(boundary.ensure).toHaveBeenCalledTimes(1);
    expect(
      client
        .getQueryCache()
        .getAll()
        .map(query => query.queryKey)
    ).toEqual(queries);
  }
});

it("换语保留未保存批注树与编辑器实例，进行中的保存不重放", async () => {
  let finish: (() => void) | undefined;
  const save = vi.fn<(notes: Note[]) => Promise<void>>(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      })
  );
  const cancel = vi.fn();
  await act(async () =>
    root.render(<NoteCard record={null} draftPage={7} onSave={save} onCancel={cancel} />)
  );
  const editor = host.querySelector("textarea");
  if (!editor) throw new Error("批注编辑器未挂载");
  const draft = [
    { type: "paragraph", children: [{ type: "formatted", text: "用户原始笔记", bold: true }] },
  ];
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      JSON.stringify(draft)
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.focus();
  });
  for (const locale of ["zh-TW", "en-US"]) {
    await act(async () => desktopLocaleSource.setLocale(locale));
    expect(host.querySelector("textarea")).toBe(editor);
    expect(JSON.parse(editor.value)).toEqual(draft);
    expect(document.activeElement).toBe(editor);
    expect(save).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  }
  await act(async () =>
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })
    )
  );
  await act(async () => desktopLocaleSource.setLocale("zh-CN"));
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0][0].note).toEqual(draft);
  expect(save.mock.calls[0][0][0].id).toEqual(expect.any(String));
  expect(host.querySelector("textarea")).toBe(editor);
  expect(JSON.parse(editor.value)).toEqual(draft);
  if (!finish) throw new Error("保存未进入命令边界");
  await act(async () => finish?.());
  expect(save).toHaveBeenCalledTimes(1);
});

it("引擎文档子树重新挂载时读取 Viewer 外保存的最新位置", async () => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <PdfReader pdf={pdf} />
      </QueryClientProvider>
    )
  );
  await act(async () => {
    await vi.waitFor(() => expect(boundary.layout).toHaveBeenCalled());
  });
  const before = boundary.layout.mock.lastCall?.[0];
  if (!before) throw new Error("阅读器尚未就绪");
  const position = { page: 9, x: 210, y: 340, viewRotation: 90 as const };
  before.onPositionChange?.(position);
  const button = host.querySelector("button");
  if (!button) throw new Error("引擎边界尚未就绪");
  act(() => button.click());
  const after = boundary.layout.mock.lastCall?.[0];
  expect(after?.getInitialPosition?.()).toEqual(position);
});
