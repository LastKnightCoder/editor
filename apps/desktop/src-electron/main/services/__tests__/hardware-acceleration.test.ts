// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

const state = vi.hoisted(() => ({ directory: "", disable: vi.fn(), warn: vi.fn() }));
vi.mock("electron", () => ({
  app: { getPath: () => state.directory, disableHardwareAcceleration: state.disable },
}));
vi.mock("electron-log", () => ({ default: { info: vi.fn(), warn: state.warn } }));

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  state.directory = await mkdtemp(path.join(tmpdir(), "tau-hardware-acceleration-"));
});
afterEach(async () => {
  await rm(state.directory, { recursive: true, force: true });
});

it("默认开启，修改偏好后只在下一次启动应用硬件加速状态", async () => {
  const service = await import("../hardware-acceleration");
  service.initializeHardwareAcceleration();
  expect(service.hardwareAccelerationSnapshot()).toEqual({ enabled: true, restartRequired: false });
  expect(await service.updateHardwareAcceleration(false)).toEqual({
    enabled: false,
    restartRequired: true,
  });
  expect(state.disable).not.toHaveBeenCalled();

  vi.resetModules();
  const restarted = await import("../hardware-acceleration");
  restarted.initializeHardwareAcceleration();
  expect(restarted.hardwareAccelerationSnapshot()).toEqual({
    enabled: false,
    restartRequired: false,
  });
  expect(state.disable).toHaveBeenCalledOnce();
  expect(await restarted.updateHardwareAcceleration(true)).toEqual({
    enabled: true,
    restartRequired: true,
  });

  state.disable.mockClear();
  vi.resetModules();
  const enabledAgain = await import("../hardware-acceleration");
  enabledAgain.initializeHardwareAcceleration();
  expect(enabledAgain.hardwareAccelerationSnapshot()).toEqual({
    enabled: true,
    restartRequired: false,
  });
  expect(state.disable).not.toHaveBeenCalled();
});

it("改回本次启动的偏好后不再要求重启", async () => {
  const service = await import("../hardware-acceleration");
  service.initializeHardwareAcceleration();
  await service.updateHardwareAcceleration(false);
  expect(await service.updateHardwareAcceleration(true)).toEqual({
    enabled: true,
    restartRequired: false,
  });
});

it("保存失败保留原有偏好，并允许再次保存", async () => {
  const service = await import("../hardware-acceleration");
  service.initializeHardwareAcceleration();
  const target = path.join(state.directory, "hardware-acceleration.json");
  await mkdir(target);
  await expect(service.updateHardwareAcceleration(false)).rejects.toThrow();
  expect(service.hardwareAccelerationSnapshot()).toEqual({ enabled: true, restartRequired: false });
  await rm(target, { recursive: true });
  expect(await service.updateHardwareAcceleration(false)).toEqual({
    enabled: false,
    restartRequired: true,
  });
});

it("损坏的设置不阻止启动，记录警告并使用默认偏好", async () => {
  await writeFile(path.join(state.directory, "hardware-acceleration.json"), "{broken");
  const service = await import("../hardware-acceleration");
  service.initializeHardwareAcceleration();
  expect(service.hardwareAccelerationSnapshot()).toEqual({ enabled: true, restartRequired: false });
  expect(state.disable).not.toHaveBeenCalled();
  expect(state.warn).toHaveBeenCalled();
});

it("拒绝无效输入并保留已保存的偏好", async () => {
  const service = await import("../hardware-acceleration");
  service.initializeHardwareAcceleration();
  await service.updateHardwareAcceleration(false);
  await expect(service.updateHardwareAcceleration("false" as never)).rejects.toThrow();

  vi.resetModules();
  const restarted = await import("../hardware-acceleration");
  restarted.initializeHardwareAcceleration();
  expect(restarted.hardwareAccelerationSnapshot()).toEqual({
    enabled: false,
    restartRequired: false,
  });
});
