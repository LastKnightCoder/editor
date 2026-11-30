// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import http from "node:http";
import Express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { libraryStaticFiles } from "../static-files";
import { LibraryRegistry } from "../registry";
import type { LibraryLocation } from "@/commands/contracts/library-storage";

let root: string;
let server: http.Server;
let origin: string;
let registry: LibraryRegistry;
let a: LibraryLocation;
let b: LibraryLocation;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-http-"));
  registry = new LibraryRegistry({
    profileDirectory: () => path.join(root, "profile"),
    appDirectory: () => path.join(root, "app"),
  });
  const fixture = async (name: string, bytes: string) => {
    const directory = path.join(root, name);
    await fs.mkdir(path.join(directory, "resources"), { recursive: true });
    await fs.writeFile(
      path.join(directory, "library.json"),
      JSON.stringify({ format: "tau-library", version: 1, id: randomUUID(), name: name + ".db" })
    );
    await fs.writeFile(path.join(directory, name + ".db"), "主库不能通过静态服务暴露");
    await fs.writeFile(path.join(directory, "resources", "同名 100%.bin"), bytes);
    return registry.registerDirectory(directory);
  };
  a = await fixture("工作", "AAA0123456789");
  b = await fixture("私人", "BBB0123456789");
  const app = Express();
  app.use(libraryStaticFiles(registry));
  app.use((_request, response) => {
    response.sendStatus(404);
  });
  server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("HTTP 测试未取得端口");
  origin = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close(error => (error ? reject(error) : resolve()))
  );
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-http-/);
  await fs.rm(root, { recursive: true, force: true });
});

const url = (location: LibraryLocation, relative = "resources/同名 100%.bin") =>
  `${origin}/libraries/${location.locationId}/${relative.split("/").map(encodeURIComponent).join("/")}`;

describe("真实 HTTP 中的分库资源挂载", () => {
  it("两个库的同名文件分别读取，Range 请求仍用于音视频", async () => {
    expect(await (await fetch(url(a))).text()).toBe("AAA0123456789");
    expect(await (await fetch(url(b))).text()).toBe("BBB0123456789");
    const ranged = await fetch(url(a), { headers: { Range: "bytes=3-5" } });
    expect(ranged.status).toBe(206);
    expect(await ranged.text()).toBe("012");
  });
  it("迁库提交后旧挂载不再有效，新挂载读取新目录而非旧副本", async () => {
    const target = path.join(root, "moved");
    await fs.cp(a.root, target, { recursive: true });
    const moved = await registry.commitMove(a.name, a.locationId, target, "http-move");
    await fs.writeFile(path.join(target, "resources", "同名 100%.bin"), "新目录内容");
    expect((await fetch(url(a))).status).toBe(404);
    expect(await (await fetch(url(moved))).text()).toBe("新目录内容");
    expect(await fs.readFile(path.join(a.root, "resources", "同名 100%.bin"), "utf8")).toBe(
      "AAA0123456789"
    );
  });
  it("主库、模型、本机日志和根标记不能经分库路由读取", async () => {
    for (const relative of [
      "local-content/secret.json",
      "whiteboard-documents/state.json",
      "models/weights.bin",
      "embedding-models/weights.bin",
    ]) {
      await fs.mkdir(path.dirname(path.join(a.root, relative)), { recursive: true });
      await fs.writeFile(path.join(a.root, relative), "private");
      expect((await fetch(url(a, relative))).status).toBe(404);
    }
    expect((await fetch(url(a, a.name))).status).toBe(404);
    expect((await fetch(url(a, "library.json"))).status).toBe(404);
  });
  it("资源目录内的联接不能暴露库外文件", async () => {
    const external = path.join(root, "outside");
    await fs.mkdir(external);
    await fs.writeFile(path.join(external, "secret.txt"), "不能暴露");
    await fs.symlink(
      external,
      path.join(a.root, "resources", "linked"),
      process.platform === "win32" ? "junction" : "dir"
    );
    expect((await fetch(url(a, "resources/linked/secret.txt"))).status).toBe(404);
    expect(await fs.readFile(path.join(external, "secret.txt"), "utf8")).toBe("不能暴露");
  });
});
