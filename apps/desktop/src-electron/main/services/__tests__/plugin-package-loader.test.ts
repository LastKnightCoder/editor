// @vitest-environment node
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { PluginPackageLoader } from "../plugin-package-loader";
import { pluginWindowPackageKey } from "../../../../shared/plugin-window-values";
import type { PluginPackageReadMetrics } from "../plugin-package";
import { readDesktopPluginManifest } from "../../../../shared/plugin-package";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "tau-package-loader-"));
  roots.push(root);
  const id = "fixture.loader";
  const directory = path.join(root, id);
  await mkdir(directory);
  await mkdir(path.join(directory, "skills/guide"), { recursive: true });
  const code = "throw new Error('读取不可执行代码');";
  const asset = "原始参考资料";
  const sha = (value: string) => createHash("sha256").update(value).digest("hex");
  const manifest = {
    formatVersion: 3 as const,
    apiVersion: 1 as const,
    platform: "portable" as const,
    format: "cjs" as const,
    profile: "web-v1" as const,
    targets: { desktop: { minAppVersion: "0.0.0" } },
    id,
    name: id,
    version: "1.0.0",
    main: "main.js",
    skills: ["guide"],
    integrity: { "main.js": sha(code), "skills/guide/SKILL.md": sha(asset) },
  };
  const save = async () => {
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
  };
  await save();
  await writeFile(path.join(directory, "main.js"), code);
  await writeFile(path.join(directory, "skills/guide/SKILL.md"), asset);
  const reads: PluginPackageReadMetrics[] = [];
  const loader = new PluginPackageLoader(root, "0.68.1", (_id, metrics) => reads.push(metrics));
  return { root, id, directory, code, asset, manifest, save, sha, reads, loader };
}

it("多个宿主并发加载同一包时共享已验证快照，后续读取保持相同代码", async () => {
  const s = await fixture();
  const key = await pluginWindowPackageKey({ manifest: readDesktopPluginManifest(s.manifest) });
  const [first, second] = await Promise.all([s.loader.load(s.id, key), s.loader.load(s.id, key)]);
  expect(first.code).toBe(s.code);
  expect(second).toBe(first);
  expect((await s.loader.load(s.id, key)).code).toBe(s.code);
  expect(s.reads).toHaveLength(1);
});

it("清单列表中的包身份过期时拒绝加载，即使版本号没有改变", async () => {
  const s = await fixture();
  const previousKey = await pluginWindowPackageKey({
    manifest: readDesktopPluginManifest(s.manifest),
  });
  const previous = await s.loader.load(s.id, previousKey);
  const changed = "throw new Error('新产物仍不可求值');";
  await writeFile(path.join(s.directory, "main.js"), changed);
  s.manifest.integrity["main.js"] = s.sha(changed);
  await s.save();
  await expect(s.loader.load(s.id, previousKey)).rejects.toThrow("已变化");
  const current = await s.loader.load(
    s.id,
    await pluginWindowPackageKey({ manifest: readDesktopPluginManifest(s.manifest) })
  );
  expect(current.code).toBe(changed);
  expect(previous.code).toBe(s.code);
});

it("缓存命中后仍拒绝包内非入口资源损坏，修复后可以重试", async () => {
  const s = await fixture();
  await s.loader.load(s.id);
  await writeFile(path.join(s.directory, "skills/guide/SKILL.md"), "被外部覆盖");
  await expect(s.loader.load(s.id)).rejects.toThrow("产物不完整");
  await writeFile(path.join(s.directory, "skills/guide/SKILL.md"), s.asset);
  expect((await s.loader.load(s.id)).code).toBe(s.code);
});

it("更新或卸载使在途加载失效，迟到结果不会交给调用窗口", async () => {
  const s = await fixture();
  const pending = s.loader.load(s.id);
  s.loader.invalidate(s.id);
  await expect(pending).rejects.toThrow("已变化");
  expect((await s.loader.load(s.id)).code).toBe(s.code);
});

it("首次校验失败不会缓存失败任务，修复包后可以重新加载", async () => {
  const s = await fixture();
  await writeFile(path.join(s.directory, "main.js"), "未完成构建");
  await expect(s.loader.load(s.id)).rejects.toThrow("产物不完整");
  await writeFile(path.join(s.directory, "main.js"), s.code);
  expect((await s.loader.load(s.id)).code).toBe(s.code);
});
