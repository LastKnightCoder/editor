import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { TableRowHeight } from "../../types";
import { TABLE_ROW_HEIGHT_PX } from "../../core/tableHighlight";

/** 每张表只测一个行盒，字号变化时让所有文本格保留完整行。 */
export function useTableTextLayout(rowHeight: TableRowHeight) {
  const metricsRef = useRef<HTMLSpanElement>(null);
  const [lineHeight, setLineHeight] = useState(0);

  useLayoutEffect(() => {
    const metrics = metricsRef.current;
    if (!metrics) return;
    const measure = () => {
      const height = Number.parseFloat(getComputedStyle(metrics).lineHeight);
      if (height > 0) setLineHeight(height);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(metrics);
    return () => observer.disconnect();
  }, []);

  const maxLines = rowHeight === "tall" ? 4 : 2;
  const padding = rowHeight === "tall" ? 8 : 16;
  const availableHeight = TABLE_ROW_HEIGHT_PX[rowHeight] - padding - 1;
  const lines =
    lineHeight > 0
      ? Math.max(1, Math.min(maxLines, Math.floor(availableHeight / lineHeight)))
      : maxLines;
  const style: CSSProperties & {
    "--table-text-lines": number;
    "--table-text-max-height"?: string;
  } = {
    "--table-text-lines": lines,
    "--table-text-max-height": lineHeight > 0 ? `${lines * lineHeight}px` : undefined,
  };
  return { metricsRef, style };
}
