import { Node, type Descendant } from "slate";
import { FormattedText, InlineElement } from "@tau/editor";
import { measurePerfPhase } from "./perf-trace";

export const getEditorText = (value: Descendant[], maxLength = 20): string =>
  measurePerfPhase("editor.preview", () => previewText(value, maxLength), value.length);

function previewText(value: Descendant[], maxLength: number): string {
  if (value.length === 0) {
    return "";
  }

  const parts: string[] = [];
  const bounded = Number.isFinite(maxLength) && maxLength >= 0;
  const limit = bounded ? Math.trunc(maxLength) : Infinity;
  let length = 0;
  let found = false;
  const traverse = (node: Descendant): boolean => {
    if (node.type === "formatted" || node.type === "vl-citation") {
      found = true;
      const value =
        node.type === "vl-citation"
          ? `[${node.label || node.resourceName || `#${node.resourceId}`}]`
          : node.text;
      const text = bounded ? value.slice(0, limit - length) : value;
      parts.push(text);
      length += text.length;
      return bounded && length >= limit;
    }
    if (node.children && node.children.length > 0) {
      for (const child of node.children) if (traverse(child)) return true;
    }
    return false;
  };
  for (const node of value) if (traverse(node)) break;
  if (!found) {
    return "空卡片";
  }

  return parts.join("").slice(0, maxLength);
}

export const getInlineElementText = (element: InlineElement | FormattedText): string => {
  if ("html" in element && typeof element.html === "string") return element.html;
  switch (element.type) {
    case "formatted":
      return element.text;
    case "inline-math":
      return element.tex;
    case "link":
    case "content-link":
    case "comment":
    case "underline":
    case "styled-text":
    case "kbd":
      return Node.string(element);
    case "vl-citation":
      return `[${element.label || element.resourceName || `#${element.resourceId}`}]`;
    case "inline-image":
      return element.alt || "[Image]";
    default:
      // const _exhaustiveCheck: never = element;
      // console.log(_exhaustiveCheck);
      return "";
  }
};
