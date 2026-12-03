import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProgressBar, { BREAK_TOOLTIP_DELAY_MS, TOOLTIP_HOVER_DELAY_MS } from "../ProgressBar";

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
  return container.firstElementChild as HTMLElement;
};

/** jsdom 没有 PointerEvent 构造器，用 MouseEvent 充当（React 按事件类型分发） */
const pointer = async (target: HTMLElement, type: string, init: MouseEventInit = {}) => {
  await act(async () => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, ...init }));
  });
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.useRealTimers();
});

describe("ProgressBar 悬停气泡", () => {
  const renderTooltip = () => <span data-testid="tip">tip</span>;

  it("路过不出气泡，停留足够久才出现并开始上报位置", async () => {
    const onPointerValue = vi.fn();
    const bar = await mount(
      <ProgressBar
        value={0.3}
        onCommit={vi.fn()}
        onPointerValue={onPointerValue}
        renderTooltip={renderTooltip}
      />
    );

    await pointer(bar, "pointerover");
    await pointer(bar, "pointermove");
    await act(async () => {
      vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS - 50);
    });
    expect(bar.querySelector("[data-testid=tip]")).toBeNull();
    expect(onPointerValue).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(bar.querySelector("[data-testid=tip]")).not.toBeNull();
    expect(onPointerValue).toHaveBeenCalled();
  });

  it("停留未满就离开，不会再出气泡", async () => {
    const bar = await mount(
      <ProgressBar value={0.3} onCommit={vi.fn()} renderTooltip={renderTooltip} />
    );
    await pointer(bar, "pointerover");
    await pointer(bar, "pointerout", { relatedTarget: document.body });
    await act(async () => {
      vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS * 2);
    });
    expect(bar.querySelector("[data-testid=tip]")).toBeNull();
  });

  it("按下拖动时立即显示气泡", async () => {
    const bar = await mount(
      <ProgressBar value={0.3} onCommit={vi.fn()} renderTooltip={renderTooltip} />
    );
    bar.setPointerCapture = vi.fn();
    await pointer(bar, "pointerdown");
    expect(bar.querySelector("[data-testid=tip]")).not.toBeNull();
  });
});

const mockTrackRect = (el: HTMLElement, width = 400) => {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: width,
    bottom: 16,
    width,
    height: 16,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
};

describe("ProgressBar 章节分段吸附", () => {
  it("悬停在分段点附近时快速出气泡并吸附到精确边界，轻点带微抖仍精确落到该分段", async () => {
    const onCommit = vi.fn();
    const onPointerValue = vi.fn();
    const bar = await mount(
      <ProgressBar
        value={0}
        breaks={[0.25, 0.5]}
        onCommit={onCommit}
        onPointerValue={onPointerValue}
        renderTooltip={v => <span data-testid="tip">{v}</span>}
      />
    );
    mockTrackRect(bar, 400);
    bar.setPointerCapture = vi.fn();
    bar.hasPointerCapture = vi.fn(() => true);
    bar.releasePointerCapture = vi.fn();

    // 0.25 对应 x = 100，在左侧 5px 处悬停即吸附到 0.25
    await pointer(bar, "pointerover", { clientX: 95 });
    await act(async () => {
      vi.advanceTimersByTime(BREAK_TOOLTIP_DELAY_MS);
    });
    expect(bar.querySelector("[data-testid=tip]")?.textContent).toBe("0.25");
    expect(onPointerValue).toHaveBeenLastCalledWith(0.25);

    // 按下后抬起前手抖 3px（滑出边界几像素但未超过拖动阈值），仍提交精确的 0.25
    await pointer(bar, "pointerdown", { clientX: 95 });
    await pointer(bar, "pointermove", { clientX: 92 });
    await pointer(bar, "pointerup", { clientX: 92 });
    expect(onCommit).toHaveBeenLastCalledWith(0.25);
  });

  it("按下后连续拖动超过阈值解除吸附，允许落到分段旁的任意位置", async () => {
    const onCommit = vi.fn();
    const bar = await mount(<ProgressBar value={0} breaks={[0.5]} onCommit={onCommit} />);
    mockTrackRect(bar, 400);
    bar.setPointerCapture = vi.fn();
    bar.hasPointerCapture = vi.fn(() => true);
    bar.releasePointerCapture = vi.fn();

    // 从远处拖到 0.5 旁边的 196px（0.49）松手，不被吸附回 0.5
    await pointer(bar, "pointerdown", { clientX: 120 });
    await pointer(bar, "pointermove", { clientX: 196 });
    await pointer(bar, "pointerup", { clientX: 196 });
    expect(onCommit).toHaveBeenLastCalledWith(196 / 400);
  });

  it("相邻分段很近时点击吸附到最近的那个分段", async () => {
    const onCommit = vi.fn();
    // 400px 轨道上分别在 100px 与 110px
    const bar = await mount(<ProgressBar value={0} breaks={[0.25, 0.275]} onCommit={onCommit} />);
    mockTrackRect(bar, 400);
    bar.setPointerCapture = vi.fn();
    bar.hasPointerCapture = vi.fn(() => true);
    bar.releasePointerCapture = vi.fn();

    await pointer(bar, "pointerdown", { clientX: 108 });
    await pointer(bar, "pointerup", { clientX: 108 });
    expect(onCommit).toHaveBeenLastCalledWith(0.275);
  });
});
