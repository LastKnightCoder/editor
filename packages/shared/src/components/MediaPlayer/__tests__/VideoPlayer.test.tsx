import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import VideoPlayer from "../VideoPlayer";
import { VIDEO_POSITION_PREFIX } from "../usePlaybackResume";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLElement | null = null;

const mount = async (node: React.ReactNode) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(node);
  });
  return container;
};

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  localStorage.clear();
});

/** jsdom 的 video 没有真实时长，按需补上元数据并派发 loadedmetadata */
const loadMetadata = async (video: HTMLVideoElement, duration: number) => {
  Object.defineProperty(video, "duration", { configurable: true, value: duration });
  Object.defineProperty(video, "readyState", { configurable: true, value: 1 });
  await act(async () => {
    video.dispatchEvent(new Event("loadedmetadata"));
    video.dispatchEvent(new Event("durationchange"));
  });
};

const press = async (target: HTMLElement, key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
};

describe("VideoPlayer", () => {
  it("聚焦后方向键快进 5 秒并弹出 OSD", async () => {
    const el = await mount(<VideoPlayer src="a.mp4" />);
    const video = el.querySelector("video")!;
    await loadMetadata(video, 600);
    video.currentTime = 100;

    const player = el.firstElementChild as HTMLElement;
    const event = await press(player, "ArrowRight");

    expect(event.defaultPrevented).toBe(true);
    expect(video.currentTime).toBe(105);
    expect(el.textContent).toContain("+5 秒");
  });

  it("组合键不拦截，交给应用级快捷键", async () => {
    const el = await mount(<VideoPlayer src="a.mp4" />);
    const player = el.firstElementChild as HTMLElement;
    const event = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      player.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
  });

  it("快捷键改倍速时回调宿主", async () => {
    const onPlaybackRateChange = vi.fn();
    const el = await mount(
      <VideoPlayer src="a.mp4" playbackRate={1} onPlaybackRateChange={onPlaybackRateChange} />
    );
    await press(el.firstElementChild as HTMLElement, ">");
    expect(onPlaybackRateChange).toHaveBeenCalledWith(1.25);
    expect(el.textContent).toContain("1.25× 速度");
  });

  it("有保存的播放位置时续播并提示，可从头播放", async () => {
    localStorage.setItem(`${VIDEO_POSITION_PREFIX}note.mp4`, "252");
    const el = await mount(<VideoPlayer src="blob:x" persistKey="note.mp4" />);
    const video = el.querySelector("video")!;
    await loadMetadata(video, 728);

    expect(video.currentTime).toBe(252);
    expect(el.textContent).toContain("已从上次的 4:12 继续");

    const restart = Array.from(el.querySelectorAll("button")).find(
      button => button.textContent === "从头播放"
    )!;
    await act(async () => restart.click());
    expect(video.currentTime).toBe(0);
    expect(el.textContent).not.toContain("已从上次");
  });

  it("调用方的 block 等显示类不破坏内部纵向布局", async () => {
    const el = await mount(<VideoPlayer src="a.mp4" className="block w-full" />);
    const player = el.firstElementChild as HTMLElement;
    expect(player.className).toContain("block");
    expect((player.firstElementChild as HTMLElement).className).toContain("flex-col");
  });

  it("点击章节分割点附近时精确跳到该章起点并切换当前章节名", async () => {
    // 29 / 49 * 49 在 IEEE-754 浮点下小于 29，回归验证不会误落到上一章
    const chapters = [
      { start: 0, title: "引言" },
      { start: 29, title: "核心方法" },
    ];
    const el = await mount(<VideoPlayer src="a.mp4" chapters={chapters} framePreview={false} />);
    const video = el.querySelector("video");
    if (!video) throw new Error("未渲染 video 元素");
    await loadMetadata(video, 49);

    const slider = el.querySelector("[data-media-progress]") as HTMLElement;
    expect(slider).not.toBeNull();
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 490,
      bottom: 16,
      width: 490,
      height: 16,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    slider.setPointerCapture = vi.fn();
    slider.hasPointerCapture = vi.fn(() => true);
    slider.releasePointerCapture = vi.fn();

    // 29 / 49 对应 290px，在 285px 处点击应吸附到精确的 29 秒
    await act(async () => {
      slider.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 285 })
      );
      slider.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 285 }));
    });
    await act(async () => {
      video.dispatchEvent(new Event("timeupdate"));
    });

    expect(video.currentTime).toBe(29);
    expect(el.textContent).toContain("核心方法");
  });

  it("点击画面中央播放按钮后焦点留在播放器，紧接着按空格可立即暂停", async () => {
    // 回归：中央播放覆盖按钮点击后随 playing=true 卸载，若未先归位焦点到容器，焦点掉回 body 导致空格/K 失效
    const el = await mount(<VideoPlayer src="a.mp4" />);
    const player = el.firstElementChild as HTMLElement;
    const video = el.querySelector("video");
    if (!video) throw new Error("未渲染 video 元素");
    let paused = true;
    Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
    const play = vi.spyOn(video, "play").mockImplementation(() => {
      paused = false;
      video.dispatchEvent(new Event("play"));
      return Promise.resolve();
    });
    const pause = vi.spyOn(video, "pause").mockImplementation(() => {
      paused = true;
      video.dispatchEvent(new Event("pause"));
    });

    const overlayPlay = el.querySelector<HTMLButtonElement>('button.absolute[aria-label="播放"]');
    if (!overlayPlay) throw new Error("未找到中央播放按钮");
    await act(async () => {
      overlayPlay.focus();
      overlayPlay.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(play).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(player);

    const spaceEvent = await press(document.activeElement as HTMLElement, " ");
    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("鼠标点击静音等控件后焦点归位播放器，按空格切换播放而非重复点击原按钮", async () => {
    const el = await mount(<VideoPlayer src="a.mp4" />);
    const player = el.firstElementChild as HTMLElement;
    const video = el.querySelector("video");
    if (!video) throw new Error("未渲染 video 元素");
    const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
    const muteBtn = el.querySelector<HTMLButtonElement>('button[aria-label="静音"]');
    if (!muteBtn) throw new Error("未找到静音按钮");

    await act(async () => {
      muteBtn.focus();
      muteBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(document.activeElement).toBe(player);

    const spaceEvent = await press(document.activeElement as HTMLElement, " ");
    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(play).toHaveBeenCalledTimes(1);
  });
});
