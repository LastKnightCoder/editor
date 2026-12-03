import type { Descendant } from "slate";
import { serializeContainerDirective, type MarkdownCodec } from "@tau/markdown";

const serialize: NonNullable<MarkdownCodec["serializer"]>["toMarkdown"] = (
  element,
  childrenStr
) => {
  const attributes: string[] = [];
  if (element.title) {
    attributes.push(`title="${element.title}"`);
  }
  if (element.open) {
    attributes.push(`open=true`);
  }
  const attributeStr = attributes.length > 0 ? attributes.join(" ") : "";
  return serializeContainerDirective(`detail{${attributeStr}}`, childrenStr);
};

export const detailCodec: MarkdownCodec = {
  type: "detail",
  directives: {
    detail: attributes =>
      ({
        type: "detail",
        title: attributes.title || "DETAIL",
        open: attributes.open === "true",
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
