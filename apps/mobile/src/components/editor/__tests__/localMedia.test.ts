import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockConvertFileSrc,
  mockAppDataDir,
  mockRemoteResourceToLocal,
  mockReadResourceBytes,
  mockResolveLibraryResource,
} = vi.hoisted(() => ({
  mockResolveLibraryResource: vi.fn(async (): Promise<string> => {
    throw new Error("RESOURCE_PENDING");
  }),
  mockConvertFileSrc: vi.fn(async (path: string) => `asset://${path}`),
  mockAppDataDir: vi.fn(async () => "/app/data/"),
  mockRemoteResourceToLocal: vi.fn(
    async (url: string) => `/app/data/.editor/remote-resources/${encodeURIComponent(url)}`
  ),
  // 默认失败：走 asset protocol 回退（与旧行为一致）；blob 通道用例单独覆盖
  mockReadResourceBytes: vi.fn(async (_path: string): Promise<string> => {
    throw new Error("MOCK_UNAVAILABLE");
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: mockConvertFileSrc,
}));

vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: mockAppDataDir,
}));

vi.mock("../../../services/tauri", () => ({
  remoteResourceToLocal: mockRemoteResourceToLocal,
  readResourceBytes: mockReadResourceBytes,
  resolveLibraryResource: mockResolveLibraryResource,
}));

import { isDirectMediaSource, resolveLocalMediaSource } from "../localMedia";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import LocalImage from "../LocalImage";

afterEach(() => vi.useRealTimers());

describe("localMedia", () => {
  it("资料库图片缺字节时保留等待，原组件在分片就绪后显示且卸载停止重试", async () => {
    vi.useFakeTimers();
    const reference = `tau-resource:${"a".repeat(64)}`;
    mockResolveLibraryResource.mockRejectedValueOnce(new Error("RESOURCE_PENDING"));
    const container = document.createElement("div"),
      root = createRoot(container);
    try {
      await act(async () => root.render(createElement(LocalImage, { url: reference })));
      expect(container.querySelector("img")?.getAttribute("src")).toBeNull();
      mockResolveLibraryResource.mockResolvedValue("/app/data/.editor/replica-resources/image.png");
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(container.querySelector("img")?.getAttribute("src")).toBe(
        "asset:///app/data/.editor/replica-resources/image.png"
      );
      mockResolveLibraryResource.mockRejectedValue(new Error("RESOURCE_PENDING"));
      await act(async () =>
        root.render(createElement(LocalImage, { url: `tau-resource:${"b".repeat(64)}` }))
      );
    } finally {
      await act(async () => root.unmount());
    }
    const requests = mockResolveLibraryResource.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(mockResolveLibraryResource.mock.calls.length).toBe(requests);
  });

  it("协作图片先经所属会话解析，再读取本地缓存文件", async () => {
    const reference = "tau-collab-asset:11111111-1111-4111-8111-111111111111";
    const resolveResource = vi.fn(async () => "/app/data/.editor/collaboration/assets/image.png");
    expect(await resolveLocalMediaSource(reference, { resolveResource })).toBe(
      "asset:///app/data/.editor/collaboration/assets/image.png"
    );
    expect(resolveResource).toHaveBeenCalledWith(reference);
    expect(mockRemoteResourceToLocal).not.toHaveBeenCalledWith(reference);
    await expect(resolveLocalMediaSource(reference)).rejects.toThrow("所属文档");
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("http(s) 资源应下载到本地后转换为 asset URL", async () => {
    await expect(resolveLocalMediaSource("https://example.com/a.png")).resolves.toBe(
      "asset:///app/data/.editor/remote-resources/https%3A%2F%2Fexample.com%2Fa.png"
    );
    await expect(resolveLocalMediaSource("http://example.com/a.mp3")).resolves.toBe(
      "asset:///app/data/.editor/remote-resources/http%3A%2F%2Fexample.com%2Fa.mp3"
    );
    expect(mockRemoteResourceToLocal).toHaveBeenNthCalledWith(1, "https://example.com/a.png");
    expect(mockRemoteResourceToLocal).toHaveBeenNthCalledWith(2, "http://example.com/a.mp3");
    expect(mockConvertFileSrc).toHaveBeenNthCalledWith(
      1,
      "/app/data/.editor/remote-resources/https%3A%2F%2Fexample.com%2Fa.png"
    );
    expect(mockConvertFileSrc).toHaveBeenNthCalledWith(
      2,
      "/app/data/.editor/remote-resources/http%3A%2F%2Fexample.com%2Fa.mp3"
    );
  });

  it("http(s) 下载失败时应回退原 URL", async () => {
    mockRemoteResourceToLocal.mockRejectedValueOnce(
      new Error("REMOTE_RESOURCE_DOWNLOAD_FAILED:timeout")
    );
    await expect(resolveLocalMediaSource("https://example.com/fail.png")).resolves.toBe(
      "https://example.com/fail.png"
    );
    expect(mockConvertFileSrc).not.toHaveBeenCalled();
  });

  it("协议相对 URL 应直接返回，不走 convertFileSrc", async () => {
    await expect(resolveLocalMediaSource("//cdn.example.com/a.mp4")).resolves.toBe(
      "//cdn.example.com/a.mp4"
    );
    expect(mockConvertFileSrc).not.toHaveBeenCalled();
    expect(mockRemoteResourceToLocal).not.toHaveBeenCalled();
  });

  it("已知直链协议应直接返回", async () => {
    const sources = [
      "file:///tmp/a.png",
      "tauri://localhost/resource",
      "asset://localhost/resource",
      "data:image/png;base64,abc",
      "blob:https://example.com/abc",
      "http://asset.localhost/resource",
    ];

    for (const source of sources) {
      await expect(resolveLocalMediaSource(source)).resolves.toBe(source);
    }

    expect(mockConvertFileSrc).not.toHaveBeenCalled();
    expect(mockRemoteResourceToLocal).not.toHaveBeenCalled();
  });

  it("其他自定义 scheme 应直接返回", async () => {
    await expect(resolveLocalMediaSource("content://media/external/video/1")).resolves.toBe(
      "content://media/external/video/1"
    );
    expect(mockConvertFileSrc).not.toHaveBeenCalled();
    expect(mockRemoteResourceToLocal).not.toHaveBeenCalled();
  });

  it("~ 路径应展开 appDataDir 后再转换", async () => {
    await expect(resolveLocalMediaSource("~/.editor/resources/a.png")).resolves.toBe(
      "asset:///app/data/.editor/resources/a.png"
    );
    expect(mockConvertFileSrc).toHaveBeenCalledWith("/app/data/.editor/resources/a.png");
  });

  it("读文件命令可用时应返回 blob URL（Android 主通道）", async () => {
    const mockCreateObjectUrl = vi.fn((_blob: Blob) => "blob:mock-object-url");
    Object.defineProperty(URL, "createObjectURL", {
      value: mockCreateObjectUrl,
      configurable: true,
    });
    // 命令返回 base64 字符串（"tauri" → dGF1cmk=）
    mockReadResourceBytes.mockResolvedValueOnce(btoa("tauri"));
    try {
      await expect(resolveLocalMediaSource("~/.editor/resources/blob-case.webp")).resolves.toBe(
        "blob:mock-object-url"
      );
      expect(mockReadResourceBytes).toHaveBeenCalledWith(
        "/app/data/.editor/resources/blob-case.webp"
      );
      // base64 解码后的字节以正确的 MIME 构造 Blob
      const blob = mockCreateObjectUrl.mock.calls[0][0] as Blob;
      expect(blob.type).toBe("image/webp");
      expect(blob.size).toBe(5);
    } finally {
      delete (URL as { createObjectURL?: unknown }).createObjectURL;
    }
  });

  it("绝对路径与裸相对路径应走 convertFileSrc", async () => {
    await expect(resolveLocalMediaSource("/storage/emulated/0/a.jpg")).resolves.toBe(
      "asset:///storage/emulated/0/a.jpg"
    );
    await expect(resolveLocalMediaSource("image/a.png")).resolves.toBe("asset://image/a.png");
    expect(mockConvertFileSrc).toHaveBeenNthCalledWith(1, "/storage/emulated/0/a.jpg");
    expect(mockConvertFileSrc).toHaveBeenNthCalledWith(2, "image/a.png");
  });

  it("Windows 绝对路径不应误判为自定义 scheme", async () => {
    await expect(resolveLocalMediaSource("C:\\Users\\demo\\a.png")).resolves.toBe(
      "asset://C:\\Users\\demo\\a.png"
    );
    expect(mockConvertFileSrc).toHaveBeenCalledWith("C:\\Users\\demo\\a.png");
  });

  it("isDirectMediaSource 应识别直链协议、协议相对 URL 和自定义 scheme", () => {
    expect(isDirectMediaSource("https://example.com/a.png")).toBe(true);
    expect(isDirectMediaSource("//cdn.example.com/a.png")).toBe(true);
    expect(isDirectMediaSource("content://media/1")).toBe(true);
    expect(isDirectMediaSource("/storage/emulated/0/a.jpg")).toBe(false);
    expect(isDirectMediaSource("image/a.png")).toBe(false);
    expect(isDirectMediaSource("C:\\Users\\demo\\a.png")).toBe(false);
  });
});
