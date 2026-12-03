import type { Descendant } from "slate";
import { serializeContainerDirective, type MarkdownCodec } from "@tau/markdown";
import type { Color } from "./variants.ts";

const serialize: NonNullable<MarkdownCodec["serializer"]>["toMarkdown"] = (element, childrenStr) =>
  serializeContainerDirective(`highlight-block{color=${element.color || "default"}}`, childrenStr);

export const highlightBlockCodec: MarkdownCodec = {
  type: "highlight-block",
  directives: {
    "highlight-block": attributes =>
      ({
        type: "highlight-block",
        color: (attributes.color || "red") as Color,
        children: [],
      }) as Descendant,
  },
  serializer: {
    isBlock: true,
    toMarkdown: serialize,
    toMarkdownStructured: (element, childrenStr, parent) => ({
      output: serialize(element, childrenStr, parent),
      childrenStart: { line: 1, ch: 0 },
    }),
  },
};
