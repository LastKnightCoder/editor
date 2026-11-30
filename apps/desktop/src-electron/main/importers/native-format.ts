import { INLINE_PALETTE } from "@tau/editor/extensions/text-formatting/palette";

export function isSafeImportedLink(url: string): boolean {
  let scheme = "";
  for (let index = 0; index < url.length; index++) {
    const code = url.charCodeAt(index);
    if (code <= 32 || code === 127) continue;
    if (url[index] === ":")
      return !["javascript", "vbscript", "data"].includes(scheme.toLowerCase());
    scheme += url[index];
    if (scheme.length > 10) return true;
  }
  return true;
}

export function closestHighlight(color: string) {
  const numeric = Number.parseInt(color.replace(/^#/, ""), 16);
  let best = INLINE_PALETTE[0],
    distance = Infinity;
  for (const entry of INLINE_PALETTE) {
    const ink = Number.parseInt(entry.light.slice(1), 16);
    const delta =
      ((ink >> 16) - (numeric >> 16)) ** 2 +
      (((ink >> 8) & 255) - ((numeric >> 8) & 255)) ** 2 +
      ((ink & 255) - (numeric & 255)) ** 2;
    if (delta < distance) {
      distance = delta;
      best = entry;
    }
  }
  return best?.id ?? "yellow";
}
