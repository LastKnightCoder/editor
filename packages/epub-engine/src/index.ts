import "../vendor/foliate/view.js";
import * as CFI from "../vendor/foliate/epubcfi.js";
import type { EbookBook, EbookFootnoteContent, FoliateViewElement } from "./types";

export * from "./types";
export * from "./overlayerDrawers";
export * from "./themeCss";
export * from "./quoteAnchor";
export * from "./contentSecurity";
export * from "./txtCore";
export * from "./txtBook";
export * from "./txtAnchors";
export { isMobiBytes, isMobiDrmError, isMobiDrmProtected } from "./mobiCore";

export const compareCfi = (a: string, b: string): number => {
  try {
    return CFI.compare(a, b);
  } catch {
    return a.localeCompare(b);
  }
};

export const isValidCfi = (value: string): boolean => {
  try {
    return CFI.isCFI.test(value);
  } catch {
    return false;
  }
};

export function createFoliateViewElement(): FoliateViewElement {
  return document.createElement("foliate-view") as unknown as FoliateViewElement;
}

const REF_TYPES = new Set(["biblioref", "glossref", "noteref"]);
const REF_ROLES = new Set(["doc-biblioref", "doc-glossref", "doc-noteref"]);

function getEpubTypes(el: Element | null): string[] {
  if (!el) return [];
  const ns = el.getAttributeNS?.("http://www.idpf.org/2007/ops", "type") ?? "";
  const attr = el.getAttribute?.("epub:type") ?? "";
  return `${ns} ${attr}`
    .split(/\s+/)
    .map(token => token.trim())
    .filter(Boolean);
}

export function isLikelyFootnoteAnchor(anchor: HTMLAnchorElement): boolean {
  const types = getEpubTypes(anchor);
  const roles = (anchor.getAttribute("role") ?? "").split(/\s+/).filter(Boolean);
  if (types.some(t => REF_TYPES.has(t)) || roles.some(r => REF_ROLES.has(r))) return true;
  if (types.includes("backlink") || roles.includes("doc-backlink")) return false;
  if (anchor.closest("sup") || anchor.querySelector("sup")) return true;
  const label = (anchor.textContent ?? "").trim();
  return /^(\[\d+\]|\(\d+\)|\d+|[†‡*§¶])$/.test(label);
}

/** Resolve an internal EPUB footnote href directly into clean text/HTML without mounting a second view. */
export async function resolveFootnotePreview(
  book: EbookBook | null | undefined,
  href: string,
  anchorLabel?: string
): Promise<EbookFootnoteContent | null> {
  if (!book?.resolveHref || !book.sections) return null;
  const resolved = await book.resolveHref(href);
  if (!resolved) return null;
  const section = book.sections[resolved.index];
  if (!section?.createDocument) return null;
  const doc = await section.createDocument();
  const target = resolved.anchor?.(doc);
  if (!target) return null;

  let container: Element | null = null;
  if (target instanceof Range) {
    const ancestor = target.commonAncestorContainer;
    container = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  } else if (target instanceof Element) {
    container = target.closest("aside, li, dd, .footnote, .note, p") ?? target;
  }
  if (!container) return null;

  const clone = container.cloneNode(true) as Element;
  clone.querySelectorAll("script, style, iframe").forEach(node => node.remove());
  const text = (clone.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return {
    href,
    title: anchorLabel ? `注释 ${anchorLabel}` : "脚注预读",
    html: clone.innerHTML,
    text,
  };
}
