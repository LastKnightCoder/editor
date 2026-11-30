// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import { adaptLibraryMetadata } from "../metadata";
import { libraryDatabaseFiles } from "../database-files";
import { fingerprintLibraryTree, verifyLibraryTree } from "../tree";

let root: string;
let source: string;
let candidate: string;
let target: string;
let location: LibraryLocation;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-metadata-"));
  source = path.join(root, "source");
  candidate = path.join(root, "candidate");
  target = path.join(root, "target");
  await Promise.all([fs.mkdir(source), fs.mkdir(candidate)]);
  location = {
    id: randomUUID(),
    name: "工作.db",
    root: source,
    layout: "directory",
    locationId: randomUUID(),
    historicalRoots: [],
    modelDirectories: {},
  };
});
afterEach(async () => {
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-metadata-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe("候选副本中的本机路径适配", () => {
  it("主库PDF路径转成所属库的稳定标识，外部文件与正文原字节不被全文替换", async () => {
    await libraryDatabaseFiles.create(path.join(source, location.name));
    const external = path.join(root, "external.pdf");
    const oldPath = path.join(source, "resources", "owned.pdf");
    const content = JSON.stringify([{ type: "paragraph", children: [{ text: oldPath }] }]);
    const db = new Database(path.join(source, location.name));
    try {
      const insert = db.prepare(
        "INSERT INTO pdfs(tags,is_local,category,file_name,file_path,remote_url,create_time,update_time) VALUES('[]',1,'',?,?,'',1,1)"
      );
      insert.run("owned.pdf", oldPath);
      insert.run("external.pdf", external);
      db.prepare(
        "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES(1,1,?,1,1)"
      ).run(content);
    } finally {
      db.close();
    }
    await fs.cp(source, candidate, { recursive: true });
    const before = await fingerprintLibraryTree(source);
    const receipt = await adaptLibraryMetadata(location, candidate, target);
    await verifyLibraryTree(source, before, true);
    const result = new Database(path.join(candidate, location.name), { readonly: true });
    try {
      expect(result.prepare("SELECT file_path FROM pdfs ORDER BY id").pluck().all()).toEqual([
        "~/.editor/resources/owned.pdf",
        external,
      ]);
      expect(result.prepare("SELECT content FROM contents").pluck().get()).toBe(content);
      expect(receipt.stateDatabases).toContainEqual({ relative: location.name, changedPaths: 1 });
    } finally {
      result.close();
    }
  });
  it("只改本库缓存路径，远程URL键、外部路径和未知字段保持不变", async () => {
    const url = "https://images.test/图片.png?signature=%252F";
    const external = path.join(root, "outside", "a.png");
    const map = { [url]: path.join(source, "remote-resources", "a%2F.png"), external };
    const cache = {
      version: 17,
      entries: {
        "cache-id": {
          id: "cache-id",
          url,
          localPath: map[url],
          title: "用户标题",
          createdAt: "2025-01-01",
          custom: { keep: true },
        },
      },
    };
    await fs.writeFile(path.join(source, "remote_local_map.json"), JSON.stringify(map));
    await fs.writeFile(path.join(source, "remote-image-cache.json"), JSON.stringify(cache));
    await fs.cp(source, candidate, { recursive: true });
    const before = await fingerprintLibraryTree(source);
    await adaptLibraryMetadata(location, candidate, target);
    await verifyLibraryTree(source, before, true);
    expect(
      JSON.parse(await fs.readFile(path.join(candidate, "remote_local_map.json"), "utf8"))
    ).toEqual({
      [url]: path.join(target, "remote-resources", "a%2F.png").replace(/\\/g, "/"),
      external,
    });
    expect(
      JSON.parse(await fs.readFile(path.join(candidate, "remote-image-cache.json"), "utf8"))
    ).toEqual({
      ...cache,
      entries: {
        "cache-id": {
          ...cache.entries["cache-id"],
          localPath: path.join(target, "remote-resources", "a%2F.png").replace(/\\/g, "/"),
        },
      },
    });
  });

  it("协作资源路径与作者映射一致重定位，二进制状态和待上传标记不变", async () => {
    const relative = "collaboration/collaboration.db";
    await fs.mkdir(path.join(candidate, "collaboration"));
    const db = new Database(path.join(candidate, relative));
    const state = Buffer.from([0, 255, 1, 7, 91]);
    try {
      db.exec(
        "CREATE TABLE resources(id TEXT PRIMARY KEY,path TEXT,uploaded INTEGER); CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE documents(id TEXT PRIMARY KEY,state BLOB)"
      );
      db.prepare("INSERT INTO resources VALUES (?,?,0)").run(
        "asset-id",
        path.join(source, "collaboration", "assets", "asset.bin")
      );
      db.prepare("INSERT INTO settings VALUES (?,?)").run(
        "owner-images:doc",
        JSON.stringify({ "tau-collab-asset:asset-id": "~/.editor/resources/collaboration/a.png" })
      );
      db.prepare("INSERT INTO settings VALUES (?,?)").run(
        "unknown-private",
        JSON.stringify({ path: path.join(source, "do-not-guess") })
      );
      db.prepare("INSERT INTO documents VALUES (?,?)").run("doc", state);
    } finally {
      db.close();
    }
    await adaptLibraryMetadata(location, candidate, target);
    const result = new Database(path.join(candidate, relative), { readonly: true });
    try {
      expect(result.prepare("SELECT * FROM resources").get()).toEqual({
        id: "asset-id",
        path: path.join(target, "collaboration", "assets", "asset.bin").replace(/\\/g, "/"),
        uploaded: 0,
      });
      expect(
        JSON.parse(
          result
            .prepare("SELECT value FROM settings WHERE key='owner-images:doc'")
            .pluck()
            .get() as string
        )
      ).toEqual({
        "tau-collab-asset:asset-id": path
          .join(target, "resources", "collaboration", "a.png")
          .replace(/\\/g, "/"),
      });
      expect(result.prepare("SELECT state FROM documents").pluck().get()).toEqual(state);
      expect(
        JSON.parse(
          result
            .prepare("SELECT value FROM settings WHERE key='unknown-private'")
            .pluck()
            .get() as string
        )
      ).toEqual({ path: path.join(source, "do-not-guess") });
      expect(result.pragma("quick_check", { simple: true })).toBe("ok");
    } finally {
      result.close();
    }
  });

  it("无效已知索引阻止适配，不当作空缓存继续提交", async () => {
    await fs.writeFile(
      path.join(candidate, "remote_local_map.json"),
      '{"remote":{"unexpected":true}}'
    );
    await expect(adaptLibraryMetadata(location, candidate, target)).rejects.toMatchObject({
      code: "io",
    });
    expect(await fs.readFile(path.join(candidate, "remote_local_map.json"), "utf8")).toBe(
      '{"remote":{"unexpected":true}}'
    );
  });

  it("拒绝直接适配源目录，原始配置字节保留", async () => {
    const original = JSON.stringify({ url: path.join(source, "remote-resources", "a.png") });
    await fs.writeFile(path.join(source, "remote_local_map.json"), original);
    await expect(adaptLibraryMetadata(location, source, target)).rejects.toMatchObject({
      code: "invalid-path",
    });
    expect(await fs.readFile(path.join(source, "remote_local_map.json"), "utf8")).toBe(original);
  });

  it("数据库完整性校验不在源目录创建WAL辅助文件或改写原文件", async () => {
    const filename = path.join(source, location.name);
    const expected = await libraryDatabaseFiles.create(filename);
    const before = await fingerprintLibraryTree(source);
    expect((await libraryDatabaseFiles.inspect(filename)).sourceId).toBe(expected.sourceId);
    await verifyLibraryTree(source, before, true);
  });
});
