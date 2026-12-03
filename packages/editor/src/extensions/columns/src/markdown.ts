import type { Descendant } from "slate";
import { serializeContainerDirective, type MarkdownCodec } from "@tau/markdown";

import { normalizeColumnWeight, roundColumnWeight, type ColumnsElement } from "./types.ts";

function parseWeightAttr(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  const rounded = roundColumnWeight(parsed);
  return Math.abs(rounded - 1) <= 0.01 ? undefined : rounded;
}

function formatWeight(weight: number): string {
  const rounded = roundColumnWeight(weight);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "");
}

function shouldEmitWeight(element: { weight?: unknown }, parentElement?: unknown): boolean {
  const parent = parentElement as ColumnsElement | undefined;
  if (parent?.type === "columns" && Array.isArray(parent.children) && parent.children.length > 0) {
    const first = normalizeColumnWeight(parent.children[0]?.weight);
    const allEqual = parent.children.every(
      col => Math.abs(normalizeColumnWeight(col.weight) - first) <= 0.01
    );
    if (allEqual) return false;
    return true;
  }
  const w = normalizeColumnWeight(element.weight);
  return Math.abs(w - 1) > 0.01;
}

function serializeColumn(
  element: { weight?: unknown },
  childrenStr: string,
  parentElement?: unknown
) {
  const attr = shouldEmitWeight(element, parentElement)
    ? `{weight=${formatWeight(normalizeColumnWeight(element.weight))}}`
    : "";
  return serializeContainerDirective("column" + attr, childrenStr);
}

function serializeColumns(childrenStr: string) {
  return serializeContainerDirective("columns", childrenStr, 4);
}

export const columnsCodec: MarkdownCodec = {
  type: "columns",
  childSeparator: "\n",
  containerDirectives: {
    columns: () =>
      ({
        type: "columns",
        children: [],
      }) as Descendant,
  },
  serializer: {
    isBlock: true,
    toMarkdown: (_element, childrenStr) => serializeColumns(childrenStr),
    toMarkdownStructured: (_element, childrenStr) => ({
      output: serializeColumns(childrenStr),
      childrenStart: { line: 1, ch: 0 },
    }),
  },
};

export const columnCodec: MarkdownCodec = {
  type: "column",
  containerDirectives: {
    column: node => {
      const weight = parseWeightAttr(node.attributes?.weight);
      return {
        type: "column",
        ...(weight !== undefined ? { weight } : {}),
        children: node.children?.length
          ? []
          : [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }],
      } as Descendant;
    },
  },
  serializer: {
    isBlock: true,
    toMarkdown: (element, childrenStr, parentElement) =>
      serializeColumn(element, childrenStr, parentElement),
    toMarkdownStructured: (element, childrenStr, parentElement) => ({
      output: serializeColumn(element, childrenStr, parentElement),
      childrenStart: { line: 1, ch: 0 },
    }),
  },
};

export const columnsMarkdownCodecs: readonly MarkdownCodec[] = [columnsCodec, columnCodec];
