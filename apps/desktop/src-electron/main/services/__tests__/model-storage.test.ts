// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelStorage } from "../model-storage";
import { dataEntries } from "./filesystem-entries";

vi.mock("electron", () => ({ app: { getPath: () => "unused" } }));

let root: string;
let source: string;
let target: string;
let storage: ModelStorage;
const catalog = () => [{ name: "model-a", files: ["weights.bin", "config.json"] }];
const fixture = async (directory: string, value = "模型内容") => {
  await fs.mkdir(path.join(directory, "model-a", "tokenizer"), { recursive: true });
  await fs.writeFile(path.join(directory, "model-a", "weights.bin"), value);
  await fs.writeFile(path.join(directory, "model-a", "config.json"), '{"format":"fixture"}');
  await fs.writeFile(path.join(directory, "model-a", "tokenizer", "词表.txt"), "中文 abc");
};
const move = (mode: "move" | "use" = "move") =>
  storage.change({
    id: "test",
    kind: "transcription",
    directory: source,
    target,
    mode,
  });

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-model-storage-中文 空格-"));
  source = path.join(root, "models");
  target = path.join(root, "新模型 目录");
  await fs.mkdir(target);
  await fixture(source);
  storage = new ModelStorage(() => root, catalog);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

describe("本机模型目录与迁移完整性", () => {
  it("目标盘不能保存权限位时仍能校验并迁移模型，重开使用新位置", async () => {
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      if (path.basename(String(args[0])).startsWith(".tau-permissions-"))
        vi.spyOn(handle, "chmod").mockResolvedValue(undefined);
      return handle;
    });
    await move();
    const restarted = new ModelStorage(() => root, catalog);
    expect(
      await fs.readFile(
        path.join(restarted.directory("transcription"), "model-a", "weights.bin"),
        "utf8"
      )
    ).toBe("模型内容");
    await expect(fs.stat(path.join(source, "model-a"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("两类目录并发选择互相包含的位置时只允许一个生效", async () => {
    const parent = path.join(root, "shared");
    const child = path.join(parent, "nested");
    await fs.mkdir(child, { recursive: true });
    const results = await Promise.allSettled([
      storage.change({
        id: "speech",
        kind: "transcription",
        directory: source,
        target: parent,
        mode: "use",
      }),
      storage.change({
        id: "vectors",
        kind: "embedding",
        directory: storage.directory("embedding"),
        target: child,
        mode: "use",
      }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find(result => result.status === "rejected");
    if (!rejected || rejected.status !== "rejected") throw new Error("嵌套目录请求未被拒绝");
    expect(rejected.reason).toMatchObject({ code: "invalid-path" });
  });

  it("两类模型目录不能互相嵌套，避免移动一类时搬走正在使用的另一类", async () => {
    const nested = path.join(root, "embedding-models", "nested");
    await fs.mkdir(nested, { recursive: true });
    await expect(storage.inspect("transcription", nested)).rejects.toMatchObject({
      code: "invalid-path",
    });
    await expect(
      storage.change({
        id: "nested",
        kind: "transcription",
        directory: source,
        target: nested,
        mode: "use",
      })
    ).rejects.toMatchObject({ code: "invalid-path" });
    expect(storage.directory("transcription")).toBe(source);
  });

  it("原目录已经不可读时仍可选用可用的新目录，不强迫用户恢复旧磁盘", async () => {
    const lstat = fs.lstat.bind(fs);
    vi.spyOn(fs, "lstat").mockImplementation(async (...args: Parameters<typeof fs.lstat>) => {
      if (String(args[0]).startsWith(source))
        throw Object.assign(new Error("原磁盘暂不可读"), { code: "EACCES" });
      return lstat(...args);
    });
    const checked = await storage.inspect("transcription", target);
    expect(checked.sourceModels).toEqual([]);
    expect(checked.sourceError).toContain("原磁盘暂不可读");
    await move("use");
    expect(storage.directory("transcription")).toBe(target);
  });

  it("空间不足在复制前停止，源模型和目标已有资料均保留", async () => {
    const space = await fs.statfs(target);
    vi.spyOn(fs, "statfs").mockResolvedValue({ ...space, bavail: 0 });
    await fs.writeFile(path.join(target, "用户资料.txt"), "保留");
    await expect(move()).rejects.toMatchObject({ code: "no-space" });
    expect(await dataEntries(target)).toEqual(["用户资料.txt"]);
    expect((await storage.snapshot("transcription")).models).toEqual(["model-a"]);
  });

  it("模型内的目录联接不被复制或清理，其外部文件保持原样", async () => {
    const external = path.join(root, "外部资料");
    await fs.mkdir(external);
    await fs.writeFile(path.join(external, "保留.txt"), "不能搬走");
    await fs.symlink(
      external,
      path.join(source, "model-a", "link"),
      process.platform === "win32" ? "junction" : "dir"
    );
    await expect(move()).rejects.toMatchObject({ code: "invalid-path" });
    expect(await fs.readFile(path.join(external, "保留.txt"), "utf8")).toBe("不能搬走");
    expect(storage.directory("transcription")).toBe(source);
  });

  it("提交时目标被外部修改则保留原模型，避免清理掉唯一完整副本", async () => {
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === path.join(root, "model-storage.json"))
        await fs.writeFile(path.join(target, "model-a", "weights.bin"), "外部修改");
      return rename(from, to);
    });
    const applied = await move();
    expect(applied.retainedDirectories).toEqual([path.join(source, "model-a")]);
    expect(await fs.readFile(path.join(source, "model-a", "weights.bin"), "utf8")).toBe("模型内容");
  });

  it("迁移后重读配置仍加载新位置，未知文件保持原样", async () => {
    await fs.writeFile(path.join(source, "用户自己的文件.txt"), "保留");
    await fs.mkdir(path.join(source, "下载中的目录"));
    const before = await fs.readFile(path.join(source, "model-a", "weights.bin"));
    const applied = await move();
    expect(applied.retainedDirectories).toEqual([]);
    const restarted = new ModelStorage(() => root, catalog);
    expect((await restarted.snapshot("transcription")).models).toEqual(["model-a"]);
    expect(
      await fs.readFile(path.join(restarted.directory("transcription"), "model-a", "weights.bin"))
    ).toEqual(before);
    expect(await fs.readFile(path.join(target, "model-a", "tokenizer", "词表.txt"), "utf8")).toBe(
      "中文 abc"
    );
    expect(await fs.readFile(path.join(source, "用户自己的文件.txt"), "utf8")).toBe("保留");
    expect(await fs.readdir(source)).toEqual(expect.arrayContaining(["下载中的目录"]));
    await expect(fs.stat(path.join(source, "model-a"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("直接使用手动搬好的目录会识别模型，同时保留原文件", async () => {
    await fixture(target);
    await move("use");
    expect((await storage.snapshot("transcription")).models).toEqual(["model-a"]);
    expect(await fs.readFile(path.join(source, "model-a", "weights.bin"), "utf8")).toBe("模型内容");
  });

  it("目标同名内容冲突时不覆盖双方，原目录继续可用", async () => {
    await fixture(target, "目标的另一份内容");
    await expect(move()).rejects.toMatchObject({ code: "conflict" });
    expect(storage.directory("transcription")).toBe(source);
    expect(await fs.readFile(path.join(target, "model-a", "weights.bin"), "utf8")).toBe(
      "目标的另一份内容"
    );
    expect(
      await storage.use("transcription", directory =>
        fs.readFile(path.join(directory, "model-a", "weights.bin"), "utf8")
      )
    ).toBe("模型内容");
  });

  it("目标已有相同模型可直接复用，清理原副本后仍可加载", async () => {
    await fixture(target);
    await move();
    expect(await fs.readFile(path.join(target, "model-a", "weights.bin"), "utf8")).toBe("模型内容");
    await expect(fs.stat(path.join(source, "model-a"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("配置提交失败会撤销本次发布且不删除原文件，随后能安全重试", async () => {
    const rename = fs.rename.bind(fs);
    const fail = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === path.join(root, "model-storage.json"))
        throw Object.assign(new Error("写盘失败"), { code: "EIO" });
      return rename(from, to);
    });
    await expect(move()).rejects.toThrow("写盘失败");
    expect(storage.directory("transcription")).toBe(source);
    expect(await fs.readFile(path.join(source, "model-a", "weights.bin"), "utf8")).toBe("模型内容");
    expect(await fs.readdir(target)).toEqual([]);
    fail.mockRestore();
    await move();
    expect((await storage.snapshot("transcription")).models).toEqual(["model-a"]);
  });

  it("复制过程失败后释放独占权，原模型仍能使用", async () => {
    const rename = fs.rename.bind(fs);
    const publish = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === path.join(target, "model-a"))
        throw Object.assign(new Error("磁盘写满"), { code: "ENOSPC" });
      return rename(from, to);
    });
    await expect(move()).rejects.toThrow("磁盘写满");
    expect(await fs.readdir(target)).toEqual([]);
    publish.mockRestore();
    expect(
      await storage.use(
        "transcription",
        async directory =>
          (await fs.readFile(path.join(directory, "model-a", "weights.bin"))).length
      )
    ).toBeGreaterThan(0);
    await move();
  });

  it("旧文件清理失败时报告新目录已生效，保留可重试的旧文件", async () => {
    const unlink = fs.unlink.bind(fs);
    vi.spyOn(fs, "unlink").mockImplementation(async filename => {
      if (String(filename).startsWith(path.join(source, "model-a")))
        throw new Error("原文件被外部程序占用");
      return unlink(filename);
    });
    const applied = await move();
    expect(applied.retainedDirectories).toEqual([path.join(source, "model-a")]);
    expect(new ModelStorage(() => root, catalog).directory("transcription")).toBe(target);
    expect(await fs.readFile(path.join(source, "model-a", "weights.bin"), "utf8")).toBe("模型内容");
    expect(await fs.readFile(path.join(target, "model-a", "weights.bin"), "utf8")).toBe("模型内容");
  });

  it("清理失败的旧模型文件夹重启后仍提示，忽略后不再出现", async () => {
    const unlink = fs.unlink.bind(fs);
    vi.spyOn(fs, "unlink").mockImplementation(async filename => {
      if (String(filename).startsWith(path.join(source, "model-a")))
        throw new Error("原文件被外部程序占用");
      return unlink(filename);
    });
    await move();
    const restarted = new ModelStorage(() => root, catalog);
    expect((await restarted.snapshot("transcription")).retainedDirectories).toEqual([
      path.join(source, "model-a"),
    ]);
    expect(restarted.retainedRoot("transcription")).toBe(source);
    await restarted.dismissRetained("transcription");
    const dismissed = new ModelStorage(() => root, catalog);
    expect((await dismissed.snapshot("transcription")).retainedDirectories).toEqual([]);
    expect(dismissed.directory("transcription")).toBe(target);
  });

  it("预检只计入新目录缺少的模型，选中模型自身文件夹时建议上一级", async () => {
    const twoModels = () => [...catalog(), { name: "model-b", files: ["b.bin"] }];
    for (const directory of [source, target]) {
      await fs.mkdir(path.join(directory, "model-b"));
      await fs.writeFile(path.join(directory, "model-b", "b.bin"), "12345");
    }
    const checking = new ModelStorage(() => root, twoModels);
    const checked = await checking.inspect("transcription", target);
    expect(checked.models).toEqual(["model-b"]);
    expect(checked.copyBytes).toBe(checked.totalBytes - 5);
    expect(checked.parentSuggestion).toBeUndefined();
    const ownFolder = path.join(target, "model-a");
    await fs.mkdir(ownFolder);
    expect((await checking.inspect("transcription", ownFolder)).parentSuggestion).toBe(target);
  });

  it("正常使用和分段任务持有占用期间不可迁移，任务失败也会释放", async () => {
    let release!: () => void;
    const running = storage.use(
      "transcription",
      async () =>
        new Promise<void>(resolve => {
          release = resolve;
        })
    );
    await expect(move()).rejects.toMatchObject({ code: "busy" });
    release();
    await running;
    await expect(
      storage.use("transcription", async () => {
        throw new Error("任务失败");
      })
    ).rejects.toThrow("任务失败");
    await move();
  });

  it("迁移独占期间拒绝同类新任务，另一类模型继续可用", async () => {
    let release!: () => void;
    let entered!: () => void;
    const ready = new Promise<void>(resolve => {
      entered = resolve;
    });
    storage.setHooks({
      beforeChange: async () => {
        entered();
        await new Promise<void>(resolve => {
          release = resolve;
        });
      },
    });
    const changing = move();
    await ready;
    await expect(storage.use("transcription", async () => "不该运行")).rejects.toMatchObject({
      code: "busy",
    });
    expect(await storage.use("embedding", async () => "仍能工作")).toBe("仍能工作");
    await expect(move()).rejects.toMatchObject({ code: "busy" });
    release();
    await changing;
  });

  it("预检后源文件变化会停止迁移，不清理新增或修改的内容", async () => {
    storage.setHooks({
      beforeChange: async () => {
        await fs.writeFile(path.join(source, "model-a", "weights.bin"), "用户刚刚修改");
      },
    });
    await expect(move()).rejects.toMatchObject({ code: "source-changed" });
    expect(storage.directory("transcription")).toBe(source);
    expect(await fs.readFile(path.join(source, "model-a", "weights.bin"), "utf8")).toBe(
      "用户刚刚修改"
    );
  });

  it("拒绝原目录自身、子目录、父目录及指向原目录的联接", async () => {
    for (const invalid of [source, root, path.join(source, "child")]) {
      await expect(storage.inspect("transcription", invalid)).rejects.toMatchObject({
        code: "invalid-path",
      });
    }
    const alias = path.join(root, "目录联接");
    await fs.symlink(source, alias, process.platform === "win32" ? "junction" : "dir");
    await expect(storage.inspect("transcription", alias)).rejects.toMatchObject({
      code: "invalid-path",
    });
  });

  it("预检后另一窗口已经更改目录时拒绝旧请求", async () => {
    await move("use");
    await expect(move()).rejects.toMatchObject({ code: "source-changed" });
  });

  it("两类模型并发切换时设置原子合并，重启后均保留", async () => {
    const vectorTarget = path.join(root, "向量模型");
    await fs.mkdir(vectorTarget);
    await Promise.all([
      move("use"),
      storage.change({
        id: "embedding",
        kind: "embedding",
        directory: storage.directory("embedding"),
        target: vectorTarget,
        mode: "use",
      }),
    ]);
    const restarted = new ModelStorage(() => root, catalog);
    expect(restarted.directory("transcription")).toBe(target);
    expect(restarted.directory("embedding")).toBe(vectorTarget);
  });

  it("坏配置先备份再恢复有效字段，不阻断其他模型操作", async () => {
    await fs.writeFile(
      path.join(root, "model-storage.json"),
      JSON.stringify({ version: 1, transcription: target, embedding: 42 })
    );
    expect(storage.directory("transcription")).toBe(target);
    expect(storage.directory("embedding")).toBe(path.join(root, "embedding-models"));
    expect(new ModelStorage(() => root, catalog).directory("transcription")).toBe(target);
    const backup = (await dataEntries(root)).find(name => name.endsWith(".bak"));
    if (!backup) throw new Error("无效配置未被保全");
    expect(JSON.parse(await fs.readFile(path.join(root, backup), "utf8")).embedding).toBe(42);
  });
});
