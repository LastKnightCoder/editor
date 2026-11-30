import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { inspect } from "node:util";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { AgentLocalContractRegistry } from "@tau/plugins/agent-contracts";
import type { AgentContractRef } from "@tau/plugins/agent";
import { AgentRuntimeModules } from "../agent-runtime/modules";
import type { AgentRuntimeModuleLoad } from "../agent-runtime/configuration";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "tau-pi-compatibility-"));
  cleanup.push(async () => {
    if (dirname(root) !== resolve(tmpdir())) throw new Error("清理目录越界");
    await rm(root, { recursive: true, force: true });
  });
  const log = join(root, "executed.txt");
  await writeFile(log, "");
  const errors: unknown[] = [];
  const native = new AgentLocalContractRegistry();
  native.register({ id: "tau.engine.pi", major: 1, minor: 0 }, {});
  const modules = new AgentRuntimeModules(
    {
      runtime: { runtimeId: "runtime", generation: "generation" },
      session: { workspaceId: "library", sessionId: "session", epoch: "epoch", cwd: root },
      services: new AgentLocalContractRegistry(),
      native,
      signal: new AbortController().signal,
    },
    error => errors.push(error)
  );
  cleanup.push(() => modules.dispose());
  const load = async (
    id: string,
    pi?: string,
    contracts: AgentContractRef[] = []
  ): Promise<AgentRuntimeModuleLoad> => {
    const entry = join(root, id + ".mjs");
    await writeFile(
      entry,
      `import { appendFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(id + ":import\n")});
      export default { apiVersion: 1, configure(context) {
        appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(id + ":configure\n")});
        context.register({ dispose() { appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(id + ":dispose\n")}); } });
      } };`
    );
    return {
      entry,
      ...(pi ? { engines: { pi } } : {}),
      bundle: {
        providerId: "provider",
        extensionId: id,
        revision: id,
        configurationRevision: "configuration",
        source: null,
        runtimeModule: { pluginId: "test.plugin", revision: "immutable", entry: id + ".mjs" },
        contracts,
        resources: [],
      },
    };
  };
  return { modules, errors, load, executed: () => readFile(log, "utf8") };
}

it("宿主升级后不兼容 Pi 模块连顶层代码也不执行，兼容模块仍能装配与回收", async () => {
  const s = await setup();
  await s.modules.activate([await s.load("old", "999.0.0"), await s.load("current", VERSION)]);
  expect(await s.executed()).toBe("current:import\ncurrent:configure\n");
  expect(s.errors).toEqual([
    expect.objectContaining({
      code: "PI_VERSION_INCOMPATIBLE",
      details: expect.objectContaining({
        required: "999.0.0",
        actual: VERSION,
        extensionId: "old",
      }),
    }),
  ]);
  await s.modules.dispose();
  expect(await s.executed()).toBe("current:import\ncurrent:configure\ncurrent:dispose\n");
});

it("未声明 Pi 版本的 Pi 模块被跳过，不使用 Pi 的通用 Agent 模块继续运行", async () => {
  const s = await setup();
  await s.modules.activate([
    await s.load("undeclared", undefined, [{ id: "tau.engine.pi", major: 1, minMinor: 0 }]),
    await s.load("generic"),
  ]);
  expect(await s.executed()).toBe("generic:import\ngeneric:configure\n");
  expect(s.errors).toEqual([expect.objectContaining({ code: "PI_VERSION_INCOMPATIBLE" })]);
});

it("模块失败日志保留操作身份和阶段，不泄露来源配置或异常中的凭据", async () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const s = await setup();
    const load = await s.load("private-config");
    const secret = "PRIVATE_AGENT_CONFIG_SENTINEL";
    await writeFile(
      load.entry,
      "export default { apiVersion: 1, configure(ctx) { throw new Error(ctx.bundle.source.token); } };"
    );
    await expect(
      s.modules.activate([{ ...load, bundle: { ...load.bundle, source: { token: secret } } }])
    ).rejects.toThrow(secret);
    await s.modules.dispose();
    expect(
      warn.mock.calls.some(
        ([, fields]) =>
          fields?.pluginId === "test.plugin" &&
          fields?.phase === "configure" &&
          fields?.runtimeId === "runtime"
      )
    ).toBe(true);
    expect(inspect([...info.mock.calls, ...warn.mock.calls], { depth: null })).not.toContain(
      secret
    );
    expect(inspect([...info.mock.calls, ...warn.mock.calls], { depth: null })).not.toContain(
      "ctx.bundle.source.token"
    );
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
});
