import { randomUUID } from "node:crypto";
import type { BlockElement, InlineElement, ParagraphElement } from "@tau/editor/api";
import type { FormattedText } from "@tau/markdown/model";
import type { CheckListItemElement, ListItemElement } from "@tau/editor/extensions/list";
import { closestHighlight, isSafeImportedLink } from "../native-format";
import type { AppleNoteBody, AppleNoteRun } from "./protobuf";

type Inline = InlineElement | FormattedText;
export interface AppleAttachmentContent {
  inlines?: Inline[];
  blocks?: BlockElement[];
  tags?: string[];
}
export interface AppleBodyContext {
  checkpoint(): void;
  warn(code: string, message: string): void;
  resolveLink(url: string): string | undefined;
  attachment(
    info: NonNullable<AppleNoteRun["attachmentInfo"]>
  ): Promise<AppleAttachmentContent | undefined>;
}
const empty = (): FormattedText => ({ type: "formatted", text: "" });
const paragraph = (children: Inline[] = [empty()]): ParagraphElement => ({
  type: "paragraph",
  children,
});
const superscripts = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ",
  superscriptPlain = "0123456789+-=()ni";
const subscripts = "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎",
  subscriptPlain = "0123456789+-=()";

function script(text: string, baseline: number) {
  const glyphs = baseline > 0 ? superscripts : subscripts,
    plain = baseline > 0 ? superscriptPlain : subscriptPlain;
  return [...text].every(char => plain.includes(char))
    ? [...text].map(char => glyphs[plain.indexOf(char)]).join("")
    : `${baseline > 0 ? "^" : "_"}(${text})`;
}

export function appleNoteTitle(body: AppleNoteBody, stored: string): string {
  let start = 0;
  for (let end = 0; end <= body.noteText.length; end++) {
    if (
      end < body.noteText.length &&
      body.noteText.charCodeAt(end) !== 10 &&
      body.noteText.charCodeAt(end) !== 8233
    )
      continue;
    const title = body.noteText
      .slice(start, end)
      .replace(/\uFFFC/g, "")
      .replace(/\u2028/g, " ")
      .trim();
    if (title) return title.slice(0, 200).trimEnd();
    start = end + 1;
  }
  return stored || "未命名";
}

/** Convert UTF-16 source ranges directly into native bodies without interpreting source Markdown. */
export async function convertAppleNoteBody(body: AppleNoteBody, context: AppleBodyContext) {
  const text = body.noteText,
    ranges: { start: number; end: number; run: AppleNoteRun }[] = [],
    tags = new Set<string>();
  let offset = 0,
    lines = 1;
  for (let index = 0; index < text.length; index++)
    if ((text.charCodeAt(index) === 10 || text.charCodeAt(index) === 8233) && ++lines > 100_000)
      throw new Error("Apple Notes 单篇段落超过预算");
  for (const run of body.attributeRun) {
    const end = Math.min(text.length, offset + run.length);
    if (end > offset) ranges.push({ start: offset, end, run });
    offset += run.length;
  }
  if (offset !== text.length)
    context.warn("apple-note-ranges", "部分样式范围与正文长度不一致，剩余文字按原文保留");
  if (offset < text.length)
    ranges.push({ start: offset, end: text.length, run: { length: text.length - offset } });
  type List = Extract<BlockElement, { type: "bulleted-list" | "numbered-list" | "check-list" }>;
  const output: BlockElement[] = [],
    stack: { level: number; list: List; last?: ListItemElement | CheckListItemElement }[] = [];
  const append = (node: ParagraphElement, style: NonNullable<AppleNoteRun["paragraphStyle"]>) => {
    const type = style.styleType ?? -1;
    if (![100, 101, 102, 103].includes(type)) {
      stack.length = 0;
      let block: BlockElement =
        type >= 0 && type <= 2
          ? { type: "header", level: (type + 1) as 1 | 2 | 3, children: node.children }
          : node;
      if (type === 4) {
        const literal = (value: unknown): string => {
          if (!value || typeof value !== "object") return "";
          if (Array.isArray(value)) return value.map(literal).join("");
          return "text" in value
            ? String(value.text)
            : "children" in value
              ? literal(value.children)
              : "";
        };
        const code = literal(node.children);
        block = {
          type: "code-block",
          language: "text",
          uuid: randomUUID(),
          children: [{ type: "code-step", code, children: [empty()] }],
        };
      }
      if (style.blockquote) block = { type: "blockquote", children: [block] };
      if (style.alignment) context.warn("apple-note-alignment", "来源段落对齐方式已按正文布局保存");
      output.push(block);
      return;
    }
    const kind = type === 103 ? "check-list" : type === 102 ? "numbered-list" : "bulleted-list",
      level = Math.max(0, Math.min(20, style.indentAmount ?? 0));
    while (
      stack.length &&
      (stack[stack.length - 1].level > level ||
        (stack[stack.length - 1].level === level && stack[stack.length - 1].list.type !== kind))
    )
      stack.pop();
    let current = stack.at(-1);
    if (!current || current.level < level) {
      const list: List = { type: kind, children: [] };
      if (current?.last?.type === "list-item") current.last.children.push(list);
      else if (
        current?.last?.type === "check-list-item" &&
        list.type === "check-list" &&
        current.last.children.length === 1
      )
        current.last.children = [current.last.children[0], list];
      else {
        if (current) context.warn("apple-note-list-layout", "混合待办的额外层级已展开保存");
        output.push(list);
      }
      current = { level, list };
      stack.push(current);
    }
    if (current.list.type === "check-list") {
      const uuid = style.checklist?.uuid;
      const taskId = uuid?.length === 16 ? "apple-" + Buffer.from(uuid).toString("hex") : undefined;
      const item: CheckListItemElement = {
        type: "check-list-item",
        checked: style.checklist?.done === 1,
        ...(taskId ? { taskId } : {}),
        children: [node],
      };
      current.list.children.push(item);
      current.last = item;
    } else {
      const item: ListItemElement = { type: "list-item", children: [node] };
      current.list.children.push(item);
      current.last = item;
    }
  };
  const inline = (value: string, run: AppleNoteRun): Inline[] => {
    let source = value.replace(/\u2028/g, "\n");
    if (run.superscript) {
      source = script(source, run.superscript);
      context.warn("apple-note-baseline", "上下标已作为 Unicode 或可读括号文字保留");
    }
    const leaf: FormattedText = {
      type: "formatted",
      text: source,
      ...([1, 3].includes(run.fontWeight ?? 0) ? { bold: true } : {}),
      ...([2, 3].includes(run.fontWeight ?? 0) ? { italic: true } : {}),
      ...(run.underlined ? { underline: true } : {}),
      ...(run.strikethrough ? { strikethrough: true } : {}),
    };
    if (/Menlo|Courier|Mono/i.test(run.font?.fontName ?? "")) leaf.code = true;
    if (run.emphasisColor) {
      const color = ["", "#af52de", "#ff2d55", "#ff9500", "#00c7be", "#007aff"][run.emphasisColor];
      if (color) leaf.highlight = closestHighlight(color);
      context.warn("apple-note-highlight", "Apple Notes 高亮已映射到编辑器色板");
    }
    if (run.color && (run.color.alpha ?? 0) > 0) {
      const rgb = [run.color.red ?? 0, run.color.green ?? 0, run.color.blue ?? 0];
      if (rgb.every(Number.isFinite))
        leaf.color = closestHighlight(
          "#" +
            rgb
              .map(value =>
                Math.round(Math.max(0, Math.min(1, value)) * 255)
                  .toString(16)
                  .padStart(2, "0")
              )
              .join("")
        );
      context.warn("apple-note-color", "Apple Notes 文字颜色已映射到编辑器色板");
    }
    if (!run.link) return [leaf];
    const url = context.resolveLink(run.link) ?? run.link;
    if (!isSafeImportedLink(url)) {
      context.warn("apple-note-unsafe-link", "不安全的来源链接已保留文字");
      return [leaf];
    }
    if (/^applenotes:/i.test(url))
      context.warn("apple-note-link", "部分 Apple Notes 链接未找到所选来源中的目标，已保留原链接");
    return [{ type: "link", url, children: [leaf] }];
  };
  let start = 0,
    rangeIndex = 0;
  for (let end = 0; end <= text.length; end++) {
    if (end < text.length && text.charCodeAt(end) !== 10 && text.charCodeAt(end) !== 8233) continue;
    context.checkpoint();
    while (rangeIndex < ranges.length && ranges[rangeIndex].end <= start) rangeIndex++;
    let children: Inline[] = [],
      style =
        ranges[rangeIndex]?.start <= start ? ranges[rangeIndex]?.run.paragraphStyle : undefined;
    const flush = () => {
      if (children.length) {
        append(paragraph(children), style ?? {});
        children = [];
      }
    };
    for (let index = rangeIndex; index < ranges.length && ranges[index].start < end; index++) {
      const range = ranges[index],
        from = Math.max(start, range.start),
        to = Math.min(end, range.end);
      style ??= range.run.paragraphStyle;
      let cursor = from;
      for (let at = from; at < to; at++) {
        if (text.charCodeAt(at) !== 65532) continue;
        if (at > cursor) children.push(...inline(text.slice(cursor, at), range.run));
        cursor = at + 1;
        const content = range.run.attachmentInfo
          ? await context.attachment(range.run.attachmentInfo)
          : undefined;
        if (!content) {
          children.push({ type: "formatted", text: "[未提供的嵌入对象]" });
          context.warn("apple-note-attachment", "部分嵌入对象缺少来源数据，已保留位置和标记");
        } else {
          if (content.blocks?.length) {
            flush();
            stack.length = 0;
            output.push(...content.blocks);
          }
          if (content.inlines) children.push(...content.inlines);
          for (const tag of content.tags ?? []) tags.add(tag);
        }
      }
      if (cursor < to) children.push(...inline(text.slice(cursor, to), range.run));
    }
    if (children.length) flush();
    else if (start === end) append(paragraph(), style ?? {});
    start = end + 1;
  }
  return { content: output.length ? output : [paragraph()], tags: [...tags] };
}
