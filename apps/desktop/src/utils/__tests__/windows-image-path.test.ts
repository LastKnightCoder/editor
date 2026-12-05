import { win32, posix } from "node:path";
import { File as NodeFile } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMarkdownProcessor } from "@tau/markdown";
import { paragraphCodec } from "@tau/editor/markdown";
import { mediaMarkdownCodecs } from "@tau/editor/extensions/media/markdown";
import { copyFileToLocal, remoteResourceToLocal } from "../resouce";
import { resolveLocalMediaPath, toLocalMediaPreviewUrl } from "../localMediaPath";

const mocks = vi.hoisted(() => ({
  home: "C:\\Users\\Administrator",
  editor: "C:\\Users\\Administrator\\.editor",
  sep: "\\",
  writeBinaryFile: vi.fn(),
  files: new Map<string, Uint8Array>(),
  remoteMappings: new Map<string, string>(),
  readBinaryFile: vi.fn(),
  convertFileSrc: vi.fn(async (path: string) => `preview:${path}`),
  fetch: vi.fn(),
}));

vi.mock("@/electron", () => ({
  invoke: async (channel: string, ...args: unknown[]) => {
    if (channel === "module-init:init-module") return { success: true };
    if (channel === "sync:file-write") {
      const [path, offset, bytes] = args as [string, number, Uint8Array];
      const previous = offset === 0 ? new Uint8Array() : mocks.files.get(path);
      const content = new Uint8Array(Math.max(previous?.length ?? 0, offset + bytes.length));
      if (previous) content.set(previous);
      content.set(bytes, offset);
      mocks.files.set(path, content);
      return;
    }
    throw new Error(`测试未实现文件通道：${channel}`);
  },
}));

vi.mock("@/commands", () => ({
  getEditorDir: async () => mocks.editor,
  getHomeDir: async () => mocks.home,
  getSep: async () => mocks.sep,
  pathExists: async (path: string) => mocks.files.has(path),
  createDir: vi.fn(),
  writeBinaryFile: mocks.writeBinaryFile,
  generateCacheKey: async () => "han-cishi-timeline_2d52c36",
  getFileBaseName: async () => "fixture.pdf",
  readTextFile: async () => "{}",
  writeTextFile: vi.fn(),
  desktopFetch: mocks.fetch,
}));
vi.mock("@/commands/file", () => ({
  getEditorDir: async () => mocks.editor,
  getHomeDir: async () => mocks.home,
  getDirectoryName: async () => "C:\\notes",
  getFileExtension: async () => ".png",
  readBinaryFile: mocks.readBinaryFile,
  convertFileSrc: mocks.convertFileSrc,
  getSep: async () => mocks.sep,
  pathExists: async (path: string) => mocks.files.has(path),
  createDir: vi.fn(),
  writeBinaryFile: mocks.writeBinaryFile,
}));
vi.mock("@/commands/library-storage", () => ({
  getRemoteResourceMapping: async (url: string) => mocks.remoteMappings.get(url) ?? null,
  rememberRemoteResource: async (url: string, path: string) => {
    mocks.remoteMappings.set(url, path);
  },
  readLibraryFileContext: async () => ({
    directory: mocks.editor,
    home: mocks.home,
    locationId: "fixture-location",
    databaseName: "fixture.db",
    connectionId: "fixture-connection",
  }),
}));
vi.mock("@/commands/extra", () => ({
  resolvePath: async (value: string) => (mocks.sep === "\\" ? win32 : posix).normalize(value),
}));

const processor = createMarkdownProcessor({ codecs: [paragraphCodec, ...mediaMarkdownCodecs] });
const imageName = "han-cishi-timeline_2d52c36.png";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("File", NodeFile);
  mocks.files.clear();
  mocks.remoteMappings.clear();
  mocks.writeBinaryFile.mockImplementation(async (path: string, bytes: Uint8Array) => {
    mocks.files.set(path, bytes);
  });
  mocks.readBinaryFile.mockImplementation(async (path: string) => {
    const bytes = mocks.files.get(path);
    if (!bytes) throw new Error(`测试文件不存在：${path}`);
    return bytes;
  });
  mocks.home = "C:\\Users\\Administrator";
  mocks.editor = `${mocks.home}\\.editor`;
  mocks.sep = "\\";
  mocks.fetch.mockImplementation(async () => new Response(Uint8Array.of(37, 80, 68, 70)));
});
afterEach(() => vi.unstubAllGlobals());

// PDF 曾把本地上传结果存进远程地址，打开时误入 fetch，报 TypeError: fetch failed。
describe("资源下载入口的本地路径", () => {
  it.each([
    [
      "~/.editor/resources/fixture.pdf",
      "C:\\Users\\Administrator\\.editor\\resources\\fixture.pdf",
    ],
    ["D:/papers/fixture.pdf", "D:\\papers\\fixture.pdf"],
    [
      "http://localhost:24678/libraries/fixture-location/resources/fixture.pdf",
      "C:\\Users\\Administrator\\.editor\\resources\\fixture.pdf",
    ],
    ["ltoh:///D%3A/papers/a%20b.pdf", "D:\\papers\\a b.pdf"],
    ["file:///D:/papers/a%20b.pdf", "D:\\papers\\a b.pdf"],
    ["\\\\server\\papers\\fixture.pdf", "\\\\server\\papers\\fixture.pdf"],
  ])("直接定位文件，不发起下载：%s", async (reference, expected) => {
    expect(await remoteResourceToLocal(reference)).toBe(expected);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.writeBinaryFile).not.toHaveBeenCalled();
  });

  it("其他库的挂载地址不能被下载进当前库缓存", async () => {
    await expect(
      remoteResourceToLocal("http://localhost:24678/libraries/other-library/resources/fixture.pdf")
    ).rejects.toThrow();
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.writeBinaryFile).not.toHaveBeenCalled();
  });

  it("远程 PDF 的响应字节仍写入本地缓存", async () => {
    const url = "https://files.test/fixture.pdf";
    const cached = await remoteResourceToLocal(url);
    expect(mocks.fetch).toHaveBeenCalledWith(url, expect.objectContaining({ method: "GET" }));
    expect(mocks.writeBinaryFile).toHaveBeenCalledWith(cached, Uint8Array.of(37, 80, 68, 70));
  });

  it("下载接口无后缀或带服务端后缀时，缓存保留附件文件名的扩展名", async () => {
    for (const url of ["https://files.test/download?id=42", "https://files.test/download.php"]) {
      const path = await remoteResourceToLocal(url, "报告.PDF");
      expect(win32.extname(path)).toBe(".pdf");
      expect(mocks.files.get(path)).toEqual(Uint8Array.of(37, 80, 68, 70));
      expect(await remoteResourceToLocal(url, "报告.PDF")).toBe(path);
    }
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["", ".php"])("旧缓存补齐附件扩展名后可离线复用，保留原文件：%s", async suffix => {
    const url = "https://files.test/download?id=42";
    const oldPath = `${mocks.editor}\\remote-resources\\cached${suffix}`;
    const bytes = Uint8Array.of(37, 80, 68, 70);
    mocks.files.set(oldPath, bytes);
    mocks.remoteMappings.set(url, oldPath);
    const path = await remoteResourceToLocal(url, "报告.pdf");
    expect(win32.extname(path)).toBe(".pdf");
    expect(mocks.files.get(path)).toEqual(bytes);
    expect(mocks.files.get(oldPath)).toEqual(bytes);
    expect(await remoteResourceToLocal(url, "报告.pdf")).toBe(path);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.writeBinaryFile).toHaveBeenCalledTimes(1);
  });
});

describe("Windows 本地图片引用", () => {
  it.each([
    ["C:\\Users\\Administrator", "\\"],
    ["C:/Users/Administrator", "\\"],
    ["/Users/test", "/"],
  ])("保存后经过 Markdown 仍能定位原文件：%s", async (home, sep) => {
    mocks.home = home;
    mocks.sep = sep;
    mocks.editor = `${home}${sep}.editor`;
    const bytes = new Uint8Array([1, 2, 3]);
    const file = new File([bytes], imageName);
    const reference = await copyFileToLocal(file);
    expect(reference).toMatch(/^~\/\.editor\/resources\/[^/]+\.png$/);
    const written = [...mocks.files][0];
    expect(written[1]).toEqual(bytes);

    const markdown = processor.getMarkdown([
      { type: "image", url: reference, children: [{ type: "formatted", text: "" }] },
    ]);
    const [image] = processor.importFromMarkdown(markdown);
    if (image.type !== "image") throw new Error("Markdown 应还原为图片节点");
    const path = await resolveLocalMediaPath(image.url);
    const pathApi = sep === "\\" ? win32 : posix;
    expect(path).toBe(pathApi.normalize(written[0]));
    expect(await toLocalMediaPreviewUrl(path)).toEqual({
      url: `preview:${path}`,
      method: "app-protocol",
    });
    expect(mocks.readBinaryFile).not.toHaveBeenCalled();
  });

  it.each([
    `~\\.editor\\resources\\${imageName}`,
    `~.editor\\resources\\${imageName}`,
    `~.editor/resources/${imageName}`,
    `~/.editor/resources/${imageName}`,
  ])("已有引用恢复到应用资源目录：%s", async reference => {
    const expected = `${mocks.editor}\\resources\\${imageName}`;
    expect(await resolveLocalMediaPath(reference)).toBe(expected);
    const [image] = processor.importFromMarkdown(`![图片](${reference})`);
    if (image.type !== "image") throw new Error("Markdown 应还原为图片节点");
    expect(await resolveLocalMediaPath(image.url)).toBe(expected);
  });

  it("用户目录末尾已有分隔符时仍能正确展开", async () => {
    mocks.home += "\\";
    expect(await resolveLocalMediaPath(`~.editor/resources/${imageName}`)).toBe(
      `${mocks.editor}\\resources\\${imageName}`
    );
  });

  it.each([
    "https://images.test/a.png?signature=%5C.foo",
    "data:image/png;base64,AQID",
    "blob:https://images.test/id",
  ])("直接资源地址保持不变：%s", async reference => {
    expect(await resolveLocalMediaPath(reference)).toBe(reference);
  });

  it("HOME外的库解析旧静态地址，重复文件名不会覆盖上一份附件", async () => {
    mocks.editor = "D:\\资料库\\独立目录";
    expect(await resolveLocalMediaPath("http://localhost:24678/resources/中文%20100%25.png")).toBe(
      "D:\\资料库\\独立目录\\resources\\中文 100%.png"
    );
    const bytes = new Uint8Array([1, 2, 3]);
    const file = new File([bytes], imageName);
    const first = await copyFileToLocal(file);
    const second = await copyFileToLocal(file);
    expect(first).not.toBe(second);
    const firstPath = await resolveLocalMediaPath(first);
    const secondPath = await resolveLocalMediaPath(second);
    expect(firstPath).not.toBe(secondPath);
    expect(mocks.files.get(firstPath)).toEqual(bytes);
    expect(mocks.files.get(secondPath)).toEqual(bytes);
  });

  it.each([
    ["C:\\Users\\Administrator\\.editor", "\\"],
    ["/Users/test/.editor", "/"],
  ])("协作缓存经文件通道生成预览，不请求被禁止的静态目录：%s", async (editor, sep) => {
    mocks.editor = editor;
    const path = `${editor}${sep}collaboration${sep}assets${sep}local%3Aid${sep}image.png`;
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:local-image");
    const original = URL.createObjectURL;
    URL.createObjectURL = createObjectURL;
    mocks.readBinaryFile.mockResolvedValue(new Uint8Array([1, 2, 3]));
    try {
      expect(await toLocalMediaPreviewUrl(path)).toEqual({
        url: "blob:local-image",
        method: "blob",
      });
      expect(mocks.readBinaryFile).toHaveBeenCalledWith(path);
      expect(mocks.convertFileSrc).not.toHaveBeenCalled();
      expect(createObjectURL.mock.calls[0][0]).toMatchObject({ type: "image/png" });
    } finally {
      URL.createObjectURL = original;
    }
  });
});
