import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isMac } from "@/platform";
import { useMediaPageShortcuts } from "../useMediaPageShortcuts";

let root: Root;
let host: HTMLDivElement;

const stubVisible = (el: Element, visible: boolean) => {
  vi.spyOn(el, "getClientRects").mockReturnValue(
    (visible ? [{ width: 320, height: 180 }] : []) as unknown as DOMRectList
  );
};

function setupVideo(video: HTMLVideoElement, initialPaused = true) {
  let paused = initialPaused;
  Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
  const play = vi.spyOn(video, "play").mockImplementation(() => {
    paused = false;
    return Promise.resolve();
  });
  const pause = vi.spyOn(video, "pause").mockImplementation(() => {
    paused = true;
  });
  return { play, pause };
}

function Probe({
  scoped = false,
  singleKey = true,
  enabled = true,
}: {
  scoped?: boolean;
  singleKey?: boolean;
  enabled?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scopeRef = useRef<HTMLDivElement | null>(null);
  useMediaPageShortcuts({
    getMedia: () => videoRef.current,
    scopeRef: scoped ? scopeRef : undefined,
    singleKey,
    enabled,
  });
  return (
    <div ref={scopeRef} data-scope>
      <video ref={videoRef} />
      <div data-transcript>字幕内容</div>
      <button type="button" data-btn>
        按钮
      </button>
      <input data-input />
      <div contentEditable suppressContentEditableWarning data-editor />
    </div>
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const modInit = isMac ? { metaKey: true } : { ctrlKey: true };

const requireEl = <T extends Element>(selector: string): T => {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error(`未找到元素: ${selector}`);
  return el;
};

describe("useMediaPageShortcuts", () => {
  it("非输入区按空格或 K 切换播放/暂停，长按重复事件不反复抖动", async () => {
    await act(async () => root.render(<Probe />));
    const video = requireEl<HTMLVideoElement>("video");
    stubVisible(video, true);
    const { play, pause } = setupVideo(video, false);
    const transcript = requireEl<HTMLElement>("[data-transcript]");

    const spaceDown = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    transcript.dispatchEvent(spaceDown);
    expect(spaceDown.defaultPrevented).toBe(true);
    expect(pause).toHaveBeenCalledTimes(1);

    // 按住不放产生的 repeat 事件拦截滚动但不再次切换
    const repeatDown = new KeyboardEvent("keydown", {
      key: " ",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    transcript.dispatchEvent(repeatDown);
    expect(repeatDown.defaultPrevented).toBe(true);
    expect(play).not.toHaveBeenCalled();

    transcript.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true })
    );
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("编辑区与按钮上放行单键，但 Mod+Shift+P 在编辑时仍可切换播放/暂停", async () => {
    await act(async () => root.render(<Probe />));
    const video = requireEl<HTMLVideoElement>("video");
    stubVisible(video, true);
    const { play, pause } = setupVideo(video, false);
    const input = requireEl<HTMLInputElement>("[data-input]");
    const editor = requireEl<HTMLElement>("[data-editor]");
    const button = requireEl<HTMLButtonElement>("[data-btn]");

    for (const target of [input, editor, button]) {
      const event = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(pause).not.toHaveBeenCalled();

    const togglePause = new KeyboardEvent("keydown", {
      key: "p",
      code: "KeyP",
      shiftKey: true,
      ...modInit,
      bubbles: true,
      cancelable: true,
    });
    editor.dispatchEvent(togglePause);
    expect(togglePause.defaultPrevented).toBe(true);
    expect(pause).toHaveBeenCalledTimes(1);

    const toggleResume = new KeyboardEvent("keydown", {
      key: "p",
      code: "KeyP",
      shiftKey: true,
      ...modInit,
      bubbles: true,
      cancelable: true,
    });
    editor.dispatchEvent(toggleResume);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("视频隐藏、存在模态浮层、事件已被消费或超出限定容器时不触发", async () => {
    await act(async () => root.render(<Probe scoped />));
    const video = requireEl<HTMLVideoElement>("video");
    const { pause } = setupVideo(video, false);
    const transcript = requireEl<HTMLElement>("[data-transcript]");

    // 不可见（Activity 隐藏态）不触发
    stubVisible(video, false);
    transcript.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })
    );
    expect(pause).not.toHaveBeenCalled();

    // 可见但在 scopeRef 外部（如白板画布）不触发
    stubVisible(video, true);
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })
    );
    expect(pause).not.toHaveBeenCalled();

    // 有弹窗时不触发
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    transcript.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })
    );
    expect(pause).not.toHaveBeenCalled();
    dialog.remove();

    // 已被播放器/编辑器消费（defaultPrevented）不重复触发
    const consumed = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    consumed.preventDefault();
    transcript.dispatchEvent(consumed);
    expect(pause).not.toHaveBeenCalled();
  });
});
