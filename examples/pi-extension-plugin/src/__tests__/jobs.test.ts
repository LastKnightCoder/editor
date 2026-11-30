import { afterEach, expect, it, vi } from "vitest";
import type { JsonValue, PluginContext } from "@tau/plugins";
import type { PluginBackendClient } from "@tau/plugins/backend";
import { InstallJobs } from "../jobs";
import { PiPackageManager } from "../manager";

afterEach(() => vi.useRealTimers());

function fixture() {
  const controller = new AbortController();
  const values = new Map<string, JsonValue>([
    ["install-jobs", [{ operationId: "install", spec: "npm:fixture", createdAt: 1 }]],
  ]);
  const call = vi.fn<PluginBackendClient["call"]>();
  const context: Pick<PluginContext, "signal" | "storage" | "backend"> = {
    signal: controller.signal,
    storage: {
      get: async (key: string) => values.get(key),
      set: async (key: string, value: JsonValue) => {
        values.set(key, value);
      },
      delete: async (key: string) => {
        values.delete(key);
      },
    },
    backend: {
      call,
      subscribe: () => ({ dispose: () => undefined }),
      getState: async () => ({ state: "running" }),
    },
  };
  const manager = new PiPackageManager(context, {
    pluginId: "fixture",
    entry: "agent/runtime.mjs",
    revision: "revision",
  });
  return { controller, call, manager, jobs: new InstallJobs(context, manager) };
}

it("后台恢复后自动应用先前等待的安装，无需重新进入页面", async () => {
  vi.useFakeTimers();
  const { controller, call, manager, jobs } = fixture();
  call.mockRejectedValue(new Error("后台未授权"));
  await jobs.sync();
  expect(jobs.current().views.map(view => view.state)).toEqual(["waiting"]);
  call.mockImplementation(async method =>
    method === "status"
      ? {
          state: "completed",
          package: {
            installationId: "installed",
            revision: "revision",
            root: "/fixture",
            summary: {
              name: "fixture",
              version: "1.0.0",
              source: "npm:fixture",
              counts: { extensions: 1, skills: 0, prompts: 0, themes: 0 },
            },
          },
        }
      : null
  );
  await vi.advanceTimersToNextTimerAsync();
  expect(
    (await manager.selections()).map(item => ({
      id: item.package.installationId,
      enabled: item.enabled,
    }))
  ).toEqual([{ id: "installed", enabled: true }]);
  expect(await manager.jobs()).toEqual([]);
  expect(jobs.current().views).toEqual([]);
  controller.abort();
});

it("插件停止后不再为等待中的安装查询后台", async () => {
  vi.useFakeTimers();
  const { controller, call, jobs } = fixture();
  call.mockRejectedValue(new Error("后台暂不可用"));
  await jobs.sync();
  controller.abort();
  call.mockClear();
  await vi.runAllTimersAsync();
  expect(call).not.toHaveBeenCalled();
  expect(jobs.current().views.map(view => view.state)).toEqual(["waiting"]);
});
