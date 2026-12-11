// @vitest-environment node
import fs from "node:fs/promises";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectLibraryTree, copyLibraryTree, verifyLibraryTree } from "../tree";

let root: string;
let source: string;
let target: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-tree-中文 空格-"));
  source = path.join(root, "source");
  target = path.join(root, "target");
  await Promise.all([fs.mkdir(source), fs.mkdir(target)]);
  await fs.writeFile(path.join(source, "a.txt"), "迁移资料 你好 100%");
  await fs.writeFile(path.join(source, "b.bin"), Buffer.from([0, 255, 128, 19, 0, 1]));
  await fs.mkdir(path.join(source, ".hidden"));
  await fs.mkdir(path.join(source, "空目录"));
  await fs.writeFile(path.join(source, ".hidden", "未知.json"), '{"preserve":true}');
});

afterEach(async () => {
  vi.restoreAllMocks();
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-tree-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe("完整库目录复制与失败后的原始字节保全", () => {
  it("系统 AppleDouble 旁文件不参与复制，用户命名的点下划线文件仍按字节保全", async () => {
    // exFAT 上系统会为新建目录自动生成旁文件，按普通文件复制会与它们冲突。
    const metadata = Buffer.alloc(82);
    metadata.writeUInt32BE(0x00051607, 0);
    metadata.writeUInt32BE(0x00020000, 4);
    metadata.writeUInt16BE(2, 24);
    metadata.writeUInt32BE(9, 26);
    metadata.writeUInt32BE(50, 30);
    metadata.writeUInt32BE(32, 34);
    metadata.writeUInt32BE(2, 38);
    metadata.writeUInt32BE(82, 42);
    await fs.writeFile(path.join(source, "._a.txt"), metadata);
    await fs.writeFile(path.join(source, "._用户资料"), "用户自己的文件");
    await fs.writeFile(path.join(source, "._没有对应文件"), metadata);
    const resourceFork = Buffer.concat([metadata, Buffer.from([42])]);
    resourceFork.writeUInt32BE(1, 46);
    await fs.writeFile(path.join(source, "._b.bin"), resourceFork);
    const tree = await collectLibraryTree(source);
    expect(tree.files.some(file => file.relative === "._a.txt")).toBe(false);
    const copied = await copyLibraryTree(source, target, tree);
    expect(await fs.readFile(path.join(target, "._用户资料"), "utf8")).toBe("用户自己的文件");
    expect(await fs.readFile(path.join(target, "._没有对应文件"))).toEqual(metadata);
    expect(await fs.readFile(path.join(target, "._b.bin"))).toEqual(resourceFork);
    await verifyLibraryTree(target, copied);
  });

  it("保留二进制、隐藏文件和空目录，校验后可独立读取候选", async () => {
    const tree = await collectLibraryTree(source);
    const copied = await copyLibraryTree(source, target, tree);
    expect(await fs.readFile(path.join(target, "a.txt"), "utf8")).toBe("迁移资料 你好 100%");
    expect(await fs.readFile(path.join(target, "b.bin"))).toEqual(
      Buffer.from([0, 255, 128, 19, 0, 1])
    );
    expect(await fs.readFile(path.join(target, ".hidden", "未知.json"), "utf8")).toBe(
      '{"preserve":true}'
    );
    expect(await fs.readdir(path.join(target, "空目录"))).toEqual([]);
    await expect(verifyLibraryTree(source, copied, true)).resolves.toBeUndefined();
    await expect(verifyLibraryTree(target, copied)).resolves.toBeUndefined();
  });

  it("复制中断回收本次输出后能重新复制，原库的二进制和文本不变", async () => {
    const original = await collectLibraryTree(source);
    const open = fs.open.bind(fs);
    const failure = vi
      .spyOn(fs, "open")
      .mockImplementation(async (...args: Parameters<typeof fs.open>) => {
        if (String(args[0]) === path.join(target, "b.bin"))
          throw Object.assign(new Error("模拟写入失败"), { code: "ENOSPC" });
        return open(...args);
      });
    await expect(copyLibraryTree(source, target, original)).rejects.toMatchObject({
      code: "ENOSPC",
    });
    expect(await fs.readdir(target)).toEqual([]);
    expect(await fs.readFile(path.join(source, "a.txt"), "utf8")).toBe("迁移资料 你好 100%");
    expect(await fs.readFile(path.join(source, "b.bin"))).toEqual(
      Buffer.from([0, 255, 128, 19, 0, 1])
    );
    failure.mockRestore();
    await copyLibraryTree(source, target, await collectLibraryTree(source));
    expect(await fs.readFile(path.join(target, "b.bin"))).toEqual(
      Buffer.from([0, 255, 128, 19, 0, 1])
    );
  });

  it("失败回收不删除复制过程中由其他调用者放入的未知文件", async () => {
    const tree = await collectLibraryTree(source);
    let inserted = false;
    await expect(
      copyLibraryTree(source, target, tree, () => {
        if (inserted) return;
        inserted = true;
        writeFileSync(path.join(target, "用户资料.txt"), "不能清理");
      })
    ).rejects.toMatchObject({ code: "source-changed" });
    expect(await fs.readFile(path.join(target, "用户资料.txt"), "utf8")).toBe("不能清理");
    expect(await fs.readFile(path.join(source, "a.txt"), "utf8")).toBe("迁移资料 你好 100%");
  });

  it("源文件在复制中变化时拒绝候选并保留源文件的新内容", async () => {
    const tree = await collectLibraryTree(source);
    let changed = false;
    await expect(
      copyLibraryTree(source, target, tree, () => {
        if (changed) return;
        changed = true;
        appendFileSync(path.join(source, "a.txt"), " 外部新增");
      })
    ).rejects.toMatchObject({ code: "source-changed" });
    expect(await fs.readFile(path.join(source, "a.txt"), "utf8")).toBe(
      "迁移资料 你好 100% 外部新增"
    );
  });

  it("校验会发现同长度篡改和未登记新文件，不只检查文件大小", async () => {
    const copied = await copyLibraryTree(source, target, await collectLibraryTree(source));
    await fs.writeFile(path.join(target, "b.bin"), Buffer.from([1, 255, 128, 19, 0, 1]));
    await expect(verifyLibraryTree(target, copied)).rejects.toMatchObject({
      code: "source-changed",
    });
    await fs.writeFile(path.join(target, "b.bin"), Buffer.from([0, 255, 128, 19, 0, 1]));
    await fs.writeFile(path.join(target, "新增.txt"), "不能漏检");
    await expect(verifyLibraryTree(target, copied)).rejects.toMatchObject({
      code: "source-changed",
    });
  });

  it("源目录的链接拒绝自动跟随，目录外的资料不受影响", async () => {
    const external = path.join(root, "external");
    await fs.mkdir(external);
    await fs.writeFile(path.join(external, "保留.txt"), "外部资料");
    await fs.symlink(
      external,
      path.join(source, "link"),
      process.platform === "win32" ? "junction" : "dir"
    );
    await expect(collectLibraryTree(source)).rejects.toMatchObject({ code: "invalid-path" });
    expect(await fs.readFile(path.join(external, "保留.txt"), "utf8")).toBe("外部资料");
    expect(await fs.readdir(target)).toEqual([]);
  });

  it("清单路径不能越出源和候选，已有目标内容也不能被覆盖", async () => {
    const tree = await collectLibraryTree(source);
    tree.files[0].relative = path.join("..", "外部.txt");
    await expect(copyLibraryTree(source, target, tree)).rejects.toMatchObject({
      code: "invalid-path",
    });
    expect(await fs.readdir(target)).toEqual([]);
    await fs.writeFile(path.join(target, "保留.txt"), "已有内容");
    await expect(
      copyLibraryTree(source, target, await collectLibraryTree(source))
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await fs.readFile(path.join(target, "保留.txt"), "utf8")).toBe("已有内容");
  });
});
