import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "vite";
import { buildAgentRuntimeWorker } from "../build-agent-runtime-worker.mjs";

async function withWorker(dependency, run) {
  const desktop = await mkdtemp(join(tmpdir(), "tau-agent-worker-boundary-"));
  const workers = join(desktop, "src-electron/main/workers");
  await mkdir(workers, { recursive: true });
  try {
    await writeFile(
      join(workers, "agent-runtime.worker.ts"),
      'export { value } from "./dependency";\n'
    );
    await writeFile(join(workers, "dependency.ts"), dependency);
    await run(() => buildAgentRuntimeWorker(build, desktop, { logLevel: "silent" }));
  } finally {
    await rm(desktop, { recursive: true, force: true });
  }
}

// 容器曾经由历史编辑间接加载资料库宿主，直到 utilityProcess 启动才因 electron.app 缺失退出。
for (const [kind, dependency] of [
  ["静态", 'import { app } from "electron"; export const value = app;'],
  ["动态", 'export const value = () => import("electron/main");'],
]) {
  test(`Agent 容器的间接${kind}依赖引入 Electron 时阻止构建`, async () => {
    await withWorker(dependency, async compile => {
      await assert.rejects(compile, /Agent 容器不能依赖 Electron.*dependency\.ts/s);
    });
  });
}

test("Agent 容器允许使用 Node 内置模块", async () => {
  await withWorker(
    'import { tmpdir } from "node:os"; export const value = tmpdir;',
    async compile => {
      await assert.doesNotReject(compile);
    }
  );
});
