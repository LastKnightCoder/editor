import { importDocumentUrl, type ImportDiagnostic } from "@tau/content-import";
import type { NativeImporter, NativeImportContext } from "../types";
import { FileBytes } from "./file-bytes";
import { extractCabinetFiles } from "./cabinet-files";
import { byteAt } from "./vendor/onestore/byte-data";
import { readRevisionStore } from "./vendor/onestore/revision-store";
import { DEFAULT_READER_OPTIONS } from "./vendor/onestore/options";
import { mapSection } from "./vendor/semantic/map";
import { inspectOnex, isCompoundFile } from "./vendor/onex";
import { OneNoteFormatError } from "./vendor/errors";
import { convertOneNotePage } from "./convert-page";

interface Member {
  key: string;
  disk: string;
  folder: string[];
  name: string;
}
interface PageInfo {
  member: Member;
  id: string;
  sourceId: string;
  title: string;
  level: number;
  parentSourceId?: string;
  folder: string[];
}
const key = (name: string) => name.trim().normalize("NFC").toLocaleLowerCase("en");
const options = {
  ...DEFAULT_READER_OPTIONS,
  maxAssetBytes: Number.MAX_SAFE_INTEGER,
  maxTotalAssetBytes: Number.MAX_SAFE_INTEGER,
};

function section(reader: FileBytes) {
  if (isCompoundFile(reader.view))
    throw new OneNoteFormatError(
      "ONENOTE_ONEX_UNSUPPORTED",
      inspectOnex(reader.view) === "rights-protected"
        ? "OneNote 分区受权限或密码保护，请先解密后重新导出"
        : "不能读取这种 OneNote 复合文档编码"
    );
  const store = readRevisionStore(reader.view, options);
  return { data: mapSection(store, options), diagnostics: store.header.diagnostics };
}
function diagnostic(sourceId: string, error: unknown): ImportDiagnostic & { kind: "diagnostic" } {
  return {
    kind: "diagnostic",
    sourceId,
    code: error instanceof OneNoteFormatError ? error.code : "onenote-read",
    severity: "error",
    message:
      error instanceof OneNoteFormatError && error.code === "ONENOTE_NOT_REVISION_STORE"
        ? "这种 OneNote 文件同步包编码不能直接读取，请在 OneNote 桌面版中另存为分区文件后导入"
        : error instanceof Error
          ? error.message
          : "无法读取 OneNote 分区",
  };
}

export default {
  id: "onenote-file",
  async run(context: NativeImportContext) {
    const members: Member[] = [];
    for (const input of context.inputs) {
      context.checkpoint();
      const reader = new FileBytes(input.disk);
      try {
        const display = input.path.replace(/^@archives\/[^/]+\//, ""),
          parts = display.split("/"),
          name = parts.pop() || "OneNote";
        if (
          reader.length >= 4 &&
          [0x4d, 0x53, 0x43, 0x46].every((value, index) => byteAt(reader.view, index) === value)
        ) {
          for (const entry of extractCabinetFiles(
            reader.view,
            context.outputDirectory,
            context.checkpoint
          )) {
            const paths = entry.name
                .replaceAll("\\", "/")
                .split("/")
                .filter(part => part && part !== "."),
              file = paths.pop() || "OneNote.one";
            members.push({
              key: `${input.path}!${entry.index}/${entry.name}`,
              disk: entry.disk,
              name: file,
              folder: [...parts, name.replace(/\.[^.]+$/, ""), ...paths],
            });
          }
        } else members.push({ key: input.path, disk: input.disk, name, folder: parts });
      } catch (error) {
        context.checkpoint();
        await context.emit(diagnostic(input.path, error));
      } finally {
        reader.close();
      }
    }
    const metadata: PageInfo[] = [],
      available: Member[] = [];
    for (const [index, member] of members.entries()) {
      context.checkpoint();
      const reader = new FileBytes(member.disk);
      try {
        const { data, diagnostics } = section(reader),
          parents: PageInfo[] = [],
          folder = [...member.folder, data.name || member.name.replace(/\.[^.]+$/, "")];
        for (const warning of diagnostics)
          await context.emit({
            kind: "diagnostic",
            sourceId: member.key,
            code: warning.code,
            severity: "warning",
            message:
              warning.code === "ONENOTE_TRAILING_DATA"
                ? "已忽略 OneNote 分区已提交范围之后的尾部数据"
                : warning.message,
          });
        for (const page of data.pages(false)) {
          while (parents.length && parents[parents.length - 1].level >= page.level) parents.pop();
          if (page.isDeleted) {
            await context.emit({
              kind: "diagnostic",
              sourceId: member.key,
              code: "onenote-deleted",
              severity: "warning",
              skipped: true,
              message: "已跳过 OneNote 删除的页面",
            });
            continue;
          }
          const title = page.title.trim() || "未命名",
            sourceId = `${member.key}#page:${page.id}`;
          const info = {
            member,
            id: page.id,
            sourceId,
            title,
            level: page.level,
            folder,
            parentSourceId: page.level > 0 ? parents.at(-1)?.sourceId : undefined,
          };
          metadata.push(info);
          parents.push(info);
        }
        available.push(member);
      } catch (error) {
        context.checkpoint();
        await context.emit(diagnostic(member.key, error));
      } finally {
        reader.close();
      }
      context.progress(index + 1, members.length);
    }
    const identities = new Map(metadata.map(info => [info.sourceId, info]));
    const byTitle = new Map<string, PageInfo[]>(),
      byGuid = new Map<string, PageInfo[]>();
    for (const info of metadata) {
      for (const [index, value] of [
        [byTitle, key(info.title)],
        [byGuid, info.id.split(":")[0].toLowerCase()],
      ] as const) {
        const entries = index.get(value) ?? [];
        entries.push(info);
        index.set(value, entries);
      }
    }
    let done = 0;
    for (const member of available) {
      const reader = new FileBytes(member.disk);
      try {
        const { data } = section(reader);
        for (const page of data.pages()) {
          context.checkpoint();
          if (page.isDeleted) continue;
          const sourceId = `${member.key}#page:${page.id}`,
            info = identities.get(sourceId);
          if (!info) throw new Error("OneNote 页面身份与扫描结果不一致");
          const resolveLink = (url: string): string | undefined => {
            if (!/^onenote:/i.test(url)) return undefined;
            try {
              const decoded = decodeURIComponent(url),
                guid = decoded.match(/[&?]page-id=\{?([0-9a-f-]{36})\}?/i)?.[1]?.toLowerCase();
              const exact = guid ? byGuid.get(guid) : undefined;
              if (exact?.length === 1) return importDocumentUrl(exact[0].sourceId);
              const title = decoded.split("#")[1]?.split("&")[0],
                matches = title ? byTitle.get(key(title)) : undefined;
              const local = matches?.filter(target => target.member === member);
              const target =
                local?.length === 1 ? local[0] : matches?.length === 1 ? matches[0] : undefined;
              return target ? importDocumentUrl(target.sourceId) : undefined;
            } catch {
              return undefined;
            }
          };
          const converted = await convertOneNotePage(page, sourceId, context, resolveLink);
          await context.emit({
            kind: "document",
            sourceId,
            parentSourceId: info.parentSourceId,
            title: info.title,
            folder: info.folder,
            tags: converted.tags,
            body: { nodes: converted.content },
            resources: converted.resources,
            diagnostics: converted.diagnostics,
            metadata: {
              createdAt: page.createdUtc?.getTime(),
              updatedAt: page.lastModifiedUtc?.getTime(),
              properties: {
                pageId: page.id,
                originalTitle: page.title,
                level: page.level,
                conflictPage: page.isConflictPage,
                section: data.name,
                colorArgb: data.colorArgb ?? null,
              },
            },
          });
          context.progress(++done, metadata.length);
        }
      } catch (error) {
        context.checkpoint();
        await context.emit(diagnostic(member.key, error));
      } finally {
        reader.close();
      }
    }
  },
} satisfies NativeImporter;
