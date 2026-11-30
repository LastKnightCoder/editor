// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryRemoteMap } from "../remote-map";

let root: string;
let a: string;
let b: string;
let mapping: LibraryRemoteMap;
const context = (directory: string) => ({ directory, home: os.homedir(), locationId: "fixture" });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-remote-map-"));
  a = path.join(root, "work");
  b = path.join(root, "personal");
  mapping = new LibraryRemoteMap();
  for (const directory of [a, b]) {
    await fs.mkdir(path.join(directory, "remote-resources"), { recursive: true });
    await fs.writeFile(path.join(directory, "remote-resources", "a.bin"), "缓存字节");
    await fs.writeFile(path.join(directory, "remote-resources", "b.bin"), "缓存字节B");
  }
});
afterEach(async () => {
  vi.restoreAllMocks();
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-remote-map-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe("多窗口的库级远程缓存映射", () => {
  it("同库并发登记不同下载不会相互覆盖，另一库的同URL仍独立", async () => {
    const url = "https://image.test/a?signature=%252F";
    await Promise.all([
      mapping.remember(a, url, path.join(a, "remote-resources", "a.bin"), () => undefined),
      mapping.remember(
        a,
        "https://image.test/b",
        path.join(a, "remote-resources", "b.bin"),
        () => undefined
      ),
      mapping.remember(b, url, path.join(b, "remote-resources", "b.bin"), () => undefined),
    ]);
    expect(await mapping.cached(context(a), url)).toBe(path.join(a, "remote-resources", "a.bin"));
    expect(await mapping.cached(context(a), "https://image.test/b")).toBe(
      path.join(a, "remote-resources", "b.bin")
    );
    expect(await mapping.cached(context(b), url)).toBe(path.join(b, "remote-resources", "b.bin"));
  });
  it("映射写入失败原文件与缓存仍保留，恢复后可重试而不会清空旧项", async () => {
    await mapping.remember(
      a,
      "https://image.test/a",
      path.join(a, "remote-resources", "a.bin"),
      () => undefined
    );
    const original = await fs.readFile(path.join(a, "remote_local_map.json"), "utf8");
    const rename = fs.rename.bind(fs);
    const failing = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("remote_local_map.json"))
        throw Object.assign(new Error("磁盘满"), { code: "ENOSPC" });
      return rename(from, to);
    });
    await expect(
      mapping.remember(
        a,
        "https://image.test/b",
        path.join(a, "remote-resources", "b.bin"),
        () => undefined
      )
    ).rejects.toMatchObject({ code: "ENOSPC" });
    expect(await fs.readFile(path.join(a, "remote_local_map.json"), "utf8")).toBe(original);
    failing.mockRestore();
    await mapping.remember(
      a,
      "https://image.test/b",
      path.join(a, "remote-resources", "b.bin"),
      () => undefined
    );
    expect(await mapping.cached(context(a), "https://image.test/a")).toBe(
      path.join(a, "remote-resources", "a.bin")
    );
    expect(await mapping.cached(context(a), "https://image.test/b")).toBe(
      path.join(a, "remote-resources", "b.bin")
    );
  });
  it("损坏映射不能被当作空对象覆盖，其他库缓存不能登记进本库", async () => {
    const filename = path.join(a, "remote_local_map.json");
    await fs.writeFile(filename, '{"not-finished":');
    await expect(
      mapping.remember(
        a,
        "https://image.test/a",
        path.join(a, "remote-resources", "a.bin"),
        () => undefined
      )
    ).rejects.toThrow();
    expect(await fs.readFile(filename, "utf8")).toBe('{"not-finished":');
    await expect(
      mapping.remember(
        a,
        "https://image.test/b",
        path.join(b, "remote-resources", "b.bin"),
        () => undefined
      )
    ).rejects.toMatchObject({ code: "invalid-path" });
  });
  it("重新定位后读取历史绝对路径，不读取原位置后来出现的同名文件", async () => {
    const url = "https://image.test/offline";
    const filename = path.join(a, "remote-resources", "a.bin");
    await mapping.remember(a, url, filename, () => undefined);
    const moved = path.join(root, "relocated");
    await fs.rename(a, moved);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, "原位置已属于其他文件");
    const relocated = { ...context(moved), historicalDirectories: [a] };
    const cached = await mapping.cached(relocated, url);
    expect(cached).toBe(path.join(moved, "remote-resources", "a.bin"));
    if (cached === null) throw new Error("迁址后离线缓存未命中");
    expect(await fs.readFile(cached, "utf8")).toBe("缓存字节");
    await mapping.forget(relocated, url, filename, () => undefined);
    expect(await mapping.cached(relocated, url)).toBeNull();
    expect(await fs.readFile(filename, "utf8")).toBe("原位置已属于其他文件");
  });

  it("清理旧文件的映射不会移除同URL后来登记的替代文件", async () => {
    const url = "https://image.test/replaced";
    const oldFile = path.join(a, "remote-resources", "a.bin");
    const newFile = path.join(a, "remote-resources", "b.bin");
    await mapping.remember(a, url, newFile, () => undefined);
    await mapping.forget(context(a), url, oldFile, () => undefined);
    expect(await mapping.cached(context(a), url)).toBe(newFile);
    const original = await fs.readFile(path.join(a, "remote_local_map.json"));
    const rename = fs.rename.bind(fs);
    const fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("remote_local_map.json")) throw new Error("map write failed");
      return rename(from, to);
    });
    await expect(mapping.forget(context(a), url, newFile, () => undefined)).rejects.toThrow(
      "map write failed"
    );
    expect(await fs.readFile(path.join(a, "remote_local_map.json"))).toEqual(original);
    fault.mockRestore();
    await mapping.forget(context(a), url, newFile, () => undefined);
    expect(await mapping.cached(context(a), url)).toBeNull();
  });
});
