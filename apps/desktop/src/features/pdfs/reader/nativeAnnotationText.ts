import type { TextLayout } from "@embedpdf/engine";
import type { EnginePageQuad as PageQuad } from "./engineAdapter";
import { createCapabilityToken, definePlugin } from "@embedpdf/react/runtime";
import { joinSelectedLines } from "./annotationModel";
import type { NativeMarkup } from "./nativeAnnotationSource";

function containsCenter(quad: PageQuad, glyph: PageQuad): boolean {
  const corners = [glyph.upperLeft, glyph.upperRight, glyph.lowerRight, glyph.lowerLeft];
  const center = {
    x: corners.reduce((sum, point) => sum + point.x, 0) / 4,
    y: corners.reduce((sum, point) => sum + point.y, 0) / 4,
  };
  const polygon = [quad.upperLeft, quad.upperRight, quad.lowerRight, quad.lowerLeft];
  const area = polygon.reduce((sum, point, index) => {
    const next = polygon[(index + 1) % polygon.length];
    return sum + point.x * next.y - next.x * point.y;
  }, 0);
  if (Math.abs(area) < Number.EPSILON) return false;
  const crosses = polygon.map((point, index) => {
    const next = polygon[(index + 1) % polygon.length];
    return (next.x - point.x) * (center.y - point.y) - (next.y - point.y) * (center.x - point.x);
  });
  return crosses.every(value => value >= 0) || crosses.every(value => value <= 0);
}

export async function readNativeMarkupText(
  markup: NativeMarkup,
  page: {
    layout: () => Promise<TextLayout>;
    slice: (range: { start: number; count: number }) => Promise<string>;
  }
): Promise<string> {
  const layout = await page.layout();
  const selected = new Set<number>();
  for (const quad of markup.quadPoints) {
    for (let index = 0; index < layout.charCount; index++) {
      const glyph = layout.charQuad(index);
      if (glyph && containsCenter(quad, glyph)) selected.add(index);
    }
  }
  const indices = [...selected].sort((a, b) => a - b);
  const ranges: Array<{ start: number; count: number }> = [];
  for (const index of indices) {
    const last = ranges[ranges.length - 1];
    if (last && last.start + last.count === index) last.count += 1;
    else ranges.push({ start: index, count: 1 });
  }
  const parts = await Promise.all(ranges.map(range => page.slice(range)));
  return joinSelectedLines(parts.join("\n").split(/\r?\n/));
}

export const NATIVE_ANNOTATION_TEXT = createCapabilityToken<{
  readText: (markup: NativeMarkup) => Promise<string>;
}>("tau-native-annotation-text", { promises: { readText: true } });

export const nativeAnnotationTextPlugin = () =>
  definePlugin({
    id: "tau-native-annotation-text",
    token: NATIVE_ANNOTATION_TEXT,
    scope: "document",
    create: ctx => ({
      api: { readText: markup => readNativeMarkupText(markup, ctx.doc.page(markup.page).text) },
    }),
  });
