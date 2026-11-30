import { assertMarkupBudget } from "./markup-budget";
import type { BlockElement, InlineElement } from "@tau/editor/api";
import type { FormattedText } from "@tau/markdown/model";
import type { Descendant } from "slate";
import { importDocumentUrl, type ImportDiagnostic } from "@tau/content-import";

const namespace = "http://beatniksoftware.com/tomboy";
export function parseTomboy(xml: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("不支持包含实体声明的 Tomboy XML");
  assertMarkupBudget(xml);
  const document = new DOMParser().parseFromString(xml, "application/xml");
  const root = document.documentElement;
  if (
    document.querySelector("parsererror") ||
    root.localName !== "note" ||
    root.namespaceURI !== namespace
  )
    throw new Error("不是有效的 Tomboy/Gnote 笔记");
  const value = (name: string) =>
    [...root.children].find(child => child.localName === name)?.textContent ?? "";
  const title = value("title");
  if (!title.trim()) throw new Error("Tomboy 笔记缺少标题");
  const content = root.getElementsByTagNameNS(namespace, "note-content")[0];
  if (!content) throw new Error("Tomboy 笔记缺少正文");
  const tags = [...root.getElementsByTagNameNS(namespace, "tag")].map(tag => tag.textContent ?? "");
  const date = (name: string) => {
    const time = Date.parse(value(name).replace(",", "."));
    return Number.isFinite(time) ? time : undefined;
  };
  return {
    title,
    content,
    tags,
    createdAt: date("create-date"),
    updatedAt: date("last-change-date"),
    version: root.getAttribute("version") ?? "",
  };
}

type Marks = Pick<
  FormattedText,
  "bold" | "italic" | "strikethrough" | "code" | "highlight" | "underline"
>;
type Token =
  | { node: InlineElement | FormattedText; level?: 2 | 3 }
  | { newline: true }
  | { list: Element };

export function convertTomboy(
  parsed: ReturnType<typeof parseTomboy>,
  sourceId: string,
  resolve: (name: string) => string | null
) {
  const diagnostics: ImportDiagnostic[] = [],
    warnings = new Set<string>();
  const warn = (code: string, message: string) => {
    if (!warnings.has(`${code}:${message}`))
      diagnostics.push({ sourceId, code, severity: "warning", message });
    warnings.add(`${code}:${message}`);
  };
  function* tokens(node: Node, marks: Marks = {}, level?: 2 | 3, depth = 0): Generator<Token> {
    if (depth > 128) throw new Error("Tomboy 正文嵌套过深");
    if (node.nodeType === 3) {
      const lines = (node.textContent ?? "").replace(/\r\n?/g, "\n").split("\n");
      for (const [index, text] of lines.entries()) {
        if (index) yield { newline: true };
        if (text) yield { node: { type: "formatted", text, ...marks }, level };
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element,
      name = element.localName;
    if (name === "list") {
      yield { list: element };
      return;
    }
    if (element.namespaceURI === `${namespace}/size`) {
      if (name === "huge") level = 2;
      else if (name === "large") level = 3;
      else if (name === "small")
        warn("tomboy-size", "Tomboy 小字号按正文字号显示，文字和格式已保留");
    } else if (
      ["bold", "italic", "strikethrough", "monospace", "highlight", "underline"].includes(name)
    ) {
      marks = {
        ...marks,
        [name === "monospace" ? "code" : name]: name === "highlight" ? "yellow" : true,
      };
    } else if (element.namespaceURI === `${namespace}/link`) {
      const label = element.textContent ?? "";
      let url: string | undefined;
      if (name === "internal") {
        const target = resolve(label);
        if (target) url = importDocumentUrl(target);
        else warn("tomboy-link", `未找到或无法区分内部笔记：${label}`);
      } else if (name === "url" && !/^\s*(javascript|vbscript):/i.test(label)) url = label;
      const children: (InlineElement | FormattedText)[] = [];
      for (const child of element.childNodes)
        for (const token of tokens(child, marks, undefined, depth + 1)) {
          if ("node" in token) children.push(token.node);
          else if ("newline" in token) children.push({ type: "formatted", text: "\n", ...marks });
        }
      yield {
        node: url ? { type: "link", url, children } : { type: "formatted", text: label, ...marks },
        level,
      };
      return;
    } else if (!["note-content", "list-item"].includes(name))
      warn("tomboy-element", `未识别的 Tomboy 元素已保留文字：${element.tagName}`);
    for (const child of element.childNodes) yield* tokens(child, marks, level, depth + 1);
  }
  const plainText = (node: Descendant): string =>
    "text" in node ? node.text : "children" in node ? node.children.map(plainText).join("") : "";
  function blocks(element: Element, depth = 0): BlockElement[] {
    if (depth > 128) throw new Error("Tomboy 列表嵌套过深");
    const output: BlockElement[] = [];
    let line: (InlineElement | FormattedText)[] = [],
      heading: 2 | 3 | undefined;
    const flush = () => {
      const children = line.length ? line : [{ type: "formatted" as const, text: "" }];
      output.push(
        heading ? { type: "header", level: heading, children } : { type: "paragraph", children }
      );
      line = [];
      heading = undefined;
    };
    for (const child of element.childNodes)
      for (const token of tokens(child)) {
        if ("newline" in token) flush();
        else if ("list" in token) {
          if (line.length) flush();
          const children = [...token.list.children]
            .filter(item => item.localName === "list-item")
            .map(item => {
              const content = blocks(item, depth + 1);
              while (
                content.length > 1 &&
                !plainText(content.at(-1)!) &&
                content.at(-1)?.type === "paragraph"
              )
                content.pop();
              if (!content.length || content[0].type !== "paragraph")
                content.unshift({ type: "paragraph", children: [{ type: "formatted", text: "" }] });
              return { type: "list-item" as const, children: content };
            });
          output.push({ type: "bulleted-list", children });
        } else {
          line.push(token.node);
          heading ??= token.level;
        }
      }
    if (line.length || !output.length) flush();
    return output;
  }
  const content = blocks(parsed.content);
  if (content[0]?.type === "paragraph" && plainText(content[0]).trim() === parsed.title.trim())
    content.shift();
  if (!content.length)
    content.push({ type: "paragraph", children: [{ type: "formatted", text: "" }] });
  return { content, diagnostics };
}
