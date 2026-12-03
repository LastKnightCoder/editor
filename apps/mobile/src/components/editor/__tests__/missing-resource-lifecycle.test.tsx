import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useMobileMissingSyncedResource } from "../MissingSyncedResourceCard";
import type { ResourceSyncActionResponse } from "../../../types";

const transport = vi.hoisted(() => ({ download: vi.fn(), invalidate: vi.fn() }));
vi.mock("../../../services/tauri", () => ({ resourceSyncDownloadFile: transport.download }));
vi.mock("../localMedia", () => ({ invalidateLocalMediaCache: transport.invalidate }));

it("下载期间切换资源后，旧回执不能刷新新资源或清除其下载状态", async () => {
  let reply!: (value: ResourceSyncActionResponse) => void;
  transport.download.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        reply = resolve;
      })
  );
  let hook!: ReturnType<typeof useMobileMissingSyncedResource>;
  const refreshed: string[] = [];
  function Probe({ name }: { name: string }) {
    hook = useMobileMissingSyncedResource(`~/.editor/resources/${name}`, {
      onDownloaded: () => refreshed.push(name),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Probe name="old.pdf" />));
    let request!: ReturnType<typeof hook.download>;
    await act(async () => {
      request = hook.download();
    });
    expect(hook.downloading).toBe(true);
    await act(async () => root.render(<Probe name="current.pdf" />));
    await act(async () => {
      reply({ ok: true, message: "done" });
      await request;
    });
    expect(refreshed).toEqual([]);
    expect(transport.invalidate).not.toHaveBeenCalled();
    expect(hook.error).toBeNull();
    transport.download.mockResolvedValueOnce({ ok: true, message: "done" });
    await act(async () => {
      await hook.download();
    });
    expect(refreshed).toEqual(["current.pdf"]);
    expect(transport.invalidate).toHaveBeenCalledWith("current.pdf");
  } finally {
    await act(async () => root.unmount());
  }
});
