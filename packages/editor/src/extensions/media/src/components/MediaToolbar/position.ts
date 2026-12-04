export interface RectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface MediaToolbarLayoutInput {
  anchor: RectLike;
  viewport: RectLike;
  toolbar: { width: number; height: number };
  gap?: number;
  edge?: number;
}

export interface MediaToolbarPosition {
  top: number;
  left: number;
  visible: boolean;
}

const DEFAULT_GAP = 12;
const DEFAULT_EDGE = 8;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * 计算块属性条的视口固定坐标：
 * 1. 默认放在块上方居中；
 * 2. 上方放不下时，若下方仍在可视区内则翻到块下方；
 * 3. 上下都放不下（如文档顶部的长图或高度超过视口的块）时，贴在块可视区域的顶部内侧；
 * 4. 水平方向居中对齐并约束在可视区左右边界内；块完全滚出可视区时隐藏。
 */
export function computeMediaToolbarPosition({
  anchor,
  viewport,
  toolbar,
  gap = DEFAULT_GAP,
  edge = DEFAULT_EDGE,
}: MediaToolbarLayoutInput): MediaToolbarPosition {
  const hasGeometry = anchor.width > 0 || anchor.height > 0;
  const outOfView =
    hasGeometry &&
    (anchor.bottom <= viewport.top ||
      anchor.top >= viewport.bottom ||
      anchor.right <= viewport.left ||
      anchor.left >= viewport.right);

  const minTop = viewport.top + edge;
  const maxTop = Math.max(minTop, viewport.bottom - toolbar.height - edge);
  const aboveTop = anchor.top - gap - toolbar.height;
  const belowTop = anchor.bottom + gap;

  let top: number;
  if (aboveTop >= minTop) {
    top = Math.min(aboveTop, maxTop);
  } else if (belowTop >= minTop && belowTop <= maxTop) {
    top = belowTop;
  } else {
    const insideTop = Math.max(minTop, anchor.top + edge);
    const insideMax = Math.max(minTop, Math.min(maxTop, anchor.bottom - toolbar.height - edge));
    top = Math.min(insideTop, insideMax);
  }

  const minLeft = viewport.left + edge;
  const maxLeft = Math.max(minLeft, viewport.right - toolbar.width - edge);
  const idealLeft = anchor.left + anchor.width / 2 - toolbar.width / 2;
  const left = clamp(idealLeft, minLeft, maxLeft);

  return {
    top: Math.round(top),
    left: Math.round(left),
    visible: !outOfView,
  };
}
