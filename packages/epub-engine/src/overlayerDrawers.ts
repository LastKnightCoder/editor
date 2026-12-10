import { Overlayer } from "../vendor/foliate/overlayer.js";
import type { EbookMarkupStyle } from "./types";

const SVG_NS = "http://www.w3.org/2000/svg";

function createSvgElement(tag: string): SVGElement {
  return document.createElementNS(SVG_NS, tag);
}

/** Custom SVG strikeout drawer matching Overlayer's highlight/underline/squiggly contract. */
export function drawStrikeout(rects: DOMRect[], options: Record<string, unknown> = {}): SVGElement {
  const color = typeof options.color === "string" ? options.color : "#b06a5e";
  const width = typeof options.width === "number" ? options.width : 1.8;
  const writingMode = typeof options.writingMode === "string" ? options.writingMode : "";
  const g = createSvgElement("g");
  g.setAttribute("fill", color);
  const vertical = writingMode === "vertical-rl" || writingMode === "vertical-lr";
  for (const { left, top, width: w, height: h } of rects) {
    const el = createSvgElement("rect");
    if (vertical) {
      el.setAttribute("x", String(left + w / 2 - width / 2));
      el.setAttribute("y", String(top));
      el.setAttribute("width", String(width));
      el.setAttribute("height", String(h));
    } else {
      el.setAttribute("x", String(left));
      el.setAttribute("y", String(top + h / 2 - width / 2));
      el.setAttribute("width", String(w));
      el.setAttribute("height", String(width));
    }
    g.append(el);
  }
  return g;
}

export type OverlayerDrawer = (rects: DOMRect[], options?: Record<string, unknown>) => SVGElement;

export function getOverlayerDrawer(style: EbookMarkupStyle): OverlayerDrawer {
  switch (style) {
    case "underline":
      return Overlayer.underline;
    case "squiggly":
      return Overlayer.squiggly;
    case "strikeout":
      return drawStrikeout;
    case "highlight":
    default:
      return Overlayer.highlight;
  }
}

export function drawFlashOutline(
  rects: DOMRect[],
  options: Record<string, unknown> = {}
): SVGElement {
  return Overlayer.outline(rects, {
    color: "hsl(22 58% 42%)",
    width: 2.5,
    padding: 2,
    radius: 3,
    ...options,
  });
}
