import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { rm } from "node:fs/promises";

export type AppleRow = Record<string, unknown>;
interface Account {
  id: string;
  uuid: string;
  name: string;
}
interface Folder {
  id: string;
  uuid: string;
  title: string;
  parent?: string;
  owner?: string;
  type: number;
  deleted: boolean;
}
export interface AppleFolderPath {
  path: string[];
  account?: Account;
  skip?: string;
}
const id = (value: unknown): string | undefined =>
  value === null || value === undefined || value === 0 || value === 0n ? undefined : String(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const flag = (value: unknown) => value === 1 || value === 1n;
const number = (value: unknown) =>
  typeof value === "bigint" ? Number(value) : typeof value === "number" ? value : undefined;
const quote = (value: string) => `"${value}"`;
const objectFields = [
  "Z_PK",
  "Z_ENT",
  "ZIDENTIFIER",
  "ZTITLE1",
  "ZTITLE2",
  "ZNAME",
  "ZALTTEXT",
  "ZTOKENCONTENTIDENTIFIER",
  "ZURLSTRING",
  "ZTITLE",
  "ZFOLDER",
  "ZFOLDERTYPE",
  "ZPARENT",
  "ZOWNER",
  "ZACCOUNT3",
  "ZACCOUNT4",
  "ZNOTE",
  "ZMEDIA",
  "ZHANDWRITINGSUMMARY",
  "ZFILENAME",
  "ZTYPEUTI",
  "ZGENERATION1",
  "ZFALLBACKIMAGEGENERATION",
  "ZFALLBACKPDFGENERATION",
  "ZSIZEWIDTH",
  "ZSIZEHEIGHT",
  "ZCREATIONDATE",
  "ZMODIFICATIONDATE",
  "ZCREATIONDATE1",
  "ZCREATIONDATE2",
  "ZCREATIONDATE3",
  "ZMODIFICATIONDATE1",
  "ZISPASSWORDPROTECTED",
  "ZISPINNED",
  "ZMARKEDFORDELETION",
];

/** Source tables stay read-only; only compact identities are indexed in a disposable database. */
export class AppleNotesStore {
  private readonly db: Database.Database;
  private index?: Database.Database;
  private readonly indexPath: string;
  private readonly entities = new Map<string, bigint>();
  private readonly objectColumns: Set<string>;
  private readonly dataColumns: Set<string>;
  private readonly accounts = new Map<string, Account>();
  private readonly folders = new Map<string, Folder>();
  private readonly paths = new Map<string, AppleFolderPath>();
  private readonly duplicateFolders = new Set<string>();
  private readonly duplicateAccounts = new Set<string>();
  private pathBytes = 0;
  constructor(
    path: string,
    directory: string,
    readonly sourcePath: string,
    private readonly checkpoint: () => void
  ) {
    this.indexPath = join(directory, randomUUID() + ".sqlite");
    this.db = new Database(path, { readonly: true, fileMustExist: true });
    this.db.defaultSafeIntegers(true);
    try {
      this.db.exec(
        "PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-4096; PRAGMA mmap_size=0; PRAGMA temp_store=FILE"
      );
      const primary = this.columns("Z_PRIMARYKEY");
      this.objectColumns = this.columns("ZICCLOUDSYNCINGOBJECT");
      this.dataColumns = this.columns("ZICNOTEDATA");
      if (
        !["Z_ENT", "Z_NAME"].every(column => primary.has(column)) ||
        !["Z_PK", "Z_ENT", "ZIDENTIFIER", "ZFOLDER"].every(column =>
          this.objectColumns.has(column)
        ) ||
        !["ZDATA", "ZNOTE"].every(column => this.dataColumns.has(column))
      )
        throw new Error("不是当前支持的 Apple Notes Core Data 结构");
      for (const row of this.db
        .prepare("SELECT Z_ENT,Z_NAME FROM Z_PRIMARYKEY")
        .iterate() as Iterable<AppleRow>) {
        if (
          typeof row.Z_NAME === "string" &&
          ["ICAccount", "ICFolder", "ICNote", "ICAttachment", "ICMedia"].includes(row.Z_NAME)
        )
          this.entities.set(row.Z_NAME, BigInt(String(row.Z_ENT)));
      }
      if (!this.entities.has("ICNote")) throw new Error("来源数据库没有 Apple Notes 笔记实体");
      this.readFolders();
      this.index = new Database(this.indexPath);
      this.index.exec(
        "PRAGMA cache_size=-2048; PRAGMA mmap_size=0; PRAGMA temp_store=FILE; PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; CREATE TABLE ids(kind TEXT NOT NULL,id TEXT NOT NULL,uuid TEXT,source_id TEXT NOT NULL,PRIMARY KEY(kind,id)); CREATE INDEX uuids ON ids(kind,uuid)"
      );
      const insert = this.index.prepare("INSERT INTO ids VALUES(?,?,?,?)");
      let identities = 0;
      this.index.transaction(() => {
        for (const kind of ["ICNote", "ICAttachment"] as const) {
          const entity = this.entities.get(kind);
          if (entity === undefined) continue;
          for (const row of this.db
            .prepare(
              `SELECT ${this.select(["Z_PK", "ZIDENTIFIER"])} FROM ZICCLOUDSYNCINGOBJECT n WHERE n.Z_ENT=?`
            )
            .iterate(entity) as Iterable<AppleRow>) {
            checkpoint();
            if (++identities > 100000)
              throw new Error("Apple Notes 笔记与附件身份超过十万项预算，请拆分后导入");
            const pk = String(row.Z_PK),
              uuid = text(row.ZIDENTIFIER).toLowerCase();
            insert.run(kind, pk, uuid || null, this.sourceId(pk));
          }
        }
      })();
    } catch (error) {
      this.index?.close();
      this.db.close();
      throw error;
    }
  }
  private columns(table: string): Set<string> {
    const definition = this.db
      .prepare("SELECT type,substr(sql,1,40) AS sql FROM sqlite_schema WHERE name=? COLLATE NOCASE")
      .get(table) as { type: string; sql: string } | undefined;
    if (definition?.type !== "table" || !/^CREATE\s+TABLE\b/i.test(definition.sql))
      throw new Error("Apple Notes 来源缺少普通数据表：" + table);
    return new Set(
      (
        this.db.prepare(`PRAGMA table_xinfo(${quote(table)})`).all() as {
          name: string;
          hidden: bigint;
        }[]
      )
        .filter(column => column.hidden === 0n)
        .map(column => column.name.toUpperCase())
    );
  }
  private select(fields = objectFields, alias = "n"): string {
    const oversized = fields
      .filter(column => this.objectColumns.has(column))
      .map(column => `coalesce(octet_length(${alias}.${quote(column)}),0)>65536`);
    return (
      fields
        .map(column =>
          this.objectColumns.has(column)
            ? `CASE WHEN coalesce(octet_length(${alias}.${quote(column)}),0)<=65536 THEN ${alias}.${quote(column)} ELSE NULL END AS ${quote(column)}`
            : `NULL AS ${quote(column)}`
        )
        .join(",") + `,CASE WHEN ${oversized.join(" OR ") || "0"} THEN 1 ELSE 0 END AS FIELD_LIMIT`
    );
  }
  private readFolders() {
    const fields = [
      "Z_PK",
      "ZIDENTIFIER",
      "ZNAME",
      "ZTITLE1",
      "ZTITLE2",
      "ZPARENT",
      "ZOWNER",
      "ZFOLDERTYPE",
      "ZMARKEDFORDELETION",
    ];
    const query = this.db.prepare(
      `SELECT ${this.select(fields)} FROM ZICCLOUDSYNCINGOBJECT n WHERE n.Z_ENT=?`
    );
    let bytes = 0;
    const budget = (row: AppleRow) => {
      if (flag(row.FIELD_LIMIT)) throw new Error("Apple Notes 账户/目录字段超过 64 KiB 预算");
      for (const value of Object.values(row))
        if (typeof value === "string") bytes += Buffer.byteLength(value);
      if (bytes > 32 * 1024 * 1024) throw new Error("Apple Notes 账户/目录元信息超过 32 MiB 预算");
    };
    const entity = this.entities.get("ICAccount");
    if (entity !== undefined)
      for (const row of query.iterate(entity) as Iterable<AppleRow>) {
        this.checkpoint();
        if (this.accounts.size >= 10_000) throw new Error("Apple Notes 账户元信息超过预算");
        budget(row);
        const pk = String(row.Z_PK);
        this.accounts.set(pk, {
          id: pk,
          uuid: text(row.ZIDENTIFIER),
          name: text(row.ZNAME) || text(row.ZTITLE2) || "Notes",
        });
      }
    const folderEntity = this.entities.get("ICFolder");
    if (folderEntity !== undefined)
      for (const row of query.iterate(folderEntity) as Iterable<AppleRow>) {
        this.checkpoint();
        if (this.folders.size >= 50_000) throw new Error("Apple Notes 目录元信息超过预算");
        budget(row);
        const pk = String(row.Z_PK);
        this.folders.set(pk, {
          id: pk,
          uuid: text(row.ZIDENTIFIER),
          title: text(row.ZTITLE2) || text(row.ZTITLE1) || "未命名目录",
          parent: id(row.ZPARENT),
          owner: id(row.ZOWNER),
          type: number(row.ZFOLDERTYPE) ?? 0,
          deleted: flag(row.ZMARKEDFORDELETION),
        });
      }
    const accountNames = new Map<string, number>(),
      folderNames = new Map<string, number>();
    for (const account of this.accounts.values())
      accountNames.set(account.name, (accountNames.get(account.name) ?? 0) + 1);
    for (const folder of this.folders.values()) {
      const key = JSON.stringify([folder.parent, folder.owner, folder.title]);
      folderNames.set(key, (folderNames.get(key) ?? 0) + 1);
    }
    for (const [key, count] of accountNames) if (count > 1) this.duplicateAccounts.add(key);
    for (const [key, count] of folderNames) if (count > 1) this.duplicateFolders.add(key);
  }
  sourceId(pk: string): string {
    return `${this.sourcePath}#note:${pk}`;
  }
  folder(folderId: unknown): AppleFolderPath {
    const key = id(folderId) ?? "",
      existing = this.paths.get(key);
    if (existing) return existing;
    const chain: Folder[] = [],
      visited = new Set<string>();
    let current = this.folders.get(key);
    while (current) {
      if (visited.has(current.id) || chain.length >= 64)
        throw new Error("Apple Notes 目录循环或超过层级预算");
      visited.add(current.id);
      chain.push(current);
      current = current.parent ? this.folders.get(current.parent) : undefined;
    }
    const skipped = chain.find(folder => folder.deleted || folder.type === 1 || folder.type === 3);
    const owner = chain
      .map(folder => folder.owner)
      .find(value => value && this.accounts.has(value));
    const account = owner
      ? this.accounts.get(owner)
      : this.accounts.size === 1
        ? [...this.accounts.values()][0]
        : undefined;
    const name = (value: string) =>
      value.replace(/[\\/]/g, "／").replace(/^\.{1,2}$/, "未命名目录");
    const path = chain
      .reverse()
      .filter(folder => !folder.uuid.startsWith("DefaultFolder"))
      .map(
        folder =>
          name(folder.title) +
          (this.duplicateFolders.has(JSON.stringify([folder.parent, folder.owner, folder.title]))
            ? ` (${folder.id})`
            : "")
      );
    if (this.accounts.size > 1 && account)
      path.unshift(
        name(account.name) + (this.duplicateAccounts.has(account.name) ? ` (${account.id})` : "")
      );
    let bytes = 256;
    for (const segment of path) bytes += 32 + segment.length * 2;
    if (bytes > 1024 * 1024 || this.pathBytes + bytes > 32 * 1024 * 1024)
      throw new Error("Apple Notes 派生目录路径超过元信息预算");
    this.pathBytes += bytes;
    const result = {
      path,
      account,
      skip: skipped ? (skipped.type === 3 ? "智能目录" : "回收站或已删除目录") : undefined,
    };
    this.paths.set(key, result);
    return result;
  }
  *notes(): Iterable<AppleRow> {
    const entity = this.entities.get("ICNote");
    if (entity === undefined) return;
    const sql = `SELECT ${this.select()},coalesce(octet_length(d.ZDATA),0) AS DATA_SIZE,CASE WHEN coalesce(octet_length(d.ZDATA),0)<=16777216 THEN d.ZDATA ELSE NULL END AS DATA FROM ZICCLOUDSYNCINGOBJECT n LEFT JOIN ZICNOTEDATA d ON d.ZNOTE=n.Z_PK WHERE n.Z_ENT=? ORDER BY n.Z_PK`;
    for (const row of this.db.prepare(sql).iterate(entity) as Iterable<AppleRow>) {
      this.checkpoint();
      yield row;
    }
  }
  attachment(uuid: string): AppleRow | undefined {
    const matches = this.index
      ?.prepare("SELECT id FROM ids WHERE kind='ICAttachment' AND uuid=? LIMIT 2")
      .all(uuid.toLowerCase()) as { id: string }[];
    if (matches.length > 1) throw new Error("Apple Notes 附件身份不唯一");
    return matches[0] ? this.record(matches[0].id, true) : undefined;
  }
  record(pk: string, blob = false): AppleRow | undefined {
    const extra =
      blob && this.objectColumns.has("ZMERGEABLEDATA1")
        ? ",octet_length(n.ZMERGEABLEDATA1) AS MERGE_SIZE,CASE WHEN octet_length(n.ZMERGEABLEDATA1)<=16777216 THEN n.ZMERGEABLEDATA1 ELSE NULL END AS MERGE_DATA"
        : "";
    const row = this.db
      .prepare(`SELECT ${this.select()}${extra} FROM ZICCLOUDSYNCINGOBJECT n WHERE n.Z_PK=?`)
      .get(BigInt(pk)) as AppleRow | undefined;
    if (row && flag(row.FIELD_LIMIT)) throw new Error("Apple Notes 附件字段超过 64 KiB 预算");
    return row;
  }
  noteForUuid(uuid: string): string | undefined {
    const matches = this.index
      ?.prepare("SELECT source_id FROM ids WHERE kind='ICNote' AND uuid=? LIMIT 2")
      .all(uuid.toLowerCase()) as { source_id: string }[];
    return matches.length === 1 ? matches[0].source_id : undefined;
  }
  accountForNote(row: AppleRow): Account | undefined {
    return (
      this.folder(row.ZFOLDER).account ??
      this.accounts.get(id(row.ZACCOUNT4) ?? id(row.ZACCOUNT3) ?? "")
    );
  }
  async close() {
    this.index?.close();
    this.db.close();
    await rm(this.indexPath, { force: true });
  }
}

export function appleSourceTime(...values: unknown[]): number | undefined {
  const available = values
    .map(number)
    .filter((value): value is number => value !== undefined && Number.isFinite(value));
  const value = available.find(value => value !== 0) ?? available[0];
  if (value === undefined) return undefined;
  const time = Math.round((value + 978307200) * 1000);
  return Number.isSafeInteger(time) && Math.abs(time) <= 8640000000000000 ? time : undefined;
}
