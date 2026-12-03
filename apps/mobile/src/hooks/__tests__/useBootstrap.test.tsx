import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { mobilePluginState } from "../../app/plugins/content";
import type { SyncVersionResponse } from "../../types";
import { syncCheckVersions } from "../../services/tauri";
import { useBootstrap } from "../useBootstrap";

vi.mock("../../services/tauri", () => ({ syncCheckVersions: vi.fn() }));

it("等待目标库宿主就绪，晚到的旧库版本不能覆盖新库", async () => {
  const root = createRoot(document.createElement("div"));
  let hook!: ReturnType<typeof useBootstrap>;
  function Harness() {
    hook = useBootstrap();
    return null;
  }
  const original = mobilePluginState.get();
  const next = { databaseName: "B.db", localVersion: 0, remoteVersion: 2 };
  let finish!: (result: SyncVersionResponse) => void;
  const old = new Promise<SyncVersionResponse>(resolve => {
    finish = resolve;
  });
  try {
    await act(async () => root.render(<Harness />));
    act(() => hook.selectDatabase("A.db"));
    mobilePluginState.set({ database: "A.db", phase: "ready", message: "" });
    vi.mocked(syncCheckVersions).mockReturnValueOnce(old).mockResolvedValueOnce(next);
    const first = hook.refreshVersions();
    await Promise.resolve();
    act(() => hook.selectDatabase("B.db"));
    const second = hook.refreshVersions();
    await Promise.resolve();
    expect(syncCheckVersions).toHaveBeenCalledTimes(1);
    await act(async () => {
      mobilePluginState.set({ database: "B.db", phase: "ready", message: "" });
      await second;
    });
    finish({ databaseName: "A.db", localVersion: 9, remoteVersion: 10 });
    await expect(first).rejects.toThrow("DATABASE_REPLACED");
    expect(hook.versions).toEqual(next);
  } finally {
    mobilePluginState.set(original);
    act(() => root.unmount());
  }
});
