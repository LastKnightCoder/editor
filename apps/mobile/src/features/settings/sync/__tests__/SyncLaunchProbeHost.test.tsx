import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SettingCompat, SyncVersionResponse } from "../../../../types";
import { mobilePluginState } from "../../../../app/plugins/content";
import { SyncLaunchProbeHost } from "../SyncLaunchProbeHost";

const wire = vi.hoisted(() => ({
  setting: null as SettingCompat | null,
  check: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("../../../../app/AppContext", () => ({
  useAppContext: () => ({ syncSettings: { safeSetting: wire.setting, isSyncing: false } }),
}));
vi.mock("../../../../services/tauri", () => ({ syncCheckVersions: wire.check }));
vi.mock("../../../../components/toast", () => ({ toast: wire.notify }));

let root: Root;
const setting = (name: string, endpoint = "first"): SettingCompat => ({
  database: { active: name, databases: [] },
  imageBed: { active: "local", enableCompression: true, local: { path: "resources" } },
  sync: { active: "plugin", plugin: { id: "sync", configurations: { sync: { endpoint } } } },
});
const render = async (name: string, endpoint?: string) => {
  wire.setting = setting(name, endpoint);
  mobilePluginState.set({ database: name, phase: "ready", message: "" });
  await act(async () => root.render(<SyncLaunchProbeHost />));
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
  vi.clearAllMocks();
  wire.check.mockImplementation(async (): Promise<SyncVersionResponse> => ({
    databaseName: wire.setting?.database.active ?? "",
    localVersion: 1,
    remoteVersion: 2,
  }));
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

it("各库独立探活并保留各自冷却，同一插件改配置后重新检查", async () => {
  await render("A.db");
  await render("B.db");
  expect(wire.notify).toHaveBeenCalledTimes(2);
  expect(wire.check).toHaveBeenCalledTimes(2);
  await render("A.db");
  expect(wire.check).toHaveBeenCalledTimes(2);
  await render("A.db", "second");
  expect(wire.check).toHaveBeenCalledTimes(3);
  expect(wire.notify).toHaveBeenCalledTimes(3);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(wire.check).toHaveBeenCalledTimes(4);
  expect(wire.notify).toHaveBeenCalledTimes(3);
});

it("旧库请求仍在途时，新库立即检查且忽略旧库迟到的提醒", async () => {
  let reply!: (value: SyncVersionResponse) => void;
  wire.check.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        reply = resolve;
      })
  );
  await render("A.db");
  await render("B.db");
  expect(wire.notify).toHaveBeenCalledTimes(1);
  await act(async () => {
    reply({ databaseName: "A.db", localVersion: 1, remoteVersion: 3 });
    await Promise.resolve();
  });
  expect(wire.notify).toHaveBeenCalledTimes(1);
  await render("A.db");
  expect(wire.notify).toHaveBeenCalledTimes(2);
});
