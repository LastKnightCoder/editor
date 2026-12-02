import { randomUUID } from "node:crypto";
import type { BlockElement } from "@tau/editor/api";
import { importDocumentUrl, importResourceUrl, type ImportResource } from "@tau/content-import";
import type { NativeImportContext } from "../types";
import { isSafeImportedLink } from "../native-format";
import type { AppleBodyContext, AppleAttachmentContent } from "./convert-body";
import { AppleNotesStore, type AppleRow } from "./store";
import { convertAppleTable } from "./table";
import { decodeAppleProtobuf, type AppleNoteRun } from "./protobuf";

const text = (value: unknown) => (typeof value === "string" ? value : "");
const part = (value: unknown) => (value === null || value === undefined ? "" : String(value));
const empty = () => ({ type: "formatted" as const, text: "" });
const paragraph = (text: string): BlockElement => ({
  type: "paragraph",
  children: [{ type: "formatted", text }],
});
const drawing = new Set(["com.apple.paper", "com.apple.drawing", "com.apple.drawing.2"]);
const extensions: Record<string, string> = {
  "public.jpeg": "jpg",
  "public.png": "png",
  "public.tiff": "tiff",
  "public.heic": "heic",
  "public.heif": "heif",
  "com.adobe.pdf": "pdf",
  "public.mpeg-4": "mp4",
  "public.mp3": "mp3",
  "com.apple.m4a-audio": "m4a",
};

export class AppleNoteAssets {
  readonly resources = new Map<string, ImportResource>();
  private readonly active = new Set<string>();
  private body?: AppleBodyContext;
  constructor(
    private readonly store: AppleNotesStore,
    private readonly row: AppleRow,
    private readonly inputPath: string,
    private readonly context: NativeImportContext,
    private readonly warn: AppleBodyContext["warn"],
    private readonly suffixLookup: boolean
  ) {}
  bodyContext(): AppleBodyContext {
    return (this.body ??= {
      checkpoint: this.context.checkpoint,
      warn: this.warn,
      resolveLink: url => this.resolveLink(url),
      attachment: info => this.attachment(info),
    });
  }
  resolveLink(url: string): string | undefined {
    const uuid = url.match(/^applenotes:note\/([^?\s]+)/i)?.[1];
    const target = uuid ? this.store.noteForUuid(uuid) : undefined;
    return target ? importDocumentUrl(target) : undefined;
  }
  private async locate(relative: string[], uti: string) {
    const prefix = this.inputPath.split("/").slice(0, -1).join("/"),
      root = prefix ? prefix + "/" : "",
      account = this.store.accountForNote(this.row);
    const paths = relative.flatMap(path => [
      ...(account?.uuid ? [`${root}Accounts/${account.uuid}/${path}`] : []),
      root + path,
    ]);
    const result = await this.context.locate(paths, this.suffixLookup ? relative : []);
    if (!result) return undefined;
    const name =
      /\.[a-z0-9]{1,12}$/i.test(result.fileName) || !extensions[uti]
        ? result.fileName
        : `${result.fileName}.${extensions[uti]}`;
    const resource = { ...result, fileName: name };
    this.resources.set(resource.path, resource);
    return resource;
  }
  private media(resource: ImportResource, uti: string): BlockElement {
    const url = importResourceUrl(resource.path),
      name = resource.fileName;
    if (/\.(heic|heif)$/i.test(name)) this.warn("apple-note-heic", "HEIC 图片已作为原始附件保留");
    else if (/\.(png|jpe?g|gif|webp|avif|svg|bmp|tiff?)$/i.test(name))
      return { type: "image", url, alt: name, children: [empty()] };
    else if (/\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(name) || /^public\.(audio|mp3)/.test(uti))
      return { type: "audio", src: url, title: name, children: [empty()] };
    else if (/\.(mp4|mov|webm|m4v|ogv)$/i.test(name))
      return { type: "video", src: url, children: [empty()] };
    return {
      type: "file-attachment",
      filePath: url,
      fileName: name,
      isLocal: true,
      uuid: randomUUID(),
      children: [empty()],
    };
  }
  private async file(row: AppleRow, uti: string): Promise<BlockElement[] | undefined> {
    const identifier = text(row.ZIDENTIFIER),
      relative: string[] = [];
    let format = uti;
    if (drawing.has(uti)) {
      const generation = part(row.ZFALLBACKIMAGEGENERATION);
      if (generation) relative.push(`FallbackImages/${identifier}/${generation}/FallbackImage.png`);
      relative.push(`FallbackImages/${identifier}.jpg`);
      format = "public.png";
    } else if (uti === "com.apple.paper.doc.scan") {
      relative.push(
        `FallbackPDFs/${identifier}/${part(row.ZFALLBACKPDFGENERATION) || ""}/FallbackPDF.pdf`.replaceAll(
          "//",
          "/"
        )
      );
      format = "com.adobe.pdf";
    } else if (uti === "com.apple.notes.gallery") {
      relative.push(
        `Previews/${identifier}-1-${part(row.ZSIZEWIDTH)}x${part(row.ZSIZEHEIGHT)}-0.jpeg`
      );
      format = "public.jpeg";
    } else {
      const media =
        row.ZMEDIA === null || row.ZMEDIA === undefined
          ? undefined
          : this.store.record(String(row.ZMEDIA));
      const filename = text(media?.ZFILENAME);
      if (!media || !filename) return undefined;
      const mediaId = text(media.ZIDENTIFIER),
        generation = part(media.ZGENERATION1);
      if (generation) relative.push(`Media/${mediaId}/${generation}/${filename}`);
      relative.push(`Media/${mediaId}/${filename}`);
    }
    const resource = await this.locate(relative, format);
    if (!resource) return undefined;
    const output = [this.media(resource, format)],
      handwriting = text(row.ZHANDWRITINGSUMMARY);
    if (handwriting) output.push(paragraph(handwriting));
    return output;
  }
  private async scan(bytes: Uint8Array): Promise<BlockElement[] | undefined> {
    const decoded = decodeAppleProtobuf(bytes, "MergableDataProto") as unknown as {
      mergableDataObject?: {
        mergeableDataObjectData?: {
          mergeableDataObjectEntry?: {
            customMap?: { mapEntry: { value: { stringValue?: string } }[] };
          }[];
        };
      };
    };
    const output: BlockElement[] = [],
      seen = new Set<string>();
    for (const entry of decoded.mergableDataObject?.mergeableDataObjectData
      ?.mergeableDataObjectEntry ?? []) {
      const uuid = entry.customMap?.mapEntry?.[0]?.value.stringValue;
      if (!uuid || seen.has(uuid)) continue;
      seen.add(uuid);
      this.context.checkpoint();
      const row = this.store.attachment(uuid);
      if (!row) continue;
      const blocks =
        (await this.file(row, "com.apple.notes.gallery")) ??
        (await this.file(row, text(row.ZTYPEUTI)));
      if (blocks) output.push(...blocks);
      else this.warn("apple-note-scan-page", "部分扫描页没有可读取的预览或原始图片");
    }
    return output.length ? output : undefined;
  }
  async attachment(
    info: NonNullable<AppleNoteRun["attachmentInfo"]>
  ): Promise<AppleAttachmentContent | undefined> {
    const uuid = info.attachmentIdentifier;
    if (!uuid) return undefined;
    if (this.active.has(uuid) || this.active.size >= 8) {
      this.warn("apple-note-attachment-cycle", "嵌入对象存在循环或过深引用，已保留位置");
      return undefined;
    }
    this.active.add(uuid);
    try {
      const row = this.store.attachment(uuid);
      if (!row) return undefined;
      const uti = info.typeUti || text(row.ZTYPEUTI);
      if (/^com\.apple\.notes\.inlinetextattachment\.(hashtag|mention)$/.test(uti)) {
        const value = text(row.ZALTTEXT);
        if (!value) return undefined;
        const tag = value.replace(/^#/, "").trim();
        return {
          inlines: [{ type: "formatted", text: value }],
          tags: uti.endsWith("hashtag") && tag ? [tag] : [],
        };
      }
      if (uti === "com.apple.notes.inlinetextattachment.link") {
        const original = text(row.ZTOKENCONTENTIDENTIFIER),
          url = this.resolveLink(original);
        if (!url) {
          this.warn("apple-note-link", "部分笔记引用未找到所选来源中的目标");
          return {
            inlines: [{ type: "formatted", text: text(row.ZALTTEXT) || "[未找到的关联笔记]" }],
          };
        }
        return {
          inlines: [
            {
              type: "link",
              url,
              children: [
                { type: "formatted", text: text(row.ZALTTEXT) || text(row.ZTITLE) || "关联笔记" },
              ],
            },
          ],
        };
      }
      if (uti === "public.url") {
        const url = text(row.ZURLSTRING),
          label = text(row.ZTITLE) || url;
        return {
          inlines: isSafeImportedLink(url)
            ? [{ type: "link", url, children: [{ type: "formatted", text: label }] }]
            : [{ type: "formatted", text: label }],
        };
      }
      if (uti === "com.apple.notes.table") {
        if (!(row.MERGE_DATA instanceof Uint8Array)) throw new Error("表格数据缺失或超出预算");
        return { blocks: await convertAppleTable(row.MERGE_DATA, this.bodyContext()) };
      }
      if (uti === "com.apple.notes.gallery" && row.MERGE_DATA instanceof Uint8Array) {
        const blocks = await this.scan(row.MERGE_DATA);
        if (!blocks) this.warn("apple-note-scan-page", "扫描数据没有可读取的页面资源");
        return blocks ? { blocks } : undefined;
      }
      const blocks = await this.file(row, uti);
      if (!blocks) this.warn("apple-note-resource", "部分附件尚未下载或未包含在所选备份中");
      return blocks ? { blocks } : undefined;
    } catch (error) {
      this.context.checkpoint();
      this.warn(
        "apple-note-resource",
        `嵌入对象未能转换：${error instanceof Error ? error.message : "来源数据无效"}`
      );
      return undefined;
    } finally {
      this.active.delete(uuid);
    }
  }
}
