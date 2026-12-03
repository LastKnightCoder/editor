import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { MissingResourceInfo } from "@tau/shared/sync-large-files";
import { useMissingSyncedResource } from "..";

const transport = vi.hoisted(() => ({ inspect: vi.fn() }));
vi.mock("@/commands", () => ({
  inspectMissingResourceFile: transport.inspect,
  downloadSingleResourceFile: vi.fn(),
}));

it("资源切换后忽略旧诊断回执，当前资源仍能正常显示占位", async () => {
  let reply!: (info: MissingResourceInfo) => void;
  transport.inspect.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        reply = resolve;
      })
  );
  let hook!: ReturnType<typeof useMissingSyncedResource>;
  function Probe({ source }: { source: string }) {
    hook = useMissingSyncedResource(source, { checkOnMount: false });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Probe source="~/.editor/resources/old.pdf" />));
    let request!: ReturnType<typeof hook.inspect>;
    await act(async () => {
      request = hook.inspect();
    });
    await act(async () => root.render(<Probe source="~/.editor/resources/current.pdf" />));
    await act(async () => {
      reply({ fileName: "old.pdf", reason: "download-skipped", canDownload: true });
      await request;
    });
    expect(hook.info).toBeNull();
    const current: MissingResourceInfo = {
      fileName: "current.pdf",
      reason: "not-downloaded",
      canDownload: true,
    };
    transport.inspect.mockResolvedValueOnce(current);
    await act(async () => {
      await hook.inspect();
    });
    expect(hook.info).toEqual(current);
  } finally {
    await act(async () => root.unmount());
  }
});
