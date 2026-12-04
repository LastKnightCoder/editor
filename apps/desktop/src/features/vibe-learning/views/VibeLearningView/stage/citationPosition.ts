import { visit } from "unist-util-visit";
import type { VLCitationTarget } from "@/utils/vlCitation";

type SourceNode = {
  type: string;
  children?: SourceNode[];
  position?: {
    start: { line: number; column: number; offset?: number };
    end: { line: number; column: number; offset?: number };
  };
  data?: { hProperties?: Record<string, unknown> };
};

export function remarkCitationPosition() {
  return (tree: SourceNode) => {
    visit(tree, (node: SourceNode) => {
      if (
        !["paragraph", "heading", "listItem", "blockquote", "code", "tableRow"].includes(node.type)
      )
        return;
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      node.data ??= {};
      node.data.hProperties = {
        ...node.data.hProperties,
        "data-vl-source-start": start,
        "data-vl-source-end": end,
      };
    });
  };
}

export function citationSourceOffset(source: string, target: VLCitationTarget): number | undefined {
  if (target.startOffset !== undefined) return target.startOffset;
  if (!target.startLine || target.startLine < 1) return undefined;
  let offset = 0;
  for (let line = 1; line < target.startLine; line += 1) {
    const end = source.indexOf("\n", offset);
    if (end < 0) return undefined;
    offset = end + 1;
  }
  return offset;
}

export function findCitationBlock(
  container: HTMLElement,
  offset: number | undefined,
  preview?: string
): HTMLElement | null {
  const blocks = Array.from(container.querySelectorAll<HTMLElement>("[data-vl-source-start]"));
  if (offset !== undefined) {
    let best: HTMLElement | null = null;
    let distance = Infinity;
    let size = Infinity;
    for (const block of blocks) {
      const base = Number(
        block.closest<HTMLElement>("[data-vl-chunk-offset]")?.dataset.vlChunkOffset ?? 0
      );
      const start = base + Number(block.dataset.vlSourceStart);
      const end = base + Number(block.dataset.vlSourceEnd);
      const gap = offset < start ? start - offset : offset >= end ? offset - end + 1 : 0;
      if (gap < distance || (gap === distance && end - start < size)) {
        best = block;
        distance = gap;
        size = end - start;
      }
    }
    return best;
  }
  const normalize = (text: string) =>
    text
      .replace(/[`*_~>#[\]()]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const anchor = normalize(preview ?? "");
  if (anchor.length < 4) return null;
  const exact = blocks.filter(block => normalize(block.textContent ?? "").includes(anchor));
  return exact.length === 1 ? exact[0] : null;
}
