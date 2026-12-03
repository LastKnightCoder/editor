import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Board from "../../Board";
import { createEmptyRichTextContent } from "../../utils/RichTextContentUtil";
import { DOMSizeMeasurer } from "../DOMSizeMeasurer";
import { embeddedTextOptions } from "../text";

let height: number;
let notifyResize: (() => void) | undefined;
let board: Board;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  height = 56;
  notifyResize = undefined;
  board = new Board(
    [],
    { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
    { selectedElements: [], selectArea: null }
  );
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (!(target instanceof HTMLElement) || !target.id.startsWith("measure-")) return;
        Object.defineProperty(target, "scrollHeight", { get: () => height });
        notifyResize = () => {
          const style = getComputedStyle(target);
          const contentHeight =
            height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
          this.callback(
            [
              {
                target,
                contentRect: new DOMRectReadOnly(0, 0, 280, contentHeight),
                borderBoxSize: [],
                contentBoxSize: [],
                devicePixelContentBoxSize: [],
              },
            ],
            this
          );
        };
      }
      disconnect() {
        return undefined;
      }
      unobserve() {
        return undefined;
      }
    }
  );
});

afterEach(async () => {
  await act(async () => vi.runAllTimersAsync());
  board.destroy();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function startMeasurement() {
  const measurer = new DOMSizeMeasurer(board, embeddedTextOptions.kit);
  const result: number[] = [];
  await act(async () => {
    void measurer
      .measureRichTextHeight("new-text", createEmptyRichTextContent(), 280)
      .then(value => {
        result.push(value);
      });
  });
  await act(async () => vi.advanceTimersToNextFrame());
  if (!notifyResize) throw new Error("测量容器未开始观察尺寸");
  await act(async () => notifyResize?.());
  return result;
}

// Column 插入前会等待离屏测量；尺寸稳定后不会再收到 ResizeObserver 通知。
it("离屏文字只收到一次尺寸通知也能在布局稳定后完成测量", async () => {
  const result = await startMeasurement();
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(result).toEqual([56]);
});

it("首次尺寸通知后高度仍变化时等待新高度稳定", async () => {
  const result = await startMeasurement();
  height = 80;
  await act(async () => vi.advanceTimersToNextFrame());
  expect(result).toEqual([]);
  height = 104;
  await act(async () => vi.advanceTimersToNextFrame());
  expect(result).toEqual([]);
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(result).toEqual([104]);
});
