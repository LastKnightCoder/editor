import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LocalAudio from "../index";

const wire = vi.hoisted(() => ({ resolve: vi.fn(), preview: vi.fn() }));
vi.mock("@/commands", () => ({ readBinaryFile: vi.fn() }));
vi.mock("@/utils/mediaSource", () => ({ resolveMediaSource: wire.resolve }));
vi.mock("@/utils/localMediaPath", () => ({ toLocalMediaPreviewUrl: wire.preview }));
vi.mock("@/stores/useSettingStore", () => ({
  default: (select: (state: unknown) => unknown) =>
    select({ setting: { misc: { audio: { autoCacheRemote: true } } } }),
}));
vi.mock("@/components/MissingSyncedResourceCard", () => ({
  useMissingSyncedResource: () => ({}),
  MissingSyncedResourceCard: () => null,
}));
vi.mock("@tau/shared", () => ({
  AudioPlayer: (props: { src: string; onError(): void }) => (
    <audio src={props.src || undefined} onError={props.onError} />
  ),
}));

let cleanup: (() => void) | undefined;
beforeEach(() => {
  vi.resetAllMocks();
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
});
function render(src: string) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const rerender = (next: string) => act(() => root.render(<LocalAudio src={next} />));
  const unmount = () => {
    act(() => root.unmount());
    cleanup = undefined;
  };
  cleanup = unmount;
  rerender(src);
  return {
    rerender,
    unmount,
    audio: () => {
      const element = container.querySelector("audio");
      if (!element) throw new Error("Missing audio element");
      return element;
    },
  };
}

it("换源和卸载时释放本次创建的 blob，不释放调用方传入的地址", async () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  wire.resolve.mockResolvedValueOnce({
    url: "blob:owned",
    method: "blob",
    localPath: "/audio.m4a",
  });
  const view = render("/audio.m4a");
  await act(async () => Promise.resolve());
  expect(view.audio().getAttribute("src")).toBe("blob:owned");
  wire.resolve.mockResolvedValueOnce({ url: "blob:borrowed", method: "direct" });
  view.rerender("blob:borrowed");
  await act(async () => Promise.resolve());
  expect(view.audio().getAttribute("src")).toBe("blob:borrowed");
  view.unmount();
  expect(revoke.mock.calls).toEqual([["blob:owned"]]);
});

it.each(["换源", "卸载"])("%s后的迟到预览立即释放且不覆盖当前音频", async change => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  let finish: ((value: unknown) => void) | undefined;
  wire.resolve.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const view = render("/old.m4a");
  if (change === "换源") {
    wire.resolve.mockResolvedValueOnce({
      url: "ltoh://current",
      method: "app-protocol",
      localPath: "/current.m4a",
    });
    view.rerender("/current.m4a");
  } else view.unmount();
  await act(async () => {
    finish?.({ url: "blob:late", method: "blob", localPath: "/old.m4a" });
    await Promise.resolve();
  });
  expect(revoke).toHaveBeenCalledWith("blob:late");
  if (change === "换源") expect(view.audio().getAttribute("src")).toBe("ltoh://current");
});

it("远程播放失败后改播缓存，卸载时释放回退预览", async () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  wire.resolve.mockResolvedValue({
    url: "https://cdn.test/audio",
    method: "remote",
    pendingLocalPath: Promise.resolve("/cached.m4a"),
  });
  wire.preview.mockResolvedValue({ url: "blob:fallback", method: "blob" });
  const view = render("https://cdn.test/audio");
  await act(async () => Promise.resolve());
  expect(view.audio().getAttribute("src")).toBe("https://cdn.test/audio");
  await act(async () => {
    view.audio().dispatchEvent(new Event("error"));
    await Promise.resolve();
  });
  expect(view.audio().getAttribute("src")).toBe("blob:fallback");
  view.unmount();
  expect(revoke).toHaveBeenCalledWith("blob:fallback");
});
