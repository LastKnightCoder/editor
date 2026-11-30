// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryRegistry } from "../registry";
import { LibraryExecutionContext } from "../context";
import { LibraryModelStorage } from "../../library-model-storage";
import { ModelStorage } from "../../model-storage";
import type { LibraryLocation } from "@/commands/contracts/library-storage";

vi.mock("electron", () => ({ app: { getPath: () => "unused" } }));
let root: string;
let registry: LibraryRegistry;
let execution: LibraryExecutionContext;
let models: LibraryModelStorage;
let a: LibraryLocation;
let b: LibraryLocation;

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-models-"));
  registry = new LibraryRegistry({
    profileDirectory: () => path.join(root, "profile"),
    appDirectory: () => path.join(root, "legacy"),
  });
  execution = new LibraryExecutionContext(registry);
  models = new LibraryModelStorage({
    registry,
    execution,
    create: (location, persistence) =>
      new ModelStorage(
        () => path.join(root, "profile", location.id),
        () => [{ name: "weights", files: ["model.bin"] }],
        persistence
      ),
  });
  const create = async (name: string) => {
    const directory = path.join(root, name);
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, name + ".db"), "isolated-library");
    await fs.writeFile(
      path.join(directory, "library.json"),
      JSON.stringify({ format: "tau-library", version: 1, id: randomUUID(), name: name + ".db" })
    );
    return registry.registerDirectory(directory);
  };
  a = await create("A");
  b = await create("B");
});
afterEach(async () => {
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-models-/);
  await fs.rm(root, { recursive: true, force: true });
});
const runA = <T>(task: () => T) => execution.run(a.name, a.locationId, task);
const runB = <T>(task: () => T) => execution.run(b.name, b.locationId, task);

describe("模型文件的库目录与物理路径租约", () => {
  it("目标位于别库内或包含别库时，运行包与探测文件写入前即拒绝", async () => {
    const source = runA(() => models.directory("transcription"));
    await fs.mkdir(path.join(source, "runtime-packages", "faster-whisper-cpu"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(source, "runtime-packages", "faster-whisper-cpu", "faster-whisper.exe"),
      "existing program"
    );
    const target = path.join(b.root, "custom-models");
    await fs.mkdir(target);
    for (const [directory, code] of [
      [target, "conflict"],
      [root, "invalid-path"],
    ]) {
      await expect(
        runA(() =>
          models.change({
            id: randomUUID(),
            kind: "transcription",
            directory: source,
            target: directory,
            mode: "move",
          })
        )
      ).rejects.toMatchObject({ code });
    }
    expect(await fs.readdir(target)).toEqual([]);
    expect(await fs.stat(path.join(root, "runtime-packages")).catch(() => null)).toBeNull();
  });

  it("跨库模型目录允许精确共用，拒绝嵌套且不会在拒绝的目录写安装文件", async () => {
    const external = path.join(root, "external");
    await fs.mkdir(path.join(external, "nested"), { recursive: true });
    await registry.setModelDirectory(b.name, b.locationId, "transcription", null, external);
    await expect(
      runA(() =>
        models.change({
          id: "nested",
          kind: "transcription",
          directory: models.directory("transcription"),
          target: path.join(external, "nested"),
          mode: "use",
        })
      )
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await fs.readdir(path.join(external, "nested"))).toEqual([]);
    await registry.setModelDirectory(a.name, a.locationId, "transcription", null, external);
    expect(runA(() => models.directory("transcription"))).toBe(external);
  });

  it("登记失败保留已校验运行包与原权重，重试复用运行包且进度不倒退", async () => {
    const source = runA(() => models.directory("transcription"));
    await fs.mkdir(path.join(source, "weights"), { recursive: true });
    await fs.writeFile(path.join(source, "weights/model.bin"), "model weights");
    const staging = path.join(root, "runtime-download");
    await fs.mkdir(staging);
    await fs.writeFile(path.join(staging, "faster-whisper.exe"), "runtime bytes");
    await runA(() => models.installRuntime("faster-whisper-cpu", staging));
    const target = path.join(root, "moved-models");
    await fs.mkdir(target);
    const input = {
      id: "retry-runtime",
      kind: "transcription" as const,
      directory: source,
      target,
      mode: "move" as const,
    };
    const rename = fs.rename.bind(fs);
    const fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("library-locations.json"))
        throw Object.assign(new Error("registry full"), { code: "ENOSPC" });
      return rename(from, to);
    });
    const progress: number[] = [];
    models.setHooks({ progress: value => progress.push(value.copiedBytes) });
    await expect(runA(() => models.change(input))).rejects.toMatchObject({ code: "ENOSPC" });
    expect(progress.every((bytes, index) => index === 0 || bytes >= progress[index - 1])).toBe(
      true
    );
    expect(runA(() => models.directory("transcription"))).toBe(source);
    expect(await fs.readFile(path.join(source, "weights/model.bin"), "utf8")).toBe("model weights");
    const copied = path.join(target, "runtime-packages/faster-whisper-cpu/faster-whisper.exe");
    expect(await fs.readFile(copied, "utf8")).toBe("runtime bytes");
    const identity = (await fs.stat(copied)).ino;
    fault.mockRestore();
    await runA(() => models.change(input));
    expect((await fs.stat(copied)).ino).toBe(identity);
    expect(runA(() => models.runtimeFile("faster-whisper-cpu", "faster-whisper.exe"))).toBe(copied);
    expect(await fs.readFile(path.join(target, "weights/model.bin"), "utf8")).toBe("model weights");
  });

  it("默认路径分别随库，A的下载等待期间切B不会改变A的实际写入位置", async () => {
    const entered = gate(),
      release = gate();
    const task = runA(() =>
      models.use("transcription", async directory => {
        entered.resolve();
        await release.promise;
        expect(models.directory("transcription")).toBe(directory);
        await fs.mkdir(directory, { recursive: true });
        await fs.writeFile(path.join(directory, "model.bin"), "A模型");
        return directory;
      })
    );
    await entered.promise;
    expect(runB(() => models.directory("transcription"))).toBe(path.join(b.root, "models"));
    release.resolve();
    expect(await task).toBe(path.join(a.root, "models"));
    expect(await fs.readFile(path.join(a.root, "models", "model.bin"), "utf8")).toBe("A模型");
    expect(await fs.stat(path.join(b.root, "models")).catch(() => null)).toBeNull();
  });
  it("两库自选同一个外部目录时，一库使用模型会阻止另一库移动或删除", async () => {
    const shared = path.join(root, "shared"),
      target = path.join(root, "target");
    await Promise.all([fs.mkdir(shared), fs.mkdir(target)]);
    await registry.setModelDirectory(a.name, a.locationId, "transcription", null, shared);
    await registry.setModelDirectory(b.name, b.locationId, "transcription", null, shared);
    const entered = gate(),
      release = gate();
    const task = runA(() =>
      models.use("transcription", async () => {
        entered.resolve();
        await release.promise;
      })
    );
    await entered.promise;
    await expect(
      runB(() =>
        models.change({
          id: "shared-move",
          kind: "transcription",
          directory: shared,
          target,
          mode: "move",
        })
      )
    ).rejects.toMatchObject({ code: "busy" });
    await expect(
      runB(() => models.exclusive("transcription", async () => undefined))
    ).rejects.toMatchObject({ code: "busy" });
    release.resolve();
    await task;
    await runB(() =>
      models.change({
        id: "shared-use",
        kind: "transcription",
        directory: shared,
        target,
        mode: "use",
      })
    );
    expect(runA(() => models.directory("transcription"))).toBe(shared);
    expect(runB(() => models.directory("transcription"))).toBe(target);
  });
  it("迁走一库自选的共享模型不会清理另一库仍引用的源文件", async () => {
    const shared = path.join(root, "shared"),
      target = path.join(root, "target");
    await fs.mkdir(path.join(shared, "weights"), { recursive: true });
    await fs.mkdir(target);
    await fs.writeFile(path.join(shared, "weights", "model.bin"), "共享模型字节");
    await registry.setModelDirectory(a.name, a.locationId, "transcription", null, shared);
    await registry.setModelDirectory(b.name, b.locationId, "transcription", null, shared);
    const moved = await runA(() =>
      models.change({
        id: "move-one",
        kind: "transcription",
        directory: shared,
        target,
        mode: "move",
      })
    );
    expect(await fs.readFile(path.join(shared, "weights", "model.bin"), "utf8")).toBe(
      "共享模型字节"
    );
    expect(await fs.readFile(path.join(target, "weights", "model.bin"), "utf8")).toBe(
      "共享模型字节"
    );
    expect(moved.retainedDirectories).toContain(path.join(shared, "weights"));
    expect(runB(() => models.directory("transcription"))).toBe(shared);
  });
  it.each([false, true])(
    "另一类模型仍引用共享目录时也保留原文件，库移出清单=%s",
    async detached => {
      const shared = path.join(root, "shared-kinds"),
        target = path.join(root, "target-kinds");
      await fs.mkdir(path.join(shared, "weights"), { recursive: true });
      await fs.mkdir(target);
      await fs.writeFile(path.join(shared, "weights", "model.bin"), "同一路径被两种模型引用");
      await registry.setModelDirectory(a.name, a.locationId, "transcription", null, shared);
      await registry.setModelDirectory(b.name, b.locationId, "embedding", null, shared);
      if (detached) await registry.detach(b.name, b.locationId);
      await runA(() =>
        models.change({
          id: "move-cross-kind",
          kind: "transcription",
          directory: shared,
          target,
          mode: "move",
        })
      );
      expect(await fs.readFile(path.join(shared, "weights", "model.bin"), "utf8")).toBe(
        "同一路径被两种模型引用"
      );
      expect(await fs.readFile(path.join(target, "weights", "model.bin"), "utf8")).toBe(
        "同一路径被两种模型引用"
      );
    }
  );
  it("恢复随库默认不删除自选文件，迁库后默认地址自动跟随新根", async () => {
    const external = path.join(root, "external");
    await fs.mkdir(external);
    await fs.writeFile(path.join(external, "user-model.bin"), "保留自选模型");
    await registry.setModelDirectory(a.name, a.locationId, "embedding", null, external);
    await runA(() => models.reset("embedding", "use", "reset"));
    expect(registry.location(a.name).modelDirectories.embedding).toBeUndefined();
    expect(await fs.readFile(path.join(external, "user-model.bin"), "utf8")).toBe("保留自选模型");
    const target = path.join(root, "moved-library");
    await fs.cp(a.root, target, { recursive: true });
    const moved = await registry.commitMove(a.name, a.locationId, target, "root-move");
    expect(execution.run(a.name, moved.locationId, () => models.directory("embedding"))).toBe(
      path.join(target, "embedding-models")
    );
  });
  it("旧共享布局恢复默认时仍使用旧默认模型目录，不指向尚未提取的空目录", async () => {
    const legacy = path.join(root, "legacy"),
      external = path.join(root, "legacy-custom");
    await fs.mkdir(legacy);
    await fs.mkdir(external);
    await fs.writeFile(path.join(legacy, "旧库.db"), "fixture-main");
    await registry.registerLegacy(["旧库.db"]);
    const location = registry.location("旧库.db");
    await registry.setModelDirectory(
      location.name,
      location.locationId,
      "transcription",
      null,
      external
    );
    const result = await execution.run(location.name, location.locationId, () =>
      models.reset("transcription", "use", "legacy-reset")
    );
    const expected = path.join(root, "profile", "models");
    expect(result.directory).toBe(expected);
    expect(registry.modelDirectory(location.name, "transcription")).toBe(expected);
    expect(await fs.stat(path.join(legacy, "models")).catch(() => null)).toBeNull();
  });
});
