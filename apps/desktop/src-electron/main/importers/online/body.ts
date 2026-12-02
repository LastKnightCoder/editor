import { randomUUID, createHash } from "node:crypto";
import { join, basename } from "node:path";
import type Database from "better-sqlite3";
import type { BlockElement, InlineElement, ParagraphElement } from "@tau/editor/api";
import type { FormattedText } from "@tau/markdown/model";
import { importResourceUrl, type ImportResource } from "@tau/content-import";
import type { NativeImportContext } from "../types";
import type { OnlineHttp } from "./http";
import { isSafeImportedLink } from "../native-format";

export type Inline = InlineElement | FormattedText;
export const leaf = (text = ""): FormattedText => ({ type: "formatted", text });
export const paragraph = (text: string | Inline[] = ""): ParagraphElement => ({
  type: "paragraph",
  children: typeof text === "string" ? [leaf(text)] : text.length ? text : [leaf()],
});
export const link = (url: string, text: string): Inline =>
  isSafeImportedLink(url) ? { type: "link", url, children: [leaf(text)] } : leaf(text);
export const sourceTime = (value: unknown) => {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : undefined;
};

export function media(resource: ImportResource, mime = ""): BlockElement {
  const url = importResourceUrl(resource.path),
    name = resource.fileName;
  if (
    /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(mime) ||
    /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name)
  )
    return { type: "image", url, alt: name, children: [leaf()] };
  if (/^audio\//.test(mime) || /\.(mp3|wav|m4a|ogg|flac)$/i.test(name))
    return { type: "audio", src: url, title: name, children: [leaf()] };
  if (/^video\//.test(mime) || /\.(mp4|webm|mov)$/i.test(name))
    return { type: "video", src: url, children: [leaf()] };
  return {
    type: "file-attachment",
    uuid: randomUUID(),
    filePath: url,
    fileName: name,
    isLocal: true,
    children: [leaf()],
  };
}

export class OnlineAssets {
  private bytes = 0;
  constructor(
    private readonly db: Database.Database,
    private readonly http: OnlineHttp,
    private readonly context: NativeImportContext
  ) {
    db.exec("CREATE TABLE IF NOT EXISTS assets(key TEXT PRIMARY KEY,resource TEXT NOT NULL)");
  }
  async load(url: string, fileName: string): Promise<ImportResource> {
    const key = createHash("sha256").update(url).digest("hex");
    const cached = this.db.prepare("SELECT resource FROM assets WHERE key=?").get(key) as
      | { resource: string }
      | undefined;
    if (cached) return JSON.parse(cached.resource) as ImportResource;
    const path = join(this.context.outputDirectory, randomUUID());
    this.bytes += await this.http.download(url, path);
    if (this.bytes > 50 * 1024 ** 3)
      throw new Error("在线附件总量超过 50 GiB 会话预算，请分批导入");
    const name = basename(fileName.replaceAll("\\", "/")).slice(0, 200) || "attachment";
    const resource = await this.context.stage(path, name);
    this.db.prepare("INSERT INTO assets VALUES(?,?)").run(key, JSON.stringify(resource));
    return resource;
  }
}

export function displayValue(value: unknown, depth = 0): string {
  if (value == null) return "";
  if (["string", "number", "boolean"].includes(typeof value)) return String(value);
  if (depth > 8) throw new Error("在线字段嵌套超过预算");
  if (Array.isArray(value)) {
    if (value.length > 10000) throw new Error("在线字段项数超过预算");
    return value.map(item => displayValue(item, depth + 1)).join(", ");
  }
  if (typeof value !== "object") throw new Error("在线字段内容无效");
  const item = value as Record<string, unknown>;
  if (typeof item.name === "string") return item.name;
  if (typeof item.email === "string") return item.email;
  if ("value" in item) return displayValue(item.value, depth + 1);
  if ("error" in item) return `[${displayValue(item.error, depth + 1)}]`;
  const entries = Object.entries(item);
  if (entries.length > 256) throw new Error("在线字段属性数超过预算");
  return entries.map(([key, value]) => `${key}: ${displayValue(value, depth + 1)}`).join("; ");
}
