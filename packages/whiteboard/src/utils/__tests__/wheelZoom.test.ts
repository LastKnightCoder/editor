/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import Board from "../../Board";
import { BOARD_TO_CONTAINER, MAX_ZOOM, MIN_ZOOM } from "../../constants";
import { ViewPortPlugin } from "../../plugins/ViewPortPlugin";
import { computeWheelZoom, isWheelZoomGesture } from "../wheelGesture";

describe("滚轮缩放与触控板捏合", () => {
  it("⌘（metaKey）与 Ctrl（ctrlKey）均识别为缩放手势", () => {
    expect(isWheelZoomGesture({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(isWheelZoomGesture({ ctrlKey: false, metaKey: true })).toBe(true);
    expect(isWheelZoomGesture({ ctrlKey: false, metaKey: false })).toBe(false);
  });

  it("触控板连续微增量捏合无节流平滑放大，且指针下方画布点保持不动", () => {
    const board = new Board(
      [],
      { minX: 100, minY: 50, width: 800, height: 600, zoom: 1 },
      { selectArea: null, selectedElements: [] },
      []
    );
    const container = document.createElement("div");
    Object.defineProperty(container, "clientWidth", { value: 800 });
    Object.defineProperty(container, "clientHeight", { value: 600 });
    container.getBoundingClientRect = () =>
      ({ left: 100, top: 80, right: 900, bottom: 680, width: 800, height: 600 }) as DOMRect;
    BOARD_TO_CONTAINER.set(board, container);

    const plugin = new ViewPortPlugin();
    // 指针位于白板内 (300, 200) → 初始画布坐标为 (100 + 300/1, 50 + 200/1) = (400, 250)
    const pointerClientX = 100 + 300;
    const pointerClientY = 80 + 200;
    const canvasXBefore = board.viewPort.minX + 300 / board.viewPort.zoom;
    const canvasYBefore = board.viewPort.minY + 200 / board.viewPort.zoom;

    // 连续 3 帧触控板捏合（同一毫秒内触发，验证已去掉 100ms 硬节流）
    let prevZoom = board.viewPort.zoom;
    for (let i = 0; i < 3; i++) {
      const event = new WheelEvent("wheel", {
        clientX: pointerClientX,
        clientY: pointerClientY,
        deltaY: -6,
        deltaMode: 0,
        ctrlKey: true,
        cancelable: true,
      });
      plugin.onWheel(event, board);
      expect(board.viewPort.zoom).toBeGreaterThan(prevZoom);
      prevZoom = board.viewPort.zoom;
    }

    const canvasXAfter = board.viewPort.minX + 300 / board.viewPort.zoom;
    const canvasYAfter = board.viewPort.minY + 200 / board.viewPort.zoom;
    expect(canvasXAfter).toBeCloseTo(canvasXBefore, 5);
    expect(canvasYAfter).toBeCloseTo(canvasYBefore, 5);
  });

  it("macOS 按住 ⌘ 滚动滚轮可触发缩放并钳位在 [MIN_ZOOM, MAX_ZOOM]", () => {
    const board = new Board(
      [],
      { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
      { selectArea: null, selectedElements: [] },
      []
    );
    const container = document.createElement("div");
    Object.defineProperty(container, "clientWidth", { value: 800 });
    Object.defineProperty(container, "clientHeight", { value: 600 });
    container.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }) as DOMRect;
    BOARD_TO_CONTAINER.set(board, container);

    const plugin = new ViewPortPlugin();
    plugin.onWheel(
      new WheelEvent("wheel", {
        clientX: 400,
        clientY: 300,
        deltaY: -100,
        metaKey: true,
        cancelable: true,
      }),
      board
    );
    expect(board.viewPort.zoom).toBeGreaterThan(1);

    expect(
      computeWheelZoom(
        MAX_ZOOM,
        { deltaY: -500, deltaMode: 0, ctrlKey: true, metaKey: false },
        MIN_ZOOM,
        MAX_ZOOM
      )
    ).toBe(MAX_ZOOM);
    expect(
      computeWheelZoom(
        MIN_ZOOM,
        { deltaY: 500, deltaMode: 0, ctrlKey: true, metaKey: false },
        MIN_ZOOM,
        MAX_ZOOM
      )
    ).toBe(MIN_ZOOM);
  });
});
