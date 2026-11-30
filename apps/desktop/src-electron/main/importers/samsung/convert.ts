import { randomUUID } from "node:crypto";
import type { BlockElement, InlineElement, ParagraphElement } from "@tau/editor/api";
import type { FormattedText } from "@tau/markdown/model";
import type { ListItemElement, CheckListItemElement } from "@tau/editor/extensions/list";
import { closestHighlight, isSafeImportedLink } from "../native-format";
import { rangePriorities } from "./ranges";
import { OBJECT_CHARACTER, ParagraphType, SpanType, type SamsungText } from "./vendor/parse";

type Inline = InlineElement | FormattedText;
const empty = (): FormattedText => ({ type: "formatted", text: "" });
const paragraph = (children: Inline[] = [empty()]): ParagraphElement => ({
  type: "paragraph",
  children,
});
const attributes = new Map<number, "bold" | "italic" | "underline" | "strikethrough">([
  [SpanType.Bold, "bold"],
  [SpanType.Italic, "italic"],
  [SpanType.Underline, "underline"],
  [SpanType.Strikethrough, "strikethrough"],
]);

/** Sweep range boundaries with last-record-wins priority, without a per-character link array. */
function styledRanges(source: SamsungText) {
  const sweep = rangePriorities(source.spans, source.text.length);
  const ranges: { start: number; end: number; marks: Partial<FormattedText>; url?: string }[] = [];
  for (let index = 0; index + 1 < sweep.boundaries.length; index++) {
    const start = sweep.boundaries[index],
      end = sweep.boundaries[index + 1],
      marks: Partial<FormattedText> = {};
    let url: string | undefined;
    for (const span of sweep.at(start)) {
      const attribute = attributes.get(span.type);
      if (attribute && span.value !== 0) marks[attribute] = true;
      else if (span.type === SpanType.Highlight && span.value >>> 24 !== 0)
        marks.highlight = closestHighlight(
          "#" + (span.value & 0xffffff).toString(16).padStart(6, "0")
        );
      else if (span.type === SpanType.Link) url = span.url;
    }
    ranges.push({ start, end, marks, url });
  }
  return ranges;
}

export function convertSamsungText(
  source: SamsungText | null,
  image: (bindId: number) => string | undefined,
  warn: (code: string, message: string) => void,
  checkpoint: () => void
): BlockElement[] {
  if (!source) return [];
  const ranges = styledRanges(source),
    objects = new Map(source.objects.map(object => [object.offset, object]));
  const lineCount = source.text.split("\n").length;
  if (lineCount > 100_000) throw new Error("Samsung 单篇段落超过预算");
  const formats = rangePriorities(
    source.paragraphs.map(record => ({ ...record, end: Math.max(record.end, record.start + 1) })),
    lineCount
  );
  let rangeIndex = 0;
  const inline = (start: number, end: number): Inline[] => {
    const output: Inline[] = [];
    while (rangeIndex < ranges.length && ranges[rangeIndex].end <= start) rangeIndex++;
    for (let index = rangeIndex; index < ranges.length && ranges[index].start < end; index++) {
      const range = ranges[index],
        text = source.text.slice(Math.max(start, range.start), Math.min(end, range.end));
      if (!text) continue;
      const leaf: FormattedText = { type: "formatted", text, ...range.marks };
      if (range.url && isSafeImportedLink(range.url))
        output.push({ type: "link", url: range.url, children: [leaf] });
      else {
        if (range.url) warn("samsung-link", "不安全的链接已保留文字");
        output.push(leaf);
      }
    }
    return output;
  };
  type List = Extract<BlockElement, { type: "bulleted-list" | "numbered-list" | "check-list" }>;
  const readable = (value: unknown): string => {
    if (!value || typeof value !== "object") return "";
    if (Array.isArray(value)) return value.map(readable).filter(Boolean).join("\n");
    if ("text" in value) return String(value.text);
    if ("code" in value && typeof value.code === "string") return value.code;
    return "children" in value ? readable(value.children) : "";
  };
  const output: BlockElement[] = [],
    stack: { level: number; list: List; last?: ListItemElement | CheckListItemElement }[] = [];
  const append = (
    node: ParagraphElement | Extract<BlockElement, { type: "header" }>,
    line: number
  ) => {
    const format = { indent: 0, bullet: 0, style: 3 };
    for (const record of formats.at(line)) {
      if (record.type === ParagraphType.Indent) format.indent = Math.min(10, record.first);
      else if (record.type === ParagraphType.Bullet) format.bullet = record.first;
      else if (record.type === ParagraphType.Style) format.style = record.first;
    }
    if ([0, 1, 2].includes(format.style)) {
      stack.length = 0;
      output.push({
        type: "header",
        level: (format.style + 1) as 1 | 2 | 3,
        children: node.children,
      });
      return;
    }
    if (!format.bullet) {
      stack.length = 0;
      output.push(node);
      return;
    }
    const kind =
      format.bullet === 2
        ? "check-list"
        : [4, 5, 6, 7].includes(format.bullet)
          ? "numbered-list"
          : "bulleted-list";
    if (kind === "check-list")
      warn(
        "samsung-task-state",
        "Samsung 清单已保留为待办；当前编码中的完成状态无法确定，按未完成导入"
      );
    while (
      stack.length &&
      (stack[stack.length - 1].level > format.indent ||
        (stack[stack.length - 1].level === format.indent &&
          stack[stack.length - 1].list.type !== kind))
    )
      stack.pop();
    let current = stack.at(-1);
    if (!current || current.level < format.indent) {
      const list: List = { type: kind, children: [] };
      if (current?.last?.type === "list-item") current.last.children.push(list);
      else if (
        current?.last?.type === "check-list-item" &&
        list.type === "check-list" &&
        current.last.children.length === 1
      )
        current.last.children = [current.last.children[0], list];
      else {
        if (current) warn("samsung-list-layout", "混合清单的额外层级已展开保存");
        output.push(list);
      }
      current = { level: format.indent, list };
      stack.push(current);
    }
    if (current.list.type === "check-list") {
      const item: CheckListItemElement = {
        type: "check-list-item",
        checked: false,
        children: [paragraph(node.children)],
      };
      current.list.children.push(item);
      current.last = item;
    } else {
      const item: ListItemElement = { type: "list-item", children: [node] };
      current.list.children.push(item);
      current.last = item;
    }
  };
  let start = 0,
    line = 0;
  for (const text of source.text.split("\n")) {
    checkpoint();
    const end = start + text.length;
    let children: Inline[] = [],
      cursor = start;
    const flush = () => {
      if (children.length) {
        append(paragraph(children), line);
        children = [];
      }
    };
    for (let at = start; at < end; at++) {
      if (source.text[at] !== OBJECT_CHARACTER) continue;
      children.push(...inline(cursor, at));
      cursor = at + 1;
      const object = objects.get(at);
      if (object?.kind === "image") {
        const url = image(object.bindId);
        if (url)
          children.push({ type: "inline-image", uuid: randomUUID(), url, children: [empty()] });
        else {
          children.push({ type: "formatted", text: `[缺失图片 ${object.bindId}]` });
          warn("samsung-image", "部分图片未包含在来源中，已保留位置和标记");
        }
      } else if (object?.kind === "table") {
        flush();
        stack.length = 0;
        const rows = object.rows.map(row => ({
          type: "table-row" as const,
          children: row.map(cell => {
            const blocks = convertSamsungText(cell, image, warn, checkpoint),
              content: Inline[] = [];
            for (const block of blocks) {
              if (content.length) content.push({ type: "formatted", text: "\n" });
              if (block.type === "paragraph" || block.type === "header")
                content.push(...block.children);
              else if (block.type === "code-block")
                content.push({ type: "formatted", text: readable(block) });
              else {
                warn("samsung-table-layout", "表格内的嵌套布局已保留为可读文字");
                content.push({ type: "formatted", text: readable(block) });
              }
            }
            return { type: "table-cell" as const, children: content.length ? content : [empty()] };
          }),
        }));
        if (rows.length) output.push({ type: "table", children: rows });
      } else if (object?.kind === "code") {
        flush();
        stack.length = 0;
        output.push({
          type: "code-block",
          uuid: randomUUID(),
          language: object.language.toLowerCase(),
          children: [{ type: "code-step", code: object.code, children: [empty()] }],
        });
      } else {
        children.push({ type: "formatted", text: "[未支持的 Samsung 对象]" });
        warn("samsung-object", "部分嵌入对象无法转换，已保留位置和标记");
      }
    }
    children.push(...inline(cursor, end));
    if (children.length) flush();
    else if (start === end) append(paragraph(), line);
    start = end + 1;
    line++;
  }
  return output;
}
