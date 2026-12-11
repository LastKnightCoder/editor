// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryRegistry } from "../registry";
import { RuntimeAssets } from "../../runtime-assets";
import { dataEntries } from "../../__tests__/filesystem-entries";
import { whisperRuntimeAssets } from "../../transcription-runtime-catalog";
import type { LibraryLocation } from "@/commands/contracts/library-storage";

let root: string;
let registry: LibraryRegistry;
let runtimes: RuntimeAssets;
let legacy: LibraryLocation;
let fresh: LibraryLocation;
let modelRoot: string;
let bin: string;
const cpu = whisperRuntimeAssets.cpu;
const gpu = whisperRuntimeAssets.gpu;
const qwenId = "qwen-cpu-" + "a".repeat(64);
async function write(filename: string, bytes: string) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, bytes);
}
async function installed(id: string, executable: string, bytes: string, directory = modelRoot) {
  const staged = await fs.mkdtemp(path.join(root, "download-"));
  await write(path.join(staged, executable), bytes);
  return runtimes.installPrepared(fresh, directory, id, staged);
}
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "tau-runtime-assets-")));
  const app = path.join(root, "legacy"),
    profile = path.join(root, "profile");
  bin = path.join(profile, "bin");
  registry = new LibraryRegistry({ appDirectory: () => app, profileDirectory: () => profile });
  await write(path.join(app, "旧库.db"), "legacy fixture");
  await registry.registerLegacy(["旧库.db"]);
  legacy = registry.location("旧库");
  const directory = path.join(root, "fresh");
  await write(path.join(directory, "新库.db"), "fresh fixture");
  await write(
    path.join(directory, "library.json"),
    JSON.stringify({ format: "tau-library", version: 1, id: randomUUID(), name: "新库.db" })
  );
  fresh = await registry.registerDirectory(directory);
  modelRoot = registry.modelDirectory(fresh.name, "transcription");
  runtimes = new RuntimeAssets(registry);
});
afterEach(async () => {
  vi.restoreAllMocks();
  expect(path.dirname(path.resolve(root))).toBe(await fs.realpath(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-runtime-assets-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe("下载运行包的离线归属、发布与保全", () => {
  it("跨盘权限位变化不阻止复用或移除内容未变的运行包", async () => {
    const staged = await fs.mkdtemp(path.join(root, "download-"));
    await write(path.join(staged, cpu.executable), "same executable bytes");
    const target = await runtimes.installPrepared(fresh, modelRoot, cpu.id, staged);
    const executable = path.join(target, cpu.executable);
    const mode = (await fs.stat(executable)).mode & 0o777;
    await fs.chmod(executable, mode ^ 0o100);
    expect(await runtimes.installPrepared(fresh, modelRoot, cpu.id, staged)).toBe(target);
    expect(await fs.readFile(executable, "utf8")).toBe("same executable bytes");
    expect(await runtimes.remove(fresh, modelRoot, cpu.id)).toBe(true);
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("XXL 首次运行生成或更新缓存后仍能删除完整安装", async () => {
    // XXL 将缓存放在程序目录，生成缓存不代表用户修改了原始程序。
    const staged = await fs.mkdtemp(path.join(root, "download-"));
    await write(path.join(staged, gpu.executable), "original executable");
    await write(path.join(staged, gpu.legacyName, "dependency.dll"), "original dependency");
    await write(path.join(staged, gpu.legacyName, ".cache", "existing.bin"), "old cache");
    const target = await runtimes.installPrepared(fresh, modelRoot, gpu.id, staged);
    await write(path.join(target, gpu.legacyName, ".cache", "existing.bin"), "updated cache");
    await write(path.join(target, gpu.legacyName, ".cache", "generated.bin"), "new cache");
    const dependency = path.join(target, gpu.legacyName, "dependency.dll");
    await write(dependency, "changed dependency");
    await expect(runtimes.remove(fresh, modelRoot, gpu.id)).rejects.toMatchObject({
      code: "conflict",
    });
    await write(dependency, "original dependency");
    expect(await runtimes.remove(fresh, modelRoot, gpu.id)).toBe(true);
    expect(await fs.stat(target).catch(() => null)).toBeNull();
  });

  it.each(["private-user-file.txt", "__pycache__/module.pyc"])(
    "未知新增文件 %s 仍被保留，差异诊断不包含文件名",
    async filename => {
      const target = await installed(gpu.id, gpu.executable, "original executable");
      await write(path.join(target, gpu.legacyName, filename), "private contents");
      const logged = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await expect(runtimes.remove(fresh, modelRoot, gpu.id)).rejects.toMatchObject({
        code: "conflict",
      });
      expect(await fs.readFile(path.join(target, gpu.legacyName, filename), "utf8")).toBe(
        "private contents"
      );
      expect(logged.mock.calls[0]?.[1]).toMatchObject({
        id: gpu.id,
        differences: { added: 1, contentChanged: 0, missing: 0 },
      });
      expect(JSON.stringify(logged.mock.calls)).not.toContain(filename);
      expect(JSON.stringify(logged.mock.calls)).not.toContain("private contents");
    }
  );

  it("缓存目录中的包外链接阻止删除并保全链接目标", async () => {
    const target = await installed(gpu.id, gpu.executable, "original executable");
    const external = path.join(root, "external-cache");
    await write(path.join(external, "retained.bin"), "outside package");
    await fs.symlink(external, path.join(target, gpu.legacyName, ".cache"), "junction");
    await expect(runtimes.remove(fresh, modelRoot, gpu.id)).rejects.toMatchObject({
      code: "invalid-path",
    });
    expect(await fs.readFile(path.join(external, "retained.bin"), "utf8")).toBe("outside package");
    expect(await fs.readFile(path.join(target, gpu.executable), "utf8")).toBe(
      "original executable"
    );
  });
  it("旧库直接读共用安装，新库不会误用同一 bin 或把零字节程序视为可用", async () => {
    const filename = path.join(bin, cpu.legacyName);
    await write(filename, "old offline executable");
    const oldRoot = registry.modelDirectory(legacy.name, "transcription");
    expect(runtimes.executable(legacy, oldRoot, cpu.id, cpu.executable)).toBe(filename);
    const own = runtimes.executable(fresh, modelRoot, cpu.id, cpu.executable);
    expect(own).toBe(path.join(modelRoot, "runtime-packages", cpu.id, cpu.executable));
    await write(own, "");
    expect(await fs.readFile(filename, "utf8")).toBe("old offline executable");
    expect(() => runtimes.assertNotSharedLegacy(legacy, cpu.id)).toThrow();
    expect(await runtimes.bytes(fresh, modelRoot)).toBe(0);
  });

  it.each(["use", "move"] as const)(
    "%s 模式保留旧 CPU/GPU/Qwen 完整依赖，不复制共用工具和其他文件",
    async mode => {
      await write(path.join(bin, cpu.legacyName), "cpu");
      await write(path.join(bin, gpu.executable), "gpu");
      await write(path.join(bin, gpu.legacyName, "libs", "cublas.dll"), "dependent gpu bytes");
      await write(path.join(bin, qwenId, "audiocpp_cli.exe"), "qwen");
      await write(path.join(bin, qwenId, "lib.dll"), "dependent qwen bytes");
      await write(path.join(bin, "ffmpeg.exe"), "shared tool");
      await write(path.join(bin, "unrelated.data"), "unowned");
      const source = registry.modelDirectory(legacy.name, "transcription");
      const prepared = await runtimes.prepare(legacy, source, modelRoot, mode);
      await prepared.verify();
      await runtimes.verifySources(legacy, source, prepared.sources);
      for (const [id, executable, bytes] of [
        [cpu.id, cpu.executable, "cpu"],
        [gpu.id, gpu.executable, "gpu"],
        [qwenId, "audiocpp_cli.exe", "qwen"],
      ]) {
        const filename = runtimes.executable(fresh, modelRoot, id, executable);
        expect(await fs.readFile(filename, "utf8")).toBe(bytes);
      }
      expect(
        await fs.readFile(
          path.join(modelRoot, "runtime-packages", gpu.id, gpu.legacyName, "libs/cublas.dll"),
          "utf8"
        )
      ).toBe("dependent gpu bytes");
      expect((await dataEntries(path.join(modelRoot, "runtime-packages"))).sort()).toEqual(
        [cpu.id, gpu.id, qwenId].sort()
      );
      expect(await fs.readFile(path.join(bin, "ffmpeg.exe"), "utf8")).toBe("shared tool");
      expect(await fs.readFile(path.join(bin, cpu.legacyName), "utf8")).toBe("cpu");
      expect(prepared.retainedDirectories).toContain(path.join(bin, gpu.legacyName));
    }
  );

  it("旧运行包根junction复制为普通目录，链接被重新指向时来源校验失败", async () => {
    const source = registry.modelDirectory(legacy.name, "transcription");
    const actual = path.join(root, "moved-runtime"),
      replacement = path.join(root, "replacement-runtime"),
      linked = path.join(bin, gpu.legacyName);
    for (const directory of [actual, replacement]) {
      await write(path.join(directory, "faster-whisper-xxl.exe"), "same executable");
      await write(path.join(directory, "dependency.dll"), "same dependency");
    }
    await fs.mkdir(bin, { recursive: true });
    await fs.symlink(actual, linked, "junction");
    const prepared = await runtimes.prepare(legacy, source, modelRoot, "use");
    const installed = path.join(modelRoot, "runtime-packages", gpu.id, gpu.legacyName);
    expect((await fs.lstat(installed)).isSymbolicLink()).toBe(false);
    expect(await fs.readFile(path.join(installed, "dependency.dll"), "utf8")).toBe(
      "same dependency"
    );
    expect((await fs.lstat(linked)).isSymbolicLink()).toBe(true);
    await prepared.verify();
    await fs.unlink(linked);
    await fs.symlink(replacement, linked, "junction");
    await expect(prepared.verify()).rejects.toMatchObject({ code: "source-changed" });
    await expect(runtimes.verifySources(legacy, source, prepared.sources)).rejects.toMatchObject({
      code: "source-changed",
    });
    expect(await fs.readFile(path.join(actual, "dependency.dll"), "utf8")).toBe("same dependency");
  });

  it("自选模型盘离线时仍能在本库默认位置找到已迁好的运行包", async () => {
    await installed(cpu.id, cpu.executable, "managed offline runtime");
    const offline = path.join(root, "unmounted", "models");
    const executable = runtimes.executable(fresh, offline, cpu.id, cpu.executable);
    expect(await fs.readFile(executable, "utf8")).toBe("managed offline runtime");
    const target = path.join(root, "other");
    await runtimes.prepare(fresh, offline, target, "use");
    expect(
      await fs.readFile(runtimes.executable(fresh, target, cpu.id, cpu.executable), "utf8")
    ).toBe("managed offline runtime");
  });

  it("失败后源安装改变时旧候选保留，来源回执拒绝沿用旧字节", async () => {
    const source = registry.modelDirectory(legacy.name, "transcription");
    await write(path.join(bin, cpu.legacyName), "version one");
    const first = await runtimes.prepare(legacy, source, modelRoot, "use");
    await write(path.join(bin, cpu.legacyName), "version two");
    await expect(first.verify()).rejects.toMatchObject({ code: "source-changed" });
    await expect(runtimes.verifySources(legacy, source, first.sources)).rejects.toMatchObject({
      code: "source-changed",
    });
    expect(
      await fs.readFile(path.join(modelRoot, "runtime-packages", cpu.id, cpu.executable), "utf8")
    ).toBe("version one");
    const next = path.join(root, "next-candidate");
    await runtimes.prepare(legacy, source, next, "use");
    expect(
      await fs.readFile(path.join(next, "runtime-packages", cpu.id, cpu.executable), "utf8")
    ).toBe("version two");
  });

  it("拥有不同内容的目标不会被 move 覆盖，而 use 保留目标完整安装", async () => {
    await installed(cpu.id, cpu.executable, "source runtime");
    const target = path.join(root, "conflicting");
    await installed(cpu.id, cpu.executable, "target runtime", target);
    await expect(runtimes.prepare(fresh, modelRoot, target, "move")).rejects.toMatchObject({
      code: "conflict",
    });
    await (await runtimes.prepare(fresh, modelRoot, target, "use")).verify();
    expect(
      await fs.readFile(path.join(target, "runtime-packages", cpu.id, cpu.executable), "utf8")
    ).toBe("target runtime");
    expect(
      await fs.readFile(path.join(modelRoot, "runtime-packages", cpu.id, cpu.executable), "utf8")
    ).toBe("source runtime");
  });

  it("写盘失败不发布半包且不动源，恢复空间后可重试", async () => {
    await write(path.join(bin, gpu.executable), "gpu executable");
    await write(path.join(bin, gpu.legacyName, "dependency.dll"), "gpu dependency");
    const original = fs.open.bind(fs);
    const fault = vi
      .spyOn(fs, "open")
      .mockImplementation(async (...args: Parameters<typeof fs.open>) => {
        if (
          String(args[0]).includes(".tau-runtime-copy-") &&
          String(args[0]).endsWith("dependency.dll")
        )
          throw Object.assign(new Error("full"), { code: "ENOSPC" });
        return original(...args);
      });
    const source = registry.modelDirectory(legacy.name, "transcription");
    await expect(runtimes.prepare(legacy, source, modelRoot, "use")).rejects.toMatchObject({
      code: "ENOSPC",
    });
    expect(
      await fs.stat(path.join(modelRoot, "runtime-packages", gpu.id)).catch(() => null)
    ).toBeNull();
    expect(await fs.readFile(path.join(bin, gpu.executable), "utf8")).toBe("gpu executable");
    fault.mockRestore();
    await (await runtimes.prepare(legacy, source, modelRoot, "use")).verify();
    expect(
      await fs.readFile(runtimes.executable(fresh, modelRoot, gpu.id, gpu.executable), "utf8")
    ).toBe("gpu executable");
  });

  it("包内链接实化，包外链接和循环目录不允许发布", async () => {
    const staged = await fs.mkdtemp(path.join(root, "links-"));
    await write(path.join(staged, cpu.executable), "program");
    await write(path.join(staged, "lib", "actual.dll"), "shared bytes inside package");
    await fs.symlink(path.join(staged, "lib"), path.join(staged, "alias"), "junction");
    const target = await runtimes.installPrepared(fresh, modelRoot, cpu.id, staged);
    expect((await fs.lstat(path.join(target, "alias"))).isSymbolicLink()).toBe(false);
    expect(await fs.readFile(path.join(target, "alias/actual.dll"), "utf8")).toBe(
      "shared bytes inside package"
    );
    await fs.symlink(root, path.join(staged, "escape"), "junction");
    await expect(
      runtimes.installPrepared(fresh, path.join(root, "escaped-target"), cpu.id, staged)
    ).rejects.toMatchObject({ code: "invalid-path" });
    await fs.unlink(path.join(staged, "escape"));
    await fs.symlink(staged, path.join(staged, "cycle"), "junction");
    await expect(
      runtimes.installPrepared(fresh, path.join(root, "cycle-target"), cpu.id, staged)
    ).rejects.toMatchObject({ code: "invalid-path" });
  });

  it("共享或被用户修改的安装不会被删除，独占且原样的安装可以移除", async () => {
    const external = path.join(root, "shared");
    await installed(cpu.id, cpu.executable, "shared installed", external);
    await registry.setModelDirectory(fresh.name, fresh.locationId, "transcription", null, external);
    await registry.setModelDirectory(
      legacy.name,
      legacy.locationId,
      "transcription",
      null,
      external
    );
    await expect(runtimes.remove(fresh, external, cpu.id)).rejects.toMatchObject({ code: "busy" });
    await registry.setModelDirectory(
      legacy.name,
      legacy.locationId,
      "transcription",
      external,
      null
    );
    const filename = path.join(external, "runtime-packages", cpu.id, cpu.executable);
    await fs.writeFile(filename, "changed by user");
    await expect(runtimes.remove(fresh, external, cpu.id)).rejects.toMatchObject({
      code: "conflict",
    });
    expect(await fs.readFile(filename, "utf8")).toBe("changed by user");
    await fs.writeFile(filename, "shared installed");
    expect(await runtimes.remove(fresh, external, cpu.id)).toBe(true);
    expect(await fs.stat(filename).catch(() => null)).toBeNull();
  });
});
