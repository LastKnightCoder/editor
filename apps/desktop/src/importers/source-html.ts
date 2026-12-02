import type { BlockElement, InlineElement } from "@tau/editor/api";
import type { Descendant } from "slate";
import { importFromMarkdown } from "@/utils/markdown";
import { htmlBody } from "./plain";

function normalizeFormatting(document: Document): Map<string, string> {
  for (const element of document.querySelectorAll<HTMLElement>("[style]")) {
    if (element.closest("pre,code,math,.katex")) {
      element.removeAttribute("style");
      continue;
    }
    const style = element.style;
    const wrappers = [
      [style.fontWeight === "bold" || Number(style.fontWeight) >= 600, "strong"],
      [style.fontStyle === "italic" || style.fontStyle === "oblique", "em"],
      [style.textDecoration.includes("line-through"), "del"],
      [style.textDecoration.includes("underline"), "u"],
    ] as const;
    for (const [enabled, tag] of wrappers)
      if (enabled) {
        const wrapper = document.createElement(tag);
        wrapper.append(...element.childNodes);
        element.append(wrapper);
      }
    element.removeAttribute("style");
  }
  const markers = new Map<string, string>();
  for (const element of document.querySelectorAll("u")) {
    if (element.closest("pre,code,math,.katex")) {
      element.replaceWith(...element.childNodes);
      continue;
    }
    if (element.parentElement?.closest("u")) continue;
    const id = crypto.randomUUID().replaceAll("-", "");
    const start = `TAUIMPORT${id}START`,
      end = `TAUIMPORT${id}END`;
    element.prepend(start);
    element.append(end);
    element.replaceWith(...element.childNodes);
    markers.set(start, ":underline[");
    markers.set(end, "]");
  }
  return markers;
}

export function createSourceHtmlConverter() {
  const literalColon = "\uE000",
    literalDollar = "\uE001",
    escape = "\uE002";
  const protect = (text: string) =>
    text
      .replaceAll(escape, escape + "2")
      .replaceAll(literalColon, escape + "0")
      .replaceAll(literalDollar, escape + "1");
  const decode = (text: string) =>
    text
      .replaceAll(literalColon, ":")
      .replaceAll(literalDollar, "$")
      .replaceAll(escape + "0", literalColon)
      .replaceAll(escape + "1", literalDollar)
      .replaceAll(escape + "2", escape);
  const textFields = new Set(["text", "code", "tex"]);
  const protectNodes = <T>(content: T): T => {
    const copy = structuredClone(content);
    const walk = (value: unknown): void => {
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        if (typeof child === "string" && textFields.has(key))
          (value as Record<string, unknown>)[key] = protect(child);
        else if (typeof child === "object") walk(child);
      }
    };
    walk(copy);
    return copy;
  };
  const replacements = new Map<string, string>();
  const blocks = new Map<string, readonly BlockElement[]>();
  const inlines = new Map<string, readonly InlineElement[]>();
  const marker = (markdown: string) => {
    const id = `TAUIMPORTSLOT${crypto.randomUUID().replaceAll("-", "")}`;
    replacements.set(id, markdown);
    return id;
  };
  const restore = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === "string" && textFields.has(key))
        (value as Record<string, unknown>)[key] = decode(child);
      else if (typeof child === "object") restore(child);
    }
  };
  const expandBlocks = (node: Descendant): { node: Descendant; block: boolean }[] => {
    if ("text" in node) {
      const output: { node: Descendant; block: boolean }[] = [];
      let after = 0;
      for (const match of node.text.matchAll(/TAUIMPORT(?:BLOCK|INLINE)[0-9a-f]{32}/g)) {
        const content = blocks.get(match[0]) ?? inlines.get(match[0]);
        if (!content) continue;
        if (match.index > after)
          output.push({
            node: { ...node, text: node.text.slice(after, match.index) },
            block: false,
          });
        output.push(
          ...structuredClone(content).map(node => ({ node, block: blocks.has(match[0]) }))
        );
        after = match.index + match[0].length;
      }
      if (after < node.text.length || !output.length)
        output.push({ node: { ...node, text: node.text.slice(after) }, block: false });
      return output;
    }
    if (!("children" in node)) return [{ node, block: false }];
    const children = node.children.flatMap(expandBlocks);
    if (
      (node.type === "paragraph" || node.type === "header") &&
      children.some(child => child.block)
    ) {
      const output: { node: Descendant; block: boolean }[] = [];
      let line: Descendant[] = [];
      const flush = () => {
        if (line.length) {
          output.push({ node: { ...node, children: line } as Descendant, block: false });
          line = [];
        }
      };
      for (const child of children) {
        if (child.block) {
          flush();
          output.push(child);
        } else line.push(child.node);
      }
      flush();
      return output;
    }
    return [
      {
        node: { ...node, children: children.map(child => child.node) } as Descendant,
        block: false,
      },
    ];
  };
  return {
    replaceInlines(node: Node, content: readonly InlineElement[]) {
      const id = `TAUIMPORTINLINE${crypto.randomUUID().replaceAll("-", "")}`;
      inlines.set(id, protectNodes(content));
      node.parentNode?.replaceChild(node.ownerDocument!.createTextNode(id), node);
    },
    replaceBlocks(node: Node, content: readonly BlockElement[]) {
      const id = `TAUIMPORTBLOCK${crypto.randomUUID().replaceAll("-", "")}`;
      blocks.set(id, protectNodes(content));
      const wrapper = node.ownerDocument!.createElement("div");
      wrapper.textContent = id;
      node.parentNode?.replaceChild(wrapper, node);
    },
    replace(node: Node, markdown: string) {
      node.parentNode?.replaceChild(node.ownerDocument!.createTextNode(marker(markdown)), node);
    },
    wrap(node: Node, open: string, close: string) {
      const parent = node.parentNode;
      if (!parent) return;
      parent.insertBefore(node.ownerDocument!.createTextNode(marker(open)), node);
      parent.insertBefore(node.ownerDocument!.createTextNode(marker(close)), node.nextSibling);
    },
    markdown(document: Document): string {
      // Source punctuation is restored after parsing, so directive examples stay literal.
      const walker = document.createTreeWalker(document.body, 4);
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        node.textContent = protect(node.textContent ?? "")
          .replaceAll(":", literalColon)
          .replaceAll("$", literalDollar);
      const formatting = normalizeFormatting(document);
      let markdown = htmlBody(document.body.innerHTML).markdown;
      const values = new Map([...formatting, ...replacements]);
      markdown = markdown.replace(
        /TAUIMPORT(?:SLOT[0-9a-f]{32}|[0-9a-f]{32}(?:START|END))/g,
        token => values.get(token) ?? token
      );
      return markdown;
    },
    parse(markdown: string): Descendant[] {
      const content = importFromMarkdown(markdown, ["yaml"]).flatMap(node =>
        expandBlocks(node).map(part => part.node)
      );
      restore(content);
      return content;
    },
  };
}
