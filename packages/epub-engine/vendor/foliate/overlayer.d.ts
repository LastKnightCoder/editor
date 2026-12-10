export class Overlayer {
  static highlight(rects: DOMRect[], options?: Record<string, unknown>): SVGElement;
  static underline(rects: DOMRect[], options?: Record<string, unknown>): SVGElement;
  static squiggly(rects: DOMRect[], options?: Record<string, unknown>): SVGElement;
  static outline(rects: DOMRect[], options?: Record<string, unknown>): SVGElement;
}
