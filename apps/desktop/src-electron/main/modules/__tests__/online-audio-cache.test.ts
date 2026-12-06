import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { libraryExecution } from "../../services/library-storage/host";
import { pluginAudioRelay } from "../../services/plugin-video";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("../../services/library-storage/host", () => ({ libraryExecution: { paths: vi.fn() } }));
vi.mock("../../services/library-storage/request", () => ({ libraryRequestHandler: vi.fn() }));
vi.mock("../../services/plugin-video", () => ({ pluginAudioRelay: { call: vi.fn() } }));

import { onlineAudioCacheId, ensureOnlineAudio } from "../online-audio-cache";

describe("onlineAudioCacheId", () => {
  // 插件每次 resolve 返回的引用键顺序可能不同，缓存不能因此重复下载
  it("同一提供方的同一引用不论键顺序都落到同一缓存", () => {
    expect(onlineAudioCacheId({ providerId: "xiaoyuzhou", ref: { eid: "a", season: 2 } })).toBe(
      onlineAudioCacheId({ providerId: "xiaoyuzhou", ref: { season: 2, eid: "a" } })
    );
  });

  it("不同提供方的相同引用是不同缓存", () => {
    expect(onlineAudioCacheId({ providerId: "a", ref: { id: "1" } })).not.toBe(
      onlineAudioCacheId({ providerId: "b", ref: { id: "1" } })
    );
  });
});

it("音频缓存下载拒绝回环地址，不能绕过播放代理的目标校验", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-audio-download-"));
  vi.mocked(libraryExecution.paths).mockReturnValue({ location: { root } } as never);
  vi.mocked(pluginAudioRelay.call).mockResolvedValue({
    url: "http://127.0.0.1/private",
    headers: { "X-API-Key": "synthetic" },
  } as never);
  const unsafeFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("private data"));
  try {
    await expect(
      ensureOnlineAudio({ providerId: "cloud", ref: { id: "private" } })
    ).rejects.toMatchObject({ code: "destination" });
    expect(unsafeFetch).not.toHaveBeenCalled();
  } finally {
    unsafeFetch.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
