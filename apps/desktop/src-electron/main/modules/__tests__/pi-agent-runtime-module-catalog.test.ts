import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { AgentArtifactStore } from "../agent-runtime/artifacts";
import { AgentRuntimeModuleCatalog } from "../agent-runtime/module-catalog";
import { AgentRuntimePackagePreparations } from "../agent-runtime/package-preparations";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "tau-module-catalog-"));
  cleanup.push(async () => {
    if (dirname(root) !== resolve(tmpdir())) throw new Error("清理路径越界");
    await rm(root, { recursive: true, force: true });
  });
  const directory = join(root, "installed");
  await mkdir(directory);
  const artifacts = new AgentArtifactStore(join(root, "artifacts"));
  cleanup.push(() => artifacts.dispose());
  const catalog = new AgentRuntimeModuleCatalog(artifacts);
  cleanup.push(() => catalog.dispose());
  const source = async (version: string) => {
    const main = "module.exports.default = {};";
    const runtime = "export const version = " + JSON.stringify(version) + ";";
    await writeFile(join(directory, "main.js"), main);
    await writeFile(join(directory, "runtime.mjs"), runtime);
    return {
      directory,
      manifest: {
        id: "fixture.runtime",
        name: "Runtime",
        version,
        apiVersion: 1,
        formatVersion: 4,
        kind: "plugin",
        platform: "portable",
        profile: "agent-v1",
        format: "cjs",
        main: "main.js",
        agent: { apiVersion: 1, runtime: "node", modules: ["runtime.mjs"] },
        targets: { desktop: { minAppVersion: "0.68.1" } },
        integrity: {
          "main.js": createHash("sha256").update(main).digest("hex"),
          "runtime.mjs": createHash("sha256").update(runtime).digest("hex"),
        },
      },
    };
  };
  return { catalog, artifacts, source };
}

describe("不可变模块引用目录", () => {
  it("模块租约携带原包的引擎要求，登记后改写来源不改变在途约束", async () => {
    const s = await setup();
    const source = await s.source("1.0.0");
    const manifest = {
      ...source.manifest,
      agent: { ...source.manifest.agent, engines: { pi: "1.5.2" } },
    };
    const prepared = await s.catalog.registerPackage({ ...source, manifest });
    manifest.agent.engines.pi = "999.0.0";
    const reference = prepared.modules[0];
    if (!reference) throw new Error("缺少运行模块引用");
    const running = s.catalog.acquire(reference);
    expect(running.engines?.pi).toBe("1.5.2");
    running.dispose();
    prepared.dispose();
  });
  it("窗口在复制中释放请求后迟到结果不复活，同名新请求仍可取得原版本", async () => {
    const s = await setup();
    const source = await s.source("1.0.0");
    const preparations = new AgentRuntimePackagePreparations(s.catalog);
    const old = preparations.prepare(1, "request", source, "runtime.mjs");
    const canceled = expect(old).rejects.toThrow();
    preparations.release(1);
    const current = await preparations.prepare(1, "request", source, "runtime.mjs");
    await canceled;
    const running = s.catalog.acquire(current);
    preparations.release(1, "request");
    await s.artifacts.collectUnused();
    expect(await readFile(running.entry, "utf8")).toContain('"1.0.0"');
    running.dispose();
    await s.artifacts.collectUnused();
    await expect(stat(running.entry)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("不同窗口的相同请求身份分别拥有生产者引用，错误入口不会留下隐藏拥有者", async () => {
    const s = await setup();
    const source = await s.source("1.0.0");
    const preparations = new AgentRuntimePackagePreparations(s.catalog);
    const reference = await preparations.prepare(1, "request", source, "runtime.mjs");
    await preparations.prepare(2, "request", source, "runtime.mjs");
    preparations.release(1);
    const running = s.catalog.acquire(reference);
    preparations.release(2);
    await expect(preparations.prepare(3, "bad", source, "main.js")).rejects.toMatchObject({
      code: "MODULE_ENTRY_UNAVAILABLE",
    });
    running.dispose();
    await s.artifacts.collectUnused();
    expect(() => s.catalog.acquire(reference)).toThrow(
      expect.objectContaining({ code: "MODULE_REVISION_UNAVAILABLE" })
    );
  });

  it("生产者注销后在途引用仍保留原代码，新包不会接管原模块引用", async () => {
    const s = await setup();
    const owner = new AbortController();
    const first = await s.catalog.registerPackage(await s.source("1.0.0"), {
      ownerSignal: owner.signal,
    });
    const reference = first.modules[0];
    if (!reference) throw new Error("缺少模块引用");
    const running = s.catalog.acquire(reference);
    owner.abort();
    const second = await s.catalog.registerPackage(await s.source("2.0.0"));
    const nextReference = second.modules[0];
    if (!nextReference) throw new Error("缺少新模块引用");
    const next = s.catalog.acquire(nextReference);
    await s.artifacts.collectUnused();
    expect(await readFile(running.entry, "utf8")).toContain('"1.0.0"');
    expect(await readFile(next.entry, "utf8")).toContain('"2.0.0"');
    expect(reference.entry).toBe("runtime.mjs");
    expect(reference.revision).not.toBe(nextReference.revision);
    running.dispose();
    await s.artifacts.collectUnused();
    expect(() => s.catalog.acquire(reference)).toThrow(
      expect.objectContaining({ code: "MODULE_REVISION_UNAVAILABLE" })
    );
    expect((await stat(next.entry)).isFile()).toBe(true);
    next.dispose();
    second.dispose();
  });

  it("请求完成后的取消不撤销生产者所有权，来源撤销才释放该所有权", async () => {
    const s = await setup();
    const request = new AbortController();
    const owner = new AbortController();
    const prepared = await s.catalog.registerPackage(await s.source("1.0.0"), {
      signal: request.signal,
      ownerSignal: owner.signal,
    });
    const reference = prepared.modules[0];
    if (!reference) throw new Error("缺少模块引用");
    request.abort();
    const active = s.catalog.acquire(reference);
    owner.abort();
    await s.artifacts.collectUnused();
    expect((await stat(active.entry)).isFile()).toBe(true);
    active.dispose();
    await s.artifacts.collectUnused();
    await expect(stat(active.entry)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("入口或版本不匹配时不猜测最新模块，重复释放旧句柄不影响重新登记", async () => {
    const s = await setup();
    const source = await s.source("1.0.0");
    const first = await s.catalog.registerPackage(source);
    const reference = first.modules[0];
    if (!reference) throw new Error("缺少模块引用");
    expect(() => s.catalog.acquire({ ...reference, entry: "main.js" })).toThrow(
      expect.objectContaining({ code: "MODULE_ENTRY_UNAVAILABLE" })
    );
    expect(() => s.catalog.acquire({ ...reference, revision: "missing" })).toThrow(
      expect.objectContaining({ code: "MODULE_REVISION_UNAVAILABLE" })
    );
    first.dispose();
    const second = await s.catalog.registerPackage(source);
    first.dispose();
    const current = s.catalog.acquire(reference);
    second.dispose();
    await s.catalog.dispose();
    await s.artifacts.collectUnused();
    expect(() => s.catalog.acquire(reference)).toThrow(
      expect.objectContaining({ code: "SESSION_CLOSED" })
    );
    expect((await stat(current.entry)).isFile()).toBe(true);
    current.dispose();
    await s.artifacts.collectUnused();
    await expect(stat(current.entry)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
