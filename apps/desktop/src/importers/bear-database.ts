import { type ImportSource, type ImportItem, type ImportScanContext } from "@tau/content-import";
import { validateContentImportMetadata } from "@tau/db-schema/content-import";
import { convertBearMarkdown, uniqueBearNames } from "./bear";

const enabled = (value: unknown) => value === true || value === 1;
const string = (value: unknown) => (typeof value === "string" ? value : "");
const key = (value: string) => value.normalize("NFC").toLocaleLowerCase("en");
const time = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.floor((value + 978307200) * 1000)
    : undefined;
interface Attachment {
  id: string;
  name: string;
  order: number;
}

export async function* scanBearDatabase(
  source: ImportSource,
  database: string,
  files: readonly string[],
  context: ImportScanContext
): AsyncIterable<ImportItem> {
  if (!source.databaseRows) throw new Error("当前宿主不支持读取 SQLite 导入来源");
  const rows = source.databaseRows.bind(source),
    signal = context.signal;
  const attachments = new Map<number, Attachment[]>(),
    unowned = new Map<string, Attachment>();
  for await (const row of rows(
    database,
    "ZSFNOTEFILE",
    ["Z_PK", "ZNOTE", "ZPERMANENTLYDELETED", "ZUNUSED", "ZFILENAME", "ZUNIQUEIDENTIFIER"],
    signal
  )) {
    if (enabled(row.ZPERMANENTLYDELETED) || enabled(row.ZUNUSED)) continue;
    const attachment = {
      id: string(row.ZUNIQUEIDENTIFIER),
      name: string(row.ZFILENAME),
      order: Number(row.Z_PK),
    };
    if (!attachment.id || !attachment.name) continue;
    if (typeof row.ZNOTE === "number" && row.ZNOTE !== 0) {
      const list = attachments.get(row.ZNOTE) ?? [];
      list.push(attachment);
      attachments.set(row.ZNOTE, list);
    } else unowned.set(key(`${attachment.id}/${attachment.name}`), attachment);
  }
  const attachmentFiles = new Map<string, string | null>();
  for (const path of files)
    if (/(^|\/)Local Files\//i.test(path)) {
      const name = key(path.split("/").slice(-2).join("/"));
      attachmentFiles.set(name, attachmentFiles.has(name) ? null : path);
    }
  const idPath = (id: unknown) => `${database}#note:${encodeURIComponent(String(id))}`;
  const notes: { id: string; path: string; title: string }[] = [];
  for await (const row of rows(
    database,
    "ZSFNOTE",
    ["Z_PK", "ZUNIQUEIDENTIFIER", "ZTITLE", "ZPERMANENTLYDELETED", "ZTRASHED", "ZENCRYPTED"],
    signal
  )) {
    if (enabled(row.ZPERMANENTLYDELETED) || enabled(row.ZTRASHED) || enabled(row.ZENCRYPTED))
      continue;
    notes.push({
      id: string(row.ZUNIQUEIDENTIFIER),
      path: idPath(row.Z_PK),
      title: string(row.ZTITLE) || "未命名",
    });
  }
  const resolve = uniqueBearNames(notes);
  let done = 0;
  for await (const row of rows(
    database,
    "ZSFNOTE",
    [
      "Z_PK",
      "ZUNIQUEIDENTIFIER",
      "ZTITLE",
      "ZTEXT",
      "ZCREATIONDATE",
      "ZMODIFICATIONDATE",
      "ZARCHIVED",
      "ZARCHIVEDDATE",
      "ZTRASHED",
      "ZTRASHEDDATE",
      "ZENCRYPTED",
      "ZPERMANENTLYDELETED",
    ],
    signal
  )) {
    signal.throwIfAborted();
    const sourceId = idPath(row.Z_PK);
    if (enabled(row.ZPERMANENTLYDELETED)) continue;
    if (enabled(row.ZTRASHED) || enabled(row.ZENCRYPTED)) {
      yield {
        kind: "diagnostic",
        sourceId,
        code: enabled(row.ZENCRYPTED) ? "bear-encrypted" : "bear-trashed",
        skipped: true,
        severity: "warning",
        message: enabled(row.ZENCRYPTED)
          ? "Bear 加密笔记未包含可读正文，请先在 Bear 中解密再导出"
          : "已跳过 Bear 回收站笔记",
      };
      continue;
    }
    try {
      const owned = [...(attachments.get(Number(row.Z_PK)) ?? [])].sort(
        (a, b) => a.order - b.order
      );
      const byName = new Map<string, Attachment[]>();
      for (const attachment of owned)
        for (const name of [attachment.name, `${attachment.id}/${attachment.name}`]) {
          const list = byName.get(key(name)) ?? [];
          list.push(attachment);
          byName.set(key(name), list);
        }
      const uses = new Map<string, number>();
      const converted = convertBearMarkdown(
        string(row.ZTEXT),
        sourceId,
        string(row.ZTITLE),
        files,
        resolve,
        target => {
          const name = key(target),
            candidates = byName.get(name);
          const used = uses.get(name) ?? 0;
          uses.set(name, used + 1);
          const attachment =
            candidates?.[Math.min(used, candidates.length - 1)] ?? unowned.get(name);
          return attachment
            ? (attachmentFiles.get(key(`${attachment.id}/${attachment.name}`)) ?? undefined)
            : undefined;
        }
      );
      if (enabled(row.ZARCHIVED))
        converted.diagnostics.push({
          sourceId,
          code: "bear-source-state",
          severity: "warning",
          message: "Bear 归档状态已保存在来源信息中",
        });
      yield {
        kind: "document",
        sourceId,
        title: string(row.ZTITLE) || "未命名",
        folder: [],
        tags: converted.tags,
        body: { nodes: converted.content },
        metadata: validateContentImportMetadata({
          createdAt: time(row.ZCREATIONDATE),
          updatedAt: time(row.ZMODIFICATIONDATE),
          properties: Object.fromEntries(Object.entries(row).filter(([name]) => name !== "ZTEXT")),
        }),
        diagnostics: converted.diagnostics,
      };
    } catch (error) {
      signal.throwIfAborted();
      yield {
        kind: "diagnostic",
        sourceId,
        code: "bear-document",
        severity: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    context.progress(++done, notes.length);
  }
}
