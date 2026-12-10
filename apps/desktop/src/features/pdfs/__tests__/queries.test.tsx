import { File as NodeFile } from "node:buffer";
import { posix } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import useSettingStore, { EImageBed } from "@/stores/useSettingStore";
import type { Pdf } from "@/types";
import { rememberDatabaseConnection } from "@/services/command-context";
import { queryClient } from "@/queryClient";
import { toEntry } from "../model";
import { resolvePdfPath, usePdfActions } from "../queries";

const boundary = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  create: vi.fn<(input: Omit<Pdf, "id" | "createTime" | "updateTime">) => Promise<Pdf>>(),
  import: vi.fn<typeof import("@/commands/pdf").importPdf>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  update: vi.fn(),
  upload: vi.fn(),
  findByHash: vi.fn<(hashes: string[]) => Promise<{ hash: string; id: number }[]>>(),
  batchUpdate: vi.fn(),
  patchMeta: vi.fn(),
  saveThumbnail: vi.fn(),
  inspect: vi.fn<
    (bytes: Uint8Array) => Promise<{
      image: Uint8Array | null;
      pageCount: number | null;
      metadata: { title: string | null; author: string | null };
    }>
  >(),
}));
vi.mock("@/electron", async importOriginal => ({
  ...(await importOriginal<typeof import("@/electron")>()),
  on: (channel: string, listener: (...args: unknown[]) => void) =>
    boundary.listeners.set(channel, listener),
  invoke: vi.fn(),
}));
vi.mock("@/commands", async () => ({
  ...(await import("@/commands/ebook")),
  getEditorDir: async () => "/home/test/.editor",
  getSep: async () => "/",
  pathExists: async () => true,
  writeBinaryFile: async (path: string, bytes: Uint8Array) => {
    boundary.files.set(path, bytes);
  },
  readBinaryFile: async (path: string) => {
    const bytes = boundary.files.get(path);
    if (!bytes) throw new Error(`文件不存在：${path}`);
    return bytes;
  },
  createPdf: boundary.create,
  importPdf: boundary.import,
  removeFile: async (path: string) => {
    boundary.files.delete(path);
  },
  updatePdf: boundary.update,
  findPdfsByHash: boundary.findByHash,
  batchUpdatePdfs: boundary.batchUpdate,
  patchPdfMeta: boundary.patchMeta,
  removePdf: vi.fn(),
  renamePdfTag: vi.fn(),
  deletePdfTag: vi.fn(),
  savePdfThumbnail: boundary.saveThumbnail,
  getFileBaseName: async (value: string) => posix.basename(value),
}));
vi.mock("@/commands/file", () => ({
  getHomeDir: async () => "/home/test",
  getSep: async () => "/",
  pathExists: async () => true,
  createDir: vi.fn(),
  writeBinaryFile: async (path: string, bytes: Uint8Array) => {
    boundary.files.set(path, bytes);
  },
  readBinaryFile: async (path: string) => {
    const bytes = boundary.files.get(path);
    if (!bytes) throw new Error(`文件不存在：${path}`);
    return bytes;
  },
}));
vi.mock("@/commands/library-storage", () => ({
  readLibraryFileContext: async () => ({
    directory: "/home/test/.editor",
    home: "/home/test",
    locationId: "fixture-location",
    databaseName: "fixture.db",
    connectionId: "fixture-connection",
    historicalDirectories: [],
  }),
  getRemoteResourceMapping: async () => null,
  rememberRemoteResource: vi.fn(),
}));
vi.mock("@/commands/extra", () => ({
  resolvePath: async (value: string) => posix.normalize(value),
}));
vi.mock("@/services/chunkedSync", () => ({
  writeBlobToLocalFile: async (path: string, blob: Blob) => {
    boundary.files.set(path, new Uint8Array(await blob.arrayBuffer()));
  },
}));
vi.mock("@/commands/plugin-local", () => ({ uploadPluginResource: boundary.upload }));
vi.mock("../thumbnails", () => ({
  saveThumbnailFromBytes: async () => undefined,
  inspectPdfForImport: boundary.inspect,
}));
vi.mock("@tau/ui", () => ({
  toast: { loading: vi.fn(), resolve: vi.fn(), dismiss: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

const initial = structuredClone(useSettingStore.getState().setting);
const bytes = Uint8Array.of(37, 80, 68, 70);
let actions: ReturnType<typeof usePdfActions>;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;

function Probe() {
  actions = usePdfActions();
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("File", NodeFile);
  boundary.files.clear();
  boundary.create.mockImplementation(async input => ({
    ...input,
    id: 14,
    createTime: 1,
    updateTime: 1,
  }));
  boundary.upload.mockResolvedValue("https://files.test/paper.pdf");
  boundary.import.mockImplementation(async input => ({
    pdf: await boundary.create(input),
    created: true,
  }));
  boundary.batchUpdate.mockResolvedValue({ updatedIds: [7], skippedIds: [] });
  boundary.findByHash.mockResolvedValue([]);
  boundary.inspect.mockResolvedValue({
    image: null,
    pageCount: null,
    metadata: { title: null, author: null },
  });
  const setting = structuredClone(initial);
  setting.database.active = "fixture.db";
  useSettingStore.setState({ setting });
  rememberDatabaseConnection({ databaseName: "fixture.db", connectionId: "fixture-connection" });
  client = new QueryClient();
  host = document.createElement("div");
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>
    )
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  queryClient.clear();
  host.remove();
  useSettingStore.setState({ setting: initial });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function configureRemoteUpload() {
  useSettingStore.setState({
    setting: {
      ...initial,
      imageBed: {
        ...initial.imageBed,
        active: EImageBed.Plugin,
        plugin: { id: "test.upload", configurations: { "test.upload": { bucket: "papers" } } },
      },
    },
  });
}

// 已记住的上传偏好不能让未配置远程存储的用户再次创建“远程地址为本地路径”的记录。
it.each([EImageBed.Local, EImageBed.Plugin])(
  "未配置远程上传时，即使请求上传也保存可读取的本地 PDF：%s",
  async active => {
    useSettingStore.setState({
      setting: {
        ...initial,
        imageBed: {
          ...initial.imageBed,
          active,
          plugin: { id: "test.upload", configurations: {} },
        },
      },
    });
    await actions.importFiles(
      [{ file: new File([bytes], "paper.pdf", { type: "application/pdf" }) }],
      true
    );
    const pdf = await boundary.create.mock.results[0]?.value;
    if (!pdf) throw new Error("PDF 未创建");
    expect(pdf).toMatchObject({ isLocal: true, remoteUrl: "" });
    expect(boundary.files.get(await resolvePdfPath(pdf))).toEqual(bytes);
    expect(boundary.upload).not.toHaveBeenCalled();
  }
);

it("选用已配置的远程存储后，将上传结果保存为远程 PDF", async () => {
  configureRemoteUpload();
  await actions.importFiles(
    [{ file: new File([bytes], "paper.pdf", { type: "application/pdf" }) }],
    true
  );
  const pdf = await boundary.create.mock.results[0]?.value;
  expect(pdf).toMatchObject({
    isLocal: false,
    filePath: "",
    remoteUrl: "https://files.test/paper.pdf",
  });
  expect(boundary.upload).toHaveBeenCalledWith(
    expect.objectContaining({
      pluginId: "test.upload",
      config: { bucket: "papers" },
      file: expect.objectContaining({ content: bytes, mimeType: "application/pdf" }),
    }),
    expect.any(AbortSignal)
  );
});

it("旧记录把本地路径标成远程时，仍能定位原 PDF 文件", async () => {
  const path = "/home/test/.editor/resources/paper.pdf";
  boundary.files.set(path, bytes);
  const resolved = await resolvePdfPath({
    id: 14,
    fileName: "paper.pdf",
    filePath: "",
    isLocal: false,
    remoteUrl: "~/.editor/resources/paper.pdf",
    tags: [],
    category: "",
    createTime: 1,
    updateTime: 1,
  });
  expect(resolved).toBe(path);
  expect(boundary.files.get(resolved)).toEqual(bytes);
});

it("上传结果是本地路径时，保留原 PDF 记录与文件", async () => {
  configureRemoteUpload();
  const pdf: Pdf = {
    id: 14,
    fileName: "paper.pdf",
    filePath: "/home/test/.editor/resources/paper.pdf",
    isLocal: true,
    remoteUrl: "",
    tags: [],
    category: "",
    createTime: 1,
    updateTime: 1,
  };
  boundary.files.set(pdf.filePath, bytes);
  boundary.upload.mockResolvedValue("~/.editor/resources/paper.pdf");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await actions.uploadToCloud(
    toEntry({
      ...pdf,
      annotationCount: 0,
      fileMissing: false,
      thumbnailPath: null,
      thumbnailVersion: null,
    })
  );
  expect(boundary.update).not.toHaveBeenCalled();
  expect(boundary.files.get(pdf.filePath)).toEqual(bytes);
});

// 同一份讲义从不同文件夹再导一次：不能出现两条记录，新文件夹对应的标签要并到原条目上
it("内容已在库里的不重复建，标签追加到已有条目；同批重复的只建一份", async () => {
  boundary.findByHash.mockImplementation(async hashes => [{ hash: hashes[0], id: 7 }]);
  const other = Uint8Array.of(1, 2, 3);
  let foundExisting = false;
  boundary.findByHash.mockImplementation(async hashes => {
    if (foundExisting) return [];
    foundExisting = true;
    return [{ hash: hashes[0], id: 7 }];
  });
  const pdf = (content: Uint8Array<ArrayBuffer>, name: string) =>
    new File([content], name, { type: "application/pdf" });
  const result = await actions.importFiles(
    [
      { file: pdf(bytes, "lec04.pdf"), tags: ["课程/机器学习"] },
      { file: pdf(other, "ps3.pdf"), tags: ["课程/作业"] },
      { file: pdf(other, "ps3 copy.pdf"), tags: ["课程/作业"] },
    ],
    false
  );
  expect(result).toMatchObject({ added: 1, merged: 2 });
  expect(boundary.create).toHaveBeenCalledTimes(1);
  expect(boundary.create.mock.calls[0][0]).toMatchObject({
    fileName: "ps3.pdf",
    tags: ["课程/作业"],
  });
  expect(boundary.batchUpdate).toHaveBeenCalledWith({ ids: [7], addTags: ["课程/机器学习"] });
});

it("导入时预读并清洗内置元信息，有效标题作者落库、模板噪声过滤", async () => {
  boundary.inspect
    .mockResolvedValueOnce({
      image: Uint8Array.of(9, 8),
      pageCount: 12,
      metadata: { title: "Attention Is All You Need", author: "Ashish Vaswani" },
    })
    .mockResolvedValueOnce({
      image: null,
      pageCount: null,
      metadata: { title: "Microsoft Word - lec04.docx", author: "Admin" },
    });
  const first = Uint8Array.of(37, 80, 68, 70, 1);
  const second = Uint8Array.of(37, 80, 68, 70, 2);
  await actions.importFiles(
    [
      { file: new File([first], "1706.03762.pdf", { type: "application/pdf" }) },
      { file: new File([second], "lec04.pdf", { type: "application/pdf" }) },
    ],
    false
  );
  expect(boundary.create.mock.calls[0][0]).toMatchObject({
    title: "Attention Is All You Need",
    author: "Ashish Vaswani",
  });
  expect(boundary.saveThumbnail).toHaveBeenCalledWith(14, Uint8Array.of(9, 8), 12);
  expect(boundary.create.mock.calls[1][0]).toMatchObject({
    title: null,
    author: null,
  });
});

// 改元数据 / 标签时只能失效列表与详情，绝不能失效 ["pdfs", "file", ...] 导致保活阅读器重读整份 PDF 字节
it("patchMeta 与 batchUpdate 不失效阅读器文件字节缓存", async () => {
  client.setQueryData(["pdfs", "library", "fixture.db"], []);
  client.setQueryData(["pdfs", "detail", "fixture.db", 14], { id: 14 });
  client.setQueryData(["pdfs", "file", "fixture.db", 14, 1], { bytes, resolvedPath: "/a.pdf" });

  await actions.patchMeta(14, { title: "新标题" });
  expect(client.getQueryState(["pdfs", "library", "fixture.db"])?.isInvalidated).toBe(true);
  expect(client.getQueryState(["pdfs", "detail", "fixture.db", 14])?.isInvalidated).toBe(true);
  expect(client.getQueryState(["pdfs", "file", "fixture.db", 14, 1])?.isInvalidated).toBe(false);
});

it("前一份文件处理完成前不读取后一份文件，预读失败也不丢掉后续文件", async () => {
  const first = new File([bytes], "first.pdf");
  const second = new File([Uint8Array.of(9)], "second.pdf");
  const readSecond = vi.spyOn(second, "arrayBuffer");
  let entered!: () => void, release!: () => void;
  const inspecting = new Promise<void>(resolve => {
    entered = resolve;
  });
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  boundary.inspect.mockImplementationOnce(async () => {
    entered();
    await gate;
    throw new Error("损坏的文件");
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const pending = actions.importFiles([{ file: first }, { file: second }], false);
  await inspecting;
  expect(readSecond).not.toHaveBeenCalled();
  release();
  expect(await pending).toMatchObject({ added: 1, merged: 0 });
  const saved = await boundary.create.mock.results[0].value;
  expect(saved.fileName).toBe("second.pdf");
});

it("并发请求被主进程判为重复时保留原文件并清理本次多复制的文件", async () => {
  const original: Pdf = {
    id: 7,
    tags: ["课程"],
    isLocal: true,
    category: "",
    fileName: "original.pdf",
    filePath: "/home/test/.editor/resources/original.pdf",
    remoteUrl: "",
    createTime: 1,
    updateTime: 1,
  };
  boundary.files.set(original.filePath, bytes);
  boundary.import.mockResolvedValue({ pdf: original, created: false });
  const result = await actions.importFiles(
    [{ file: new File([bytes], "copy.pdf"), tags: ["论文"] }],
    false
  );
  expect(result).toEqual({ createdIds: [], added: 0, merged: 1 });
  expect([...boundary.files.entries()]).toEqual([[original.filePath, bytes]]);
});

it.each(["fixture", "fixture.db"])(
  "库级广播兼容后缀并仅刷新对应库的元数据：%s",
  async databaseName => {
    const keys = [
      ["pdfs", "library", "fixture"],
      ["pdfs", "detail", "fixture.db", 7],
      ["pdfs", "library", "other.db"],
      ["pdfs", "file", "fixture.db", 7, 1],
      ["pdfs", "annotations", "fixture.db", 7],
      ["pdfs", "bookmarks", "fixture.db", 7],
    ];
    for (const key of keys) queryClient.setQueryData(key, []);
    const notify = boundary.listeners.get("pdf:changed");
    if (!notify) throw new Error("PDF 库级变更订阅未注册");
    notify({}, { databaseName });
    expect(keys.map(key => queryClient.getQueryState(key)?.isInvalidated)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  }
);
