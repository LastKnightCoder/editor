// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { libraryRegistry, libraryExecution } from "../../services/library-storage/host";
import { libraryMediaCache } from "../library-media-cache";
import {
  downloadRemoteFile,
  buildSourceStableId,
} from "../vibe-learning-index-queue/media-download";
import type { LibraryLocation } from "@/commands/contracts/library-storage";

const state = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => path.join(state.root, "profile") } }));
vi.mock("../../utils/PathUtil", () => ({
  default: { getAppDir: () => path.join(state.root, "legacy") },
}));
let a: LibraryLocation;
let b: LibraryLocation;
let server: http.Server | undefined;
const run = <T>(location: LibraryLocation, task: () => T) =>
  libraryExecution.run(location.name, location.locationId, task);
beforeEach(async () => {
  state.root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-media-"));
  const create = async (name: string) => {
    const root = path.join(state.root, name);
    await fs.mkdir(path.join(root, "resources"), { recursive: true });
    await fs.writeFile(path.join(root, name + ".db"), "isolated fixture");
    await fs.writeFile(
      path.join(root, "library.json"),
      JSON.stringify({ format: "tau-library", version: 1, id: randomUUID(), name: name + ".db" })
    );
    return libraryRegistry.registerDirectory(root);
  };
  a = await create("A");
  b = await create("B");
});
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server!.close(() => resolve()));
    server = undefined;
  }
  expect(path.dirname(path.resolve(state.root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(state.root)).toMatch(/^tau-library-media-/);
  await fs.rm(state.root, { recursive: true, force: true });
});

describe("学习媒体缓存与临时下载的库归属", () => {
  it("两库相同处理键的内容互不覆盖，清理A不会删除B", async () => {
    const first = libraryMediaCache(a.name),
      second = libraryMediaCache(b.name);
    await Promise.all([
      first.writeTranscription("same", { text: "A result" }),
      second.writeTranscription("same", { text: "B result" }),
    ]);
    expect(await first.readTranscription("same")).toEqual({ text: "A result" });
    expect(await second.readTranscription("same")).toEqual({ text: "B result" });
    await first.clearAll();
    expect(await second.readTranscription("same")).toEqual({ text: "B result" });
    expect(
      await fs.readFile(
        path.join(b.root, "cache/vibe-learning-media/transcription/same.json"),
        "utf8"
      )
    ).toBe(JSON.stringify({ text: "B result" }));
  });

  it("库内媒体的处理身份在迁址后保持，外部自选文件仍使用原路径", async () => {
    const beforeFile = path.join(a.root, "resources", "media.mp4");
    await fs.writeFile(beforeFile, "media bytes");
    const before = await run(a, () => buildSourceStableId(beforeFile, beforeFile));
    const target = path.join(state.root, "moved-A");
    await fs.cp(a.root, target, { recursive: true });
    const moved = await libraryRegistry.commitMove(a.name, a.locationId, target, "media-move");
    const afterFile = path.join(target, "resources", "media.mp4");
    expect(await run(moved, () => buildSourceStableId(afterFile, afterFile))).toBe(before);
    const external = path.join(state.root, "external.mp4");
    await fs.writeFile(external, "external bytes");
    expect(await run(moved, () => buildSourceStableId(external, external))).toBe(
      "local:" + external
    );
  });

  it("真实流式下载在并发切库时分别写各自目录，同一URL不共用临时文件", async () => {
    const bytes = Buffer.from("streamed fixture bytes");
    server = http.createServer((_request, response) => {
      response.setHeader("Content-Length", bytes.length);
      response.end(bytes);
    });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No fixture server port");
    const url = `http://127.0.0.1:${address.port}/file.mp3`;
    const [first, second, third] = await Promise.all([
      run(a, () => downloadRemoteFile(url)),
      run(b, () => downloadRemoteFile(url)),
      run(a, () => downloadRemoteFile(url)),
    ]);
    expect(first.startsWith(a.root + path.sep)).toBe(true);
    expect(second.startsWith(b.root + path.sep)).toBe(true);
    expect(third).not.toBe(first);
    for (const filename of [first, second, third])
      expect(await fs.readFile(filename)).toEqual(bytes);
    expect(
      await fs.stat(path.join(state.root, "legacy", "vibe-learning-temp")).catch(() => null)
    ).toBeNull();
  });
});
