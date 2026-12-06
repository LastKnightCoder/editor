// @vitest-environment node
import { existsSync } from "node:fs";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { processOnlineVideo } from "../source-converters";

const wire = vi.hoisted(() => ({ ensure: vi.fn(), release: vi.fn() }));
vi.mock("../../database", () => ({ default: {} }));
vi.mock("../../tables/content", () => ({ default: {} }));
vi.mock("../../../services/content-conversion", () => ({ getMarkdownText: vi.fn() }));
vi.mock("../../vl-material-resource", () => ({ buildMaterialResourceMarkdown: vi.fn() }));
vi.mock("../../../services/library-storage/host", () => ({
  libraryRegistry: { location: () => ({ name: "test", locationId: "test" }) },
  libraryExecution: { run: (_name: string, _id: string, run: () => unknown) => run() },
}));
vi.mock("../../online-video-cache", () => ({
  ensureOnlineVideoMedia: wire.ensure,
  getOnlineVideoCacheStatus: async () => null,
  onlineVideoCacheId: async () => "stable-quality-identity",
  releaseOnlineVideoMedia: wire.release,
}));
vi.mock("electron-log", () => ({ default: { info: vi.fn() } }));

let directory: string;
beforeEach(async () => {
  vi.clearAllMocks();
  directory = await mkdtemp(join(tmpdir(), "tau-stream-index-"));
  wire.release.mockImplementation((id: string) => rm(join(directory, id), { force: true }));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it("相同音频在不同临时路径和提取时间下复用身份，内容改变时作废身份", async () => {
  const identities: string[] = [];
  const manager = {
    processingStatus: new Map(),
    emit: vi.fn(),
    processMediaResource: vi.fn(async (_path, _id, _title, _db, identity) => {
      identities.push(identity);
      return "transcript";
    }),
  };
  for (const [id, content, modified] of [
    ["one.mp3", "same audio", 1],
    ["two.mp3", "same audio", 2],
    ["three.mp3", "changed audio", 3],
  ] as const) {
    const localPath = join(directory, id);
    await writeFile(localPath, content);
    await utimes(localPath, modified, modified);
    wire.ensure.mockResolvedValueOnce({
      localPath,
      mediaKind: "audio",
      temporary: true,
      temporaryId: id,
    });
    await processOnlineVideo(manager, 1, "provider", '{"id":"video"}', "Video", "test");
    expect(existsSync(localPath)).toBe(false);
  }
  expect(identities[0]).toBe(identities[1]);
  expect(identities[2]).not.toBe(identities[0]);
});

it("索引处理失败时仍释放临时音频", async () => {
  const localPath = join(directory, "failed.mp3");
  await writeFile(localPath, "audio");
  wire.ensure.mockResolvedValueOnce({
    localPath,
    mediaKind: "audio",
    temporary: true,
    temporaryId: "failed.mp3",
  });
  const manager = {
    processingStatus: new Map(),
    emit: vi.fn(),
    processMediaResource: vi.fn(async () => {
      throw new Error("index unavailable");
    }),
  };
  await expect(
    processOnlineVideo(manager, 1, "provider", '{"id":"video"}', "Video", "test")
  ).rejects.toThrow("index unavailable");
  expect(existsSync(localPath)).toBe(false);
});
