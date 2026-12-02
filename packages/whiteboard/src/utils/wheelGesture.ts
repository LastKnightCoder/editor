import { isCanvasOverlayEvent } from "./events";

const scrollAreas = new WeakSet<HTMLElement>();
const GESTURE_IDLE_MS = 200;

/** 鼠标 ⌘/Ctrl + 滚轮与触控板双指捏合（Chromium 派发 ctrlKey）均视为画布缩放手势 */
export function isWheelZoomGesture(event: Pick<WheelEvent, "ctrlKey" | "metaKey">): boolean {
  return Boolean(event.ctrlKey || event.metaKey);
}

/** 按滚轮/捏合增量计算连续指数缩放倍率：触控板微增量 60fps 丝滑跟手，鼠标刻度自然响应 */
export function computeWheelZoom(
  currentZoom: number,
  event: Pick<WheelEvent, "deltaY" | "deltaMode" | "ctrlKey" | "metaKey">,
  minZoom: number,
  maxZoom: number
): number {
  if (event.deltaY === 0) return currentZoom;
  const pixelDelta =
    event.deltaMode === 1
      ? event.deltaY * 16
      : event.deltaMode === 2
        ? event.deltaY * 120
        : event.deltaY;
  // 触控板双指捏合：ctrlKey && !metaKey && 像素模式 && 连续小增量
  const isTrackpadPinch =
    event.ctrlKey && !event.metaKey && event.deltaMode === 0 && Math.abs(pixelDelta) < 50;
  const clampedDelta = isTrackpadPinch
    ? Math.max(-50, Math.min(50, pixelDelta))
    : Math.max(-120, Math.min(120, pixelDelta));
  const sensitivity = isTrackpadPinch ? 0.01 : 0.0014;
  const nextZoom = currentZoom * Math.exp(-clampedDelta * sensitivity);
  return Math.max(minZoom, Math.min(maxZoom, nextZoom));
}

export function getWheelPixelDelta(event: WheelEvent, viewport: HTMLElement) {
  const unitX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientWidth : 1;
  const unitY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
  return { x: event.deltaX * unitX, y: event.deltaY * unitY };
}

export function registerWheelScrollArea(element: HTMLElement) {
  scrollAreas.add(element);
  return () => {
    scrollAreas.delete(element);
  };
}

/** wheel 没有标准结束事件，以连续事件间的空闲时间划分手势。 */
export function createWheelGestureHandler(
  container: HTMLElement,
  onCanvasWheel: (event: WheelEvent) => void
) {
  let owner: HTMLElement | null = null;
  let lastTime = -Infinity;

  return (event: WheelEvent) => {
    if (isCanvasOverlayEvent(event)) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[data-whiteboard-root]") !== container) return;

    if (isWheelZoomGesture(event)) {
      lastTime = -Infinity;
      owner = null;
      onCanvasWheel(event);
      return;
    }
    if (event.deltaX === 0 && event.deltaY === 0) return;

    const now = Date.now();
    if (
      now - lastTime > GESTURE_IDLE_MS ||
      (owner && (!container.contains(owner) || !scrollAreas.has(owner)))
    ) {
      owner = null;
      for (
        let element: Element | null = target;
        element && element !== container;
        element = element.parentElement
      ) {
        if (element instanceof HTMLElement && scrollAreas.has(element)) {
          owner = element;
          break;
        }
      }
    }
    lastTime = now;

    if (!owner) {
      onCanvasWheel(event);
      return;
    }

    if (target && owner.contains(target)) return;

    // 指针离开起始正文时，仍将本轮位移交给原正文，避免滚动画布或另一张卡片。
    event.stopPropagation();
    event.preventDefault();
    const delta = getWheelPixelDelta(event, owner);
    owner.scrollLeft += delta.x;
    owner.scrollTop += delta.y;
  };
}
