// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelStorage } from "../model-storage";

vi.mock("electron", () => ({ app: { getPath: () => "unused" } }));
let root: string;
const catalog = () => [{ name: "weights", files: ["model.bin"] }];
const sha256 = (value: Buffer) => createHash("sha256").update(value).digest("hex");

describe.skipIf(process.env.TAU_MODEL_STORAGE_STRESS !== "1")("模型迁移文件与并发压力", () => {
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-model-pressure-"));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  it("大量子文件连续迁移后摘要不变，根目录未知文件不受影响", async () => {
    const source = path.join(root, "models");
    await fs.mkdir(path.join(source, "weights"), { recursive: true });
    const expected = new Map<string, string>();
    for (let i = 0; i < 128; i++) {
      const relative = i === 0 ? "model.bin" : `nested-${i % 8}/file-${i}.bin`;
      const contents = Buffer.alloc(32768, i);
      expected.set(relative, sha256(contents));
      await fs.mkdir(path.dirname(path.join(source, "weights", relative)), { recursive: true });
      await fs.writeFile(path.join(source, "weights", relative), contents);
    }
    await fs.writeFile(path.join(source, "用户资料.txt"), "不参与迁移");
    const storage = new ModelStorage(() => root, catalog);
    let current = source;
    for (let round = 0; round < 12; round++) {
      const target = path.join(root, "目录 " + round);
      await fs.mkdir(target);
      const applied = await storage.change({
        id: String(round),
        kind: "transcription",
        directory: current,
        target,
        mode: "move",
      });
      expect(applied.retainedDirectories).toEqual([]);
      for (const [filename, digest] of expected)
        expect(sha256(await fs.readFile(path.join(target, "weights", filename)))).toBe(digest);
      current = target;
    }
    expect(await fs.readFile(path.join(source, "用户资料.txt"), "utf8")).toBe("不参与迁移");
    expect(new ModelStorage(() => root, catalog).directory("transcription")).toBe(current);
  }, 180000);

  it("重复并发切换只提交一个请求，两类模型的持久配置不互相覆盖", async () => {
    const storage = new ModelStorage(() => root, catalog);
    for (let round = 0; round < 10; round++) {
      const target = path.join(root, "target-" + round);
      await fs.mkdir(target);
      const directory = storage.directory("transcription");
      const results = await Promise.allSettled(
        Array.from({ length: 64 }, (_, i) =>
          storage.change({
            id: `${round}-${i}`,
            kind: "transcription",
            directory,
            target,
            mode: "use",
          })
        )
      );
      expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
      for (const result of results)
        if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "busy" });
      const vectors = path.join(root, "vectors-" + round);
      await fs.mkdir(vectors);
      await storage.change({
        id: "vector-" + round,
        kind: "embedding",
        directory: storage.directory("embedding"),
        target: vectors,
        mode: "use",
      });
      const restarted = new ModelStorage(() => root, catalog);
      expect(restarted.directory("transcription")).toBe(target);
      expect(restarted.directory("embedding")).toBe(vectors);
    }
  }, 180000);

  it("连续写盘失败及重试后仍保留一份完整模型，独占权不会泄漏", async () => {
    const source = path.join(root, "models");
    await fs.mkdir(path.join(source, "weights"), { recursive: true });
    const contents = Buffer.alloc(1024 * 1024, 19);
    await fs.writeFile(path.join(source, "weights", "model.bin"), contents);
    const storage = new ModelStorage(() => root, catalog);
    const rename = fs.rename.bind(fs);
    let fail = true;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (fail && to === path.join(root, "model-storage.json"))
        throw Object.assign(new Error("I/O fault"), { code: "EIO" });
      return rename(from, to);
    });
    let current = source;
    for (let round = 0; round < 12; round++) {
      const target = path.join(root, "recovery-" + round);
      await fs.mkdir(target);
      const input = {
        id: "retry-" + round,
        kind: "transcription" as const,
        directory: current,
        target,
        mode: "move" as const,
      };
      fail = true;
      await expect(storage.change(input)).rejects.toThrow("I/O fault");
      expect(
        await storage.use("transcription", directory =>
          fs.readFile(path.join(directory, "weights", "model.bin"))
        )
      ).toEqual(contents);
      fail = false;
      await storage.change(input);
      expect(await fs.readFile(path.join(target, "weights", "model.bin"))).toEqual(contents);
      current = target;
    }
  }, 180000);
});
