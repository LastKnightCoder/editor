import { useEffect, type RefObject } from "react";
import { useMemoizedFn } from "ahooks";

export interface FillPointer {
  x: number;
  y: number;
  altKey: boolean;
}

/** 拖拽期间按视口边缘滚动；滚动后重新定位，目标不依赖虚拟行是否已挂载。 */
export function useFillPointer(
  enabled: boolean,
  scrollRef: RefObject<HTMLDivElement | null>,
  pointerRef: RefObject<FillPointer | null>,
  onMove: (pointer: FillPointer) => void
) {
  const move = useMemoizedFn(onMove);
  useEffect(() => {
    if (!enabled) return;
    const onMouseMove = (event: MouseEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY, altKey: event.altKey };
      move(pointerRef.current);
    };
    const speed = (position: number, start: number, end: number) => {
      const edge = Math.min(28, (end - start) / 2);
      if (edge <= 0) return 0;
      if (position < start + edge) return -Math.min(16, start + edge - position);
      if (position > end - edge) return Math.min(16, position - end + edge);
      return 0;
    };
    let frame = 0;
    const tick = () => {
      const scroll = scrollRef.current;
      const pointer = pointerRef.current;
      if (scroll && pointer) {
        const rect = scroll.getBoundingClientRect();
        const top = scroll.scrollTop;
        const left = scroll.scrollLeft;
        scroll.scrollTop = Math.max(
          0,
          Math.min(
            scroll.scrollHeight - scroll.clientHeight,
            top + speed(pointer.y, rect.top, rect.bottom)
          )
        );
        scroll.scrollLeft = Math.max(
          0,
          Math.min(
            scroll.scrollWidth - scroll.clientWidth,
            left + speed(pointer.x, rect.left, rect.right)
          )
        );
        if (top !== scroll.scrollTop || left !== scroll.scrollLeft) move(pointer);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    window.addEventListener("mousemove", onMouseMove);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("mousemove", onMouseMove);
    };
  }, [enabled, scrollRef, pointerRef, move]);
}
