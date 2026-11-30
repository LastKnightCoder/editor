import { useEffect, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { locateOutlineHeader } from "./position";
import type { OutlineHeader } from "./types";

export type ResolveOutlineAnchor = (header: OutlineHeader, index: number) => HTMLElement | null;

/**
 * 大纲的滚动同步：监听滚动容器给出当前节，并提供点击定位。
 * 返回的 headers 按值复用上一轮引用，标题未变时下游 memo 条目不重渲染。
 */
export function useOutlineSync(
  incomingHeaders: OutlineHeader[],
  scrollEl: HTMLElement | null | undefined,
  resolveAnchor: ResolveOutlineAnchor | undefined
) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const previousHeaders = useRef<OutlineHeader[]>([]);
  const nextHeaders = incomingHeaders.map((header, index) => {
    const previous = previousHeaders.current[index];
    return previous &&
      previous.id === header.id &&
      previous.level === header.level &&
      previous.title === header.title
      ? previous
      : header;
  });
  if (
    nextHeaders.length !== previousHeaders.current.length ||
    nextHeaders.some((header, index) => header !== previousHeaders.current[index])
  ) {
    previousHeaders.current = nextHeaders;
  }
  const headers = previousHeaders.current;
  const requestSyncRef = useRef<(() => void) | null>(null);

  const findAnchor = useMemoizedFn((header: OutlineHeader, index: number): HTMLElement | null => {
    if (resolveAnchor) return resolveAnchor(header, index);
    return document.getElementById(header.id);
  });

  useEffect(() => {
    if (!scrollEl) return;

    let raf = 0;
    let previous = 0;
    const sync = () => {
      raf = 0;
      const maxScrollTop = scrollEl.scrollHeight - scrollEl.clientHeight;
      // 触底时选中末节，1px 容差兼容缩放取整。
      if (maxScrollTop > 1 && scrollEl.scrollTop >= maxScrollTop - 1) {
        setActiveId(headers[headers.length - 1]?.id ?? null);
        return;
      }
      const containerTop = scrollEl.getBoundingClientRect().top + scrollEl.clientTop;
      const containerBottom = containerTop + scrollEl.clientHeight;
      const anchors = headers.flatMap((header, index) => {
        const anchor = findAnchor(header, index);
        for (let node = anchor; node && node !== scrollEl; node = node.parentElement) {
          if (node.hidden || node.style?.display === "none") return [];
        }
        return anchor ? [{ header, anchor }] : [];
      });
      const result = locateOutlineHeader(
        anchors.length,
        index => anchors[index].anchor.getBoundingClientRect(),
        containerTop,
        containerBottom,
        previous
      );
      previous = result.next;
      setActiveId(anchors[result.active]?.header.id ?? null);
    };
    const requestSync = () => {
      if (!raf) raf = requestAnimationFrame(sync);
    };
    requestSyncRef.current = requestSync;

    sync();
    scrollEl.addEventListener("scroll", requestSync, { passive: true });
    const observer = new ResizeObserver(requestSync);
    observer.observe(scrollEl);
    return () => {
      scrollEl.removeEventListener("scroll", requestSync);
      observer.disconnect();
      if (raf) cancelAnimationFrame(raf);
      requestSyncRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollEl, headers, resolveAnchor, findAnchor]);

  useEffect(() => requestSyncRef.current?.(), [incomingHeaders]);

  const scrollToHeader = useMemoizedFn((header: OutlineHeader, index: number) => {
    const anchor = findAnchor(header, index);
    if (!anchor || !scrollEl) return;
    const top =
      anchor.getBoundingClientRect().top -
      scrollEl.getBoundingClientRect().top +
      scrollEl.scrollTop;
    scrollEl.scrollTo({ top, behavior: "smooth" });
  });

  return { headers, activeId, scrollToHeader };
}

/** 最浅层级作为缩进基线 */
export function getOutlineBaseLevel(headers: readonly OutlineHeader[]): number {
  return headers.reduce((level, header) => Math.min(level, header.level), headers[0]?.level ?? 1);
}
