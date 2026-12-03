import { MAX_COLUMNS, type ColumnElement } from "@tau/editor/extensions/columns/types";
import { randomUUID } from "node:crypto";
import type { BlockElement } from "@tau/editor/api";
import { importDocumentUrl, type ImportDiagnostic, type ImportResource } from "@tau/content-import";
import { object, string, array } from "./http";
import { notionId, notionSourceId, notionText, type NotionStore } from "./notion-store";
import { leaf, paragraph, link, media, type Inline, type OnlineAssets } from "./body";
import { closestHighlight } from "../native-format";

export class NotionBody {
  readonly resources = new Map<string, ImportResource>();
  readonly diagnostics: ImportDiagnostic[] = [];
  constructor(
    private readonly page: string,
    private readonly store: NotionStore,
    private readonly assets: OnlineAssets,
    private readonly checkpoint: () => void
  ) {}
  warn(code: string, message: string) {
    if (!this.diagnostics.some(item => item.code === code))
      this.diagnostics.push({
        sourceId: notionSourceId(this.page),
        code,
        message,
        severity: "warning",
      });
  }
  target(id: string, title?: string): Inline {
    const target = this.store.target(notionId(id));
    if (!target) this.warn("notion-link", "部分引用不在可读取来源中，已保留 Notion 原始链接");
    return link(
      target
        ? importDocumentUrl(notionSourceId(target.id))
        : `https://app.notion.com/p/${id.replaceAll("-", "")}`,
      title || target?.title || id
    );
  }
  rich(value: unknown): Inline[] {
    return array(value ?? [], 10000).map(value => {
      const item = object(value),
        annotations = item.annotations ? object(item.annotations) : {},
        type = item.type;
      if (type === "equation")
        return {
          type: "inline-math",
          tex: string(object(item.equation).expression),
          children: [leaf()],
        };
      if (type === "mention") {
        const mention = object(item.mention);
        if (["page", "database", "data_source"].includes(String(mention.type)))
          return this.target(
            string(object(mention[String(mention.type)]).id),
            typeof item.plain_text === "string" ? item.plain_text : undefined
          );
      }
      const content =
        typeof item.plain_text === "string"
          ? string(item.plain_text)
          : type === "text"
            ? string(object(item.text).content)
            : notionText([item]);
      const text = {
        ...leaf(content),
        ...(annotations.bold ? { bold: true } : {}),
        ...(annotations.italic ? { italic: true } : {}),
        ...(annotations.strikethrough ? { strikethrough: true } : {}),
        ...(annotations.underline ? { underline: true } : {}),
        ...(annotations.code ? { code: true } : {}),
      };
      if (typeof annotations.color === "string" && annotations.color !== "default") {
        const colors: Record<string, string> = {
          gray: "#999999",
          brown: "#9f6b53",
          orange: "#d9730d",
          yellow: "#dfab01",
          green: "#448361",
          blue: "#337ea9",
          purple: "#9065b0",
          pink: "#c14c8a",
          red: "#d44c47",
        };
        const color = colors[annotations.color.replace("_background", "")];
        if (color)
          Object.assign(
            text,
            annotations.color.endsWith("_background")
              ? { highlight: closestHighlight(color) }
              : { color: closestHighlight(color) }
          );
      }
      const url =
        typeof item.href === "string"
          ? item.href
          : type === "text" && object(item.text).link
            ? string(object(object(item.text).link).url, 16384)
            : undefined;
      if (url) {
        const id = url.match(
          /^https:\/\/(?:www\.|app\.)?notion\.(?:so|com)\/(?:[^?#]*?)([a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:[?#/]|$)/i
        )?.[1];
        const node = id ? this.target(id, content) : link(url, content);
        return "children" in node && node.type === "link" ? { ...node, children: [text] } : node;
      }
      return text;
    });
  }
  async file(value: Record<string, unknown>, type: string): Promise<BlockElement[]> {
    const file = value[String(value.type)] ? object(value[String(value.type)]) : {},
      url = typeof file.url === "string" ? string(file.url, 16384) : "";
    let name = typeof value.name === "string" ? value.name : "";
    if (!name && url) {
      try {
        name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "attachment");
      } catch {
        name = "attachment";
      }
    }
    try {
      const resource = await this.assets.load(url, name || "attachment");
      this.resources.set(resource.path, resource);
      const image = type === "image" && !/\.(heic|heif|svg)$/i.test(resource.fileName);
      if (type === "image" && !image)
        this.warn("notion-image-original", "不支持直接预览的图片已作为原始附件保留");
      return [
        media(
          resource,
          image
            ? "image/png"
            : type === "audio"
              ? "audio/mpeg"
              : type === "video"
                ? "video/mp4"
                : ""
        ),
      ];
    } catch (error) {
      this.checkpoint();
      this.warn(
        "notion-asset",
        `部分媒体未下载：${error instanceof Error ? error.message : "下载失败"}`
      );
      return [paragraph(url ? [link(url, name || `[${type}]`)] : `[${type} 不可用]`)];
    }
  }
  async blocks(parent = this.page, depth = 0): Promise<BlockElement[]> {
    if (depth > 64) throw new Error("Notion 正文层级超过预算");
    const output: BlockElement[] = [];
    for (const row of this.store.children(this.page, parent)) {
      this.checkpoint();
      const block = object(JSON.parse(row.raw)),
        type = string(block.type, 128),
        value = block[type] ? object(block[type]) : {};
      const inlines = this.rich(value.rich_text),
        body = () => this.blocks(row.id, depth + 1);
      if (type === "child_page" || type === "child_database")
        output.push(
          paragraph([
            this.target(row.id, typeof value.title === "string" ? value.title : undefined),
          ])
        );
      else if (type === "paragraph" || /^heading_[123]$/.test(type)) {
        output.push(
          type === "paragraph"
            ? paragraph(inlines)
            : {
                type: "header",
                level: Number(type.at(-1)) as 1 | 2 | 3,
                children: inlines.length ? inlines : [leaf()],
              }
        );
        output.push(...(await body()));
      } else if (["bulleted_list_item", "numbered_list_item", "to_do"].includes(type)) {
        const kind =
          type === "to_do"
            ? "check-list"
            : type === "numbered_list_item"
              ? "numbered-list"
              : "bulleted-list";
        const nested = await body();
        const last = output.at(-1);
        if (kind === "check-list") {
          const checks =
            nested.length === 1 && nested[0].type === "check-list" ? nested[0] : undefined;
          if (nested.length && !checks)
            this.warn("notion-task-layout", "混合嵌套待办已接续保留原始顺序");
          const item = {
            type: "check-list-item" as const,
            checked: value.checked === true,
            children: checks
              ? ([paragraph(inlines), checks] as [ReturnType<typeof paragraph>, typeof checks])
              : ([paragraph(inlines)] as [ReturnType<typeof paragraph>]),
          };
          if (last?.type === "check-list") last.children.push(item);
          else output.push({ type: "check-list", children: [item] });
          if (!checks) output.push(...nested);
        } else {
          const item = { type: "list-item" as const, children: [paragraph(inlines), ...nested] };
          if (last?.type === kind) last.children.push(item);
          else output.push({ type: kind, children: [item] });
        }
      } else if (["quote", "callout"].includes(type))
        output.push({ type: "blockquote", children: [paragraph(inlines), ...(await body())] });
      else if (type === "code")
        output.push({
          type: "code-block",
          uuid: randomUUID(),
          language: typeof value.language === "string" ? value.language : "text",
          children: [{ type: "code-step", code: notionText(value.rich_text), children: [leaf()] }],
        });
      else if (type === "equation")
        output.push({ type: "block-math", tex: string(value.expression), children: [leaf()] });
      else if (type === "divider") output.push({ type: "divide-line", children: [leaf()] });
      else if (type === "link_to_page") {
        const id = value[String(value.type)];
        output.push(
          typeof id === "string" ? paragraph([this.target(id)]) : paragraph("[Notion 页面链接]")
        );
      } else if (["image", "audio", "video", "file", "pdf"].includes(type)) {
        output.push(...(await this.file(value, type)));
        if (value.caption) {
          const caption = this.rich(value.caption);
          if (caption.length) output.push(paragraph(caption));
        }
      } else if (["bookmark", "embed", "link_preview"].includes(type)) {
        const url = typeof value.url === "string" ? string(value.url, 16384) : "";
        output.push(paragraph([link(url, notionText(value.caption) || url)]));
      } else if (type === "column_list") {
        const rows = this.store.children(this.page, row.id);
        if (
          rows.length >= 2 &&
          rows.length <= MAX_COLUMNS &&
          rows.every(r => object(JSON.parse(r.raw)).type === "column")
        ) {
          const columns: ColumnElement[] = [];
          for (const source of rows) {
            this.checkpoint();
            const ratio = object(object(JSON.parse(source.raw)).column ?? {}).width_ratio;
            const children = await this.blocks(source.id, depth + 2);
            columns.push({
              type: "column",
              children: children.length ? children : [paragraph()],
              ...(typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0
                ? { weight: ratio * rows.length }
                : {}),
            });
          }
          output.push({ type: "columns", children: columns });
        } else {
          output.push(...(await body()));
          this.warn("notion-columns", "无法直接表示的 Notion 分栏已按列顺序展开");
        }
      } else if (type === "table") {
        const width = Number(value.table_width),
          rows = this.store.children(this.page, row.id);
        if (
          !Number.isSafeInteger(width) ||
          width < 1 ||
          width > 2048 ||
          rows.length * width > 20000
        )
          throw new Error("Notion 表格大小超过预算或结构无效");
        output.push({
          type: "table",
          children: rows.map(row => {
            const source = object(JSON.parse(row.raw));
            if (source.type !== "table_row") throw new Error("Notion 表格行类型无效");
            const cells = array(object(source.table_row).cells, 2048);
            if (cells.length !== width) throw new Error("Notion 表格列数不一致");
            return {
              type: "table-row",
              children: cells.map(value => {
                const children = this.rich(value);
                return { type: "table-cell", children: children.length ? children : [leaf()] };
              }),
            };
          }),
        });
      } else {
        if (inlines.length) output.push(paragraph(inlines));
        const children = await body();
        if (type === "toggle")
          output.push({ type: "blockquote", children: children.length ? children : [paragraph()] });
        else output.push(...children);
        if (
          !["column", "column_list", "synced_block"].includes(type) ||
          (!inlines.length && !children.length)
        ) {
          this.warn("notion-block-layout", `来源块 ${type} 已保留可读取文字或位置；专用布局未转换`);
          if (!inlines.length && !children.length) output.push(paragraph(`[Notion ${type}]`));
        } else if (type !== "synced_block")
          this.warn("notion-columns", "Notion 多列布局已按列顺序展开为正文");
      }
    }
    return output;
  }
}
