import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { importResourceUrl, type ImportDiagnostic, type ImportResource } from "@tau/content-import";
import type { BlockElement, InlineElement, ParagraphElement } from "@tau/editor/api";
import type { FormattedText } from "@tau/markdown/model";
import type { CheckListItemElement, ListItemElement } from "@tau/editor/extensions/list";
import { closestHighlight, isSafeImportedLink } from "../native-format";
import type { TableCellElement } from "@tau/editor/extensions/table";
import type { NativeImportContext } from "../types";
import type {
  Element,
  Image,
  EmbeddedFile,
  Page,
  TextRun,
  ListInfo,
  Tag,
} from "./vendor/semantic/content";
import { byteChunks, type ByteData } from "./vendor/onestore/byte-data";
import { strokesToSvg, type SvgStroke } from "./vendor/ink-svg";

type Inline = InlineElement | FormattedText;
type ListKind = "bulleted-list" | "numbered-list" | "check-list";
type ListNode = Extract<BlockElement, { type: ListKind }>;
type ListItem = ListItemElement | CheckListItemElement;

const empty = (): FormattedText => ({ type: "formatted", text: "" });
const paragraph = (children: Inline[] = [empty()]): ParagraphElement => ({
  type: "paragraph",
  children,
});
const superscripts = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ",
  superscriptPlain = "0123456789+-=()ni";
const subscripts = "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎",
  subscriptPlain = "0123456789+-=()";
function tex(text: string): string {
  for (const [glyphs, plain, marker] of [
    [superscripts, superscriptPlain, "^"],
    [subscripts, subscriptPlain, "_"],
  ])
    text = text.replace(
      new RegExp(`[${glyphs}]+`, "g"),
      run => `${marker}{${[...run].map(char => plain[glyphs.indexOf(char)]).join("")}}`
    );
  return text
    .normalize("NFKC")
    .replace(/[\u2061-\u2064]/g, "")
    .trim();
}
export async function convertOneNotePage(
  page: Page,
  sourceId: string,
  context: NativeImportContext,
  resolveLink: (url: string) => string | undefined
) {
  const resources: ImportResource[] = [],
    diagnostics: ImportDiagnostic[] = [],
    warned = new Set<string>(),
    tags = new Set<string>();
  const ink: SvgStroke[] = [],
    recognition: string[] = [];
  let imageIndex = 0;
  const warn = (code: string, message: string) => {
    if (!warned.has(code)) diagnostics.push({ sourceId, code, severity: "warning", message });
    warned.add(code);
  };
  const runs = (source: readonly TextRun[]): Inline[] =>
    source.flatMap(run => {
      let children: Inline[];
      if (run.math) children = [{ type: "inline-math", tex: tex(run.text), children: [empty()] }];
      else {
        let text = run.text;
        if (run.superscript || run.subscript) {
          const glyphs = run.superscript ? superscripts : subscripts,
            plain = run.superscript ? superscriptPlain : subscriptPlain;
          text = [...text].every(char => plain.includes(char))
            ? [...text].map(char => glyphs[plain.indexOf(char)]).join("")
            : `${run.superscript ? "^" : "_"}(${text})`;
          warn("onenote-script", "上下标已作为 Unicode 或可读括号文字保留");
        }
        children = [
          {
            type: "formatted",
            text,
            ...(run.bold ? { bold: true } : {}),
            ...(run.italic ? { italic: true } : {}),
            ...(run.underline ? { underline: true } : {}),
            ...(run.strikethrough ? { strikethrough: true } : {}),
            ...(run.highlight ? { highlight: closestHighlight(run.highlight) } : {}),
          },
        ];
        if (run.highlight) warn("onenote-highlight", "OneNote 高亮色已映射到编辑器色板");
      }
      if (!run.hyperlinkUrl) return children;
      const url = resolveLink(run.hyperlinkUrl) ?? run.hyperlinkUrl;
      if (!isSafeImportedLink(url)) {
        warn("onenote-link", "不安全的链接已保留文字");
        return children;
      }
      if (/^onenote:/i.test(url))
        warn("onenote-link", "部分 OneNote 引用不在所选来源中或标题不唯一，已保留原链接");
      return [{ type: "link", url, children }];
    });
  const save = async (data: ByteData, name: string): Promise<string> => {
    context.checkpoint();
    const extension = name.match(/\.[a-z0-9]{1,12}$/i)?.[0] ?? ".bin",
      target = join(context.outputDirectory, randomUUID() + extension);
    const chunks = function* () {
      for (const chunk of byteChunks(data)) {
        context.checkpoint();
        yield chunk;
      }
    };
    await pipeline(Readable.from(chunks()), createWriteStream(target, { flags: "wx" }));
    context.checkpoint();
    const resource = await context.stage(target, name);
    resources.push(resource);
    return importResourceUrl(resource.path);
  };
  const media = async (element: Image | EmbeddedFile): Promise<BlockElement[]> => {
    const extension =
      element.extension?.replace(/^\./, "") || element.fileName?.match(/\.([a-z0-9]{1,12})$/i)?.[1];
    let name =
      element.fileName?.split(/[\\/]/).pop() ||
      `${page.title || "OneNote"}${element.kind === "image" ? ` image ${++imageIndex}` : " attachment"}`;
    if (extension && !/\.[a-z0-9]{1,12}$/i.test(name)) name += "." + extension;
    if (!element.data?.length) {
      warn("onenote-resource", "部分附件未包含数据，已保留名称");
      return [paragraph([{ type: "formatted", text: name }])];
    }
    const url = await save(element.data, name);
    return element.kind === "image"
      ? [{ type: "image", url, alt: name, children: [empty()] }]
      : [
          {
            type: "file-attachment",
            filePath: url,
            fileName: name,
            isLocal: true,
            uuid: randomUUID(),
            children: [empty()],
          },
        ];
  };
  const inlineBlocks = (blocks: readonly BlockElement[]): Inline[] => {
    const output: Inline[] = [];
    for (const block of blocks) {
      if (output.length) output.push({ type: "formatted", text: "\n" });
      if (block.type === "paragraph" || block.type === "header") output.push(...block.children);
      else if (block.type === "image")
        output.push({ ...block, type: "inline-image", uuid: randomUUID(), children: [empty()] });
      else if (block.type === "block-math")
        output.push({ type: "inline-math", tex: block.tex, children: [empty()] });
      else if (block.type === "file-attachment") {
        output.push({ type: "formatted", text: block.fileName });
        extras.push(block);
        warn("onenote-table-file", "表格中的附件已接续保存在表格之后");
      } else if ("children" in block) {
        warn("onenote-table-layout", "表格内的列表或嵌套布局已保留为可读文字");
        const text = (value: unknown): string =>
          !value || typeof value !== "object"
            ? ""
            : Array.isArray(value)
              ? value.map(text).join("\n")
              : "text" in value
                ? String(value.text)
                : "children" in value
                  ? text(value.children)
                  : "";
        output.push({
          type: "formatted",
          text:
            block.type === "check-list"
              ? block.children
                  .map(item => `${item.checked ? "☑" : "☐"} ${text(item.children)}`)
                  .join("\n")
              : text(block),
        });
      }
    }
    return output.length ? output : [empty()];
  };
  const extras: BlockElement[] = [];
  async function elements(source: readonly Element[]): Promise<BlockElement[]> {
    const output: BlockElement[] = [],
      stack: { level: number; kind: ListKind; list: ListNode; last?: ListItem }[] = [];
    const append = (node: BlockElement, list: ListInfo | undefined, task: Tag | undefined) => {
      if (!list && !task) {
        stack.length = 0;
        output.push(node);
        return;
      }
      const kind: ListKind = task
          ? "check-list"
          : list?.ordered
            ? "numbered-list"
            : "bulleted-list",
        level = list?.level ?? 0;
      while (
        stack.length &&
        (stack[stack.length - 1].level > level ||
          (stack[stack.length - 1].level === level && stack[stack.length - 1].kind !== kind))
      )
        stack.pop();
      let current = stack.at(-1);
      if (!current || current.level < level) {
        const nested: ListNode =
          kind === "check-list" ? { type: kind, children: [] } : { type: kind, children: [] };
        if (current?.last && current.last.type === "list-item") current.last.children.push(nested);
        else if (
          current?.last?.type === "check-list-item" &&
          nested.type === "check-list" &&
          current.last.children.length === 1
        )
          current.last.children = [current.last.children[0], nested];
        else {
          if (current) warn("onenote-list-layout", "混合列表的额外层级已展开保存");
          output.push(nested);
        }
        current = { level, kind, list: nested };
        stack.push(current);
      }
      if (current.list.type === "check-list") {
        const item: CheckListItemElement = {
          type: "check-list-item",
          checked: task?.completed === true,
          children: [node.type === "paragraph" ? node : paragraph(inlineBlocks([node]))],
        };
        current.list.children.push(item);
        current.last = item;
      } else {
        const item: ListItemElement = { type: "list-item", children: [node] };
        current.list.children.push(item);
        current.last = item;
      }
    };
    for (const element of source) {
      context.checkpoint();
      if (element.kind === "outline") {
        stack.length = 0;
        output.push(...(await elements(element.children)));
      } else if (element.kind === "paragraph") {
        for (const tag of element.tags ?? []) if (tag.label) tags.add(tag.label);
        const children = runs(element.runs),
          heading = element.styleId?.match(/^h([1-6])$/i)?.[1];
        let node: BlockElement = heading
          ? {
              type: "header",
              level: Number(heading) as 1 | 2 | 3 | 4 | 5 | 6,
              children: children.length ? children : [empty()],
            }
          : paragraph(children.length ? children : [empty()]);
        const task = element.tags?.find(tag => tag.checkable),
          callout = element.tags?.find(
            tag => !tag.checkable && [13, 15, 17, 21, 111].includes(tag.shape ?? -1)
          );
        if (callout && !element.list && !task)
          node = {
            type: "callout",
            calloutType: callout.shape === 17 ? "danger" : callout.shape === 21 ? "tip" : "info",
            title: callout.label || "",
            children: [node],
          };
        append(node, element.list, task);
        if (element.children.length) {
          const nested = await elements(element.children),
            parent = stack.at(-1)?.last;
          if (parent?.type === "list-item") parent.children.push(...nested);
          else if (
            parent?.type === "check-list-item" &&
            parent.children.length === 1 &&
            nested.length === 1 &&
            nested[0].type === "check-list"
          )
            parent.children = [parent.children[0], nested[0]];
          else {
            if (parent) warn("onenote-list-layout", "待办内的复杂块已接续保存在待办之后");
            output.push(...nested);
          }
        }
      } else if (element.kind === "table") {
        stack.length = 0;
        const rows = [];
        for (const row of element.rows) {
          const cells: TableCellElement[] = [];
          for (const cell of row.cells)
            cells.push({
              type: "table-cell",
              children: inlineBlocks(await elements(cell.children)),
            });
          if (cells.length) rows.push({ type: "table-row" as const, children: cells });
        }
        if (rows.length) output.push({ type: "table", children: rows });
      } else if (element.kind === "image" || element.kind === "embedded-file") {
        stack.length = 0;
        output.push(...(await media(element)));
      } else if (element.kind === "ink") {
        stack.length = 0;
        ink.push(
          ...element.strokes.map(stroke => ({
            ...stroke,
            points: stroke.points.map(point => ({ x: point.x * 48, y: point.y * 48 })),
            width: Math.max(1, stroke.width * 48),
          }))
        );
        if (element.recognizedText && recognition.at(-1) !== element.recognizedText)
          recognition.push(element.recognizedText);
      }
    }
    return output;
  }
  const content = await elements([...page.outlines, ...page.directContent]);
  const svg = strokesToSvg(ink);
  if (svg)
    content.push({
      type: "image",
      url: await save(Buffer.from(svg), `${page.title || "OneNote"} - Ink.svg`),
      alt: "手写笔迹",
      children: [empty()],
    });
  if (recognition.length)
    content.push(paragraph([{ type: "formatted", text: recognition.join(" ") }]));
  content.push(...extras);
  return {
    content: content.length ? content : [paragraph()],
    tags: [...tags],
    resources,
    diagnostics,
  };
}
