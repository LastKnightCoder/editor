import type { Descendant } from "slate";
import { serializeContainerDirective, type MarkdownCodec } from "@tau/markdown";
import type { CalloutType } from "./variants.ts";

const DEFAULT_TITLE: Record<CalloutType, string> = {
  tip: "技巧",
  info: "信息",
  warning: "警告",
  danger: "危险",
  note: "注意",
};

const CALLOUT_TYPES: readonly CalloutType[] = ["note", "tip", "warning", "info", "danger"];

const serialize: NonNullable<MarkdownCodec["serializer"]>["toMarkdown"] = (
  element,
  childrenStr
) => {
  const title = element.title
    ? ` title="${element.title}"`
    : ` title=${DEFAULT_TITLE[element.calloutType as CalloutType]}`;
  const type = element.calloutType || "note";
  return serializeContainerDirective(`${type}{${title}}`, childrenStr);
};

export const calloutCodec: MarkdownCodec = {
  type: "callout",
  directives: Object.fromEntries(
    CALLOUT_TYPES.map(calloutType => [
      calloutType,
      (attributes: Record<string, string | undefined>) =>
        ({
          type: "callout",
          title: attributes.title || "",
          calloutType,
          children: [],
        }) as Descendant,
    ])
  ),
  serializer: {
    isBlock: true,
    toMarkdown: serialize,
    toMarkdownStructured: (element, childrenStr, parent) => ({
      output: serialize(element, childrenStr, parent),
      childrenStart: { line: 1, ch: 0 },
    }),
  },
};
