import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, stat, writeFile, rm } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { AgentArtifactStore, type AgentArtifactSource } from "../agent-runtime/artifacts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (dirname(root) !== resolve(tmpdir())) throw new Error("测试清理路径越界");
    await rm(root, { recursive: true, force: true });
  }
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "tau-agent-artifacts-"));
  roots.push(root);
  const directory = join(root, "source");
  await mkdir(directory);
  const store = new AgentArtifactStore(join(root, "cache"));
  const source = async (revision: string, content: string): Promise<AgentArtifactSource> => {
    await writeFile(join(directory, "runtime.mjs"), content);
    return {
      identity: revision,
      directory,
      files: { "runtime.mjs": { sha256: createHash("sha256").update(content).digest("hex") } },
    };
  };
  return { root, store, source, directory };
}

describe("原生运行代码产物引用", () => {
  it("源目录升级后旧引用仍读取旧代码，回收只删除已释放的产物", async () => {
    const s = await setup();
    const first = await s.store.acquire(await s.source("v1", "export const value = 1;"));
    const second = await s.store.acquire(await s.source("v2", "export const value = 2;"));
    await s.store.collectUnused();
    expect(await readFile(join(first.directory, "runtime.mjs"), "utf8")).toContain("value = 1");
    expect(await readFile(join(second.directory, "runtime.mjs"), "utf8")).toContain("value = 2");
    first.dispose();
    first.dispose();
    await s.store.collectUnused();
    await expect(stat(first.directory)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(second.directory)).isDirectory()).toBe(true);
    second.dispose();
    await s.store.collectUnused();
    await expect(stat(second.directory)).rejects.toMatchObject({ code: "ENOENT" });
    await s.store.dispose();
  });

  it("共享准备中的一个调用者取消不撤销另一个调用者的代码引用", async () => {
    const s = await setup();
    const source = await s.source("shared", "export const ready = true;");
    const controller = new AbortController();
    const first = s.store.acquire(source, { signal: controller.signal });
    const rejected = expect(first).rejects.toMatchObject({ code: "ABORTED" });
    const second = s.store.acquire(source);
    await Promise.resolve();
    controller.abort();
    await rejected;
    const lease = await second;
    await s.store.collectUnused();
    expect(await readFile(join(lease.directory, "runtime.mjs"), "utf8")).toContain("ready = true");
    lease.dispose();
    await s.store.collectUnused();
    await s.store.dispose();
  });

  it("准备时摘要不符不替换旧产物，后续正确准备可以重试", async () => {
    const s = await setup();
    const old = await s.store.acquire(await s.source("old", "old"));
    const broken = await s.source("broken", "expected");
    await writeFile(join(s.directory, "runtime.mjs"), "changed");
    await expect(s.store.acquire(broken)).rejects.toMatchObject({
      code: "ARTIFACT_INTEGRITY_MISMATCH",
    });
    expect(await readFile(join(old.directory, "runtime.mjs"), "utf8")).toBe("old");
    await writeFile(join(s.directory, "runtime.mjs"), "expected");
    const retried = await s.store.acquire(broken);
    expect(await readFile(join(retried.directory, "runtime.mjs"), "utf8")).toBe("expected");
    old.dispose();
    retried.dispose();
    await s.store.collectUnused();
    await s.store.dispose();
  });

  it("上一调用全部取消后，新调用不继承正在退出的准备任务", async () => {
    const s = await setup();
    const source = await s.source("retry-canceled", "retry");
    const controller = new AbortController();
    const pending = s.store.acquire(source, { signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    await Promise.resolve();
    controller.abort();
    await rejected;
    const retried = await s.store.acquire(source);
    expect(await readFile(join(retried.directory, "runtime.mjs"), "utf8")).toBe("retry");
    retried.dispose();
    await s.store.collectUnused();
    await s.store.dispose();
  });

  it("重开缓存时拒绝损坏副本，回收后从有效源恢复", async () => {
    const s = await setup();
    const source = await s.source("persisted", "correct");
    const lease = await s.store.acquire(source);
    lease.dispose();
    await s.store.dispose();
    await writeFile(join(lease.directory, "runtime.mjs"), "corrupt");
    const reopened = new AgentArtifactStore(join(s.root, "cache"));
    await expect(reopened.acquire(source)).rejects.toMatchObject({ code: "ARTIFACT_CORRUPT" });
    await reopened.collectUnused();
    const recovered = await reopened.acquire(source);
    expect(await readFile(join(recovered.directory, "runtime.mjs"), "utf8")).toBe("correct");
    recovered.dispose();
    await reopened.collectUnused();
    await reopened.dispose();
  });

  it("保留指向同一产物目录的原生依赖链接，回收不会越过缓存目录", async () => {
    const s = await setup();
    const source = await s.source("linked", "dependency");
    const lease = await s.store.acquire({
      ...source,
      links: { "node_modules/current": { target: ".", directory: true } },
    });
    expect(await readFile(join(lease.directory, "node_modules/current/runtime.mjs"), "utf8")).toBe(
      "dependency"
    );
    lease.dispose();
    await s.store.collectUnused();
    expect(await readFile(join(s.directory, "runtime.mjs"), "utf8")).toBe("dependency");
    await s.store.dispose();
  });

  it("代码产物保留作用域包和本机合法文件名，不套用网页 URL 字符限制", async () => {
    const s = await setup();
    const source = await s.source("names", "entry");
    const name = "node_modules/@scope/依赖 #%.json";
    await mkdir(dirname(join(s.directory, name)), { recursive: true });
    await writeFile(join(s.directory, name), "payload");
    const lease = await s.store.acquire({
      ...source,
      files: {
        ...source.files,
        [name]: { sha256: createHash("sha256").update("payload").digest("hex") },
      },
    });
    expect(await readFile(join(lease.directory, name), "utf8")).toBe("payload");
    lease.dispose();
    await s.store.collectUnused();
    await s.store.dispose();
  });
});
