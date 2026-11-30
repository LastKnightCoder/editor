import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { gzipSync } from "node:zlib";
import { Root } from "protobufjs";
import { descriptor } from "../vendor/descriptor";

type Value = string | number | bigint | Uint8Array | null;
interface FixtureDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...values: Value[]): unknown;
    get(...values: Value[]): Record<string, unknown> | undefined;
  };
  close(): void;
}
const { DatabaseSync } = createRequire(resolve(__dirname, "fixture.ts"))("node:sqlite") as {
  DatabaseSync: new (path: string) => FixtureDatabase;
};

// The SQLite envelope is constructed; note/table blobs retain their separately attributed provenance.
const schema = `CREATE TABLE Z_PRIMARYKEY(Z_ENT INTEGER,Z_NAME TEXT);
CREATE TABLE ZICCLOUDSYNCINGOBJECT(Z_PK INTEGER PRIMARY KEY,Z_ENT INTEGER,ZIDENTIFIER TEXT,ZTITLE1 TEXT,ZTITLE2 TEXT,ZNAME TEXT,ZFOLDER INTEGER,ZFOLDERTYPE INTEGER,ZPARENT INTEGER,ZOWNER INTEGER,ZACCOUNT3 INTEGER,ZACCOUNT4 INTEGER,ZMARKEDFORDELETION INTEGER,ZISPASSWORDPROTECTED INTEGER,ZISPINNED INTEGER,ZCREATIONDATE1 REAL,ZCREATIONDATE2 REAL,ZCREATIONDATE3 REAL,ZMODIFICATIONDATE1 REAL,ZALTTEXT TEXT,ZTOKENCONTENTIDENTIFIER TEXT,ZTITLE TEXT,ZURLSTRING TEXT,ZMEDIA INTEGER,ZNOTE INTEGER,ZTYPEUTI TEXT,ZFILENAME TEXT,ZGENERATION1 TEXT,ZMERGEABLEDATA1 BLOB,ZHANDWRITINGSUMMARY TEXT,ZFALLBACKIMAGEGENERATION TEXT,ZFALLBACKPDFGENERATION TEXT,ZSIZEWIDTH INTEGER,ZSIZEHEIGHT INTEGER);
CREATE TABLE ZICNOTEDATA(Z_PK INTEGER PRIMARY KEY,ZNOTE INTEGER,ZDATA BLOB);
CREATE INDEX note_data ON ZICNOTEDATA(ZNOTE); CREATE INDEX entities ON ZICCLOUDSYNCINGOBJECT(Z_ENT);`;
const types = Root.fromJSON(descriptor);
const document = types.lookupType("ciofecaforensics.NoteStoreProto");
const merging = types.lookupType("ciofecaforensics.MergableDataProto");
export const publicBlobs = resolve(
  __dirname,
  "../../../../../src/importers/__tests__/fixtures/upstream/apple-notes"
);
export const noteA = "11111111-1111-4111-8111-111111111111",
  noteB = "22222222-2222-4222-8222-222222222222";
export function encodeNote(parts: { text: string; [key: string]: unknown }[]): Buffer {
  const message = {
    document: {
      version: 1,
      note: {
        noteText: parts.map(part => part.text).join(""),
        attributeRun: parts.map(({ text, ...attributes }) => ({
          length: text.length,
          ...attributes,
        })),
      },
    },
  };
  return gzipSync(document.encode(document.create(message)).finish());
}

export async function createAppleFixture(
  directory: string,
  options: { public?: boolean; wal?: boolean } = {}
) {
  await mkdir(directory, { recursive: true });
  const file = join(directory, "NoteStore.sqlite"),
    db = new DatabaseSync(file);
  if (options.wal) {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  }
  db.exec(schema);
  for (const [index, name] of [
    "ICAccount",
    "ICFolder",
    "ICNote",
    "ICAttachment",
    "ICMedia",
  ].entries())
    db.prepare("INSERT INTO Z_PRIMARYKEY VALUES(?,?)").run(index + 1, name);
  let pk = 1;
  const insert = (entity: number, fields: Record<string, string | number | null | Uint8Array>) => {
    const id = pk++,
      keys = ["Z_PK", "Z_ENT", ...Object.keys(fields)];
    db.prepare(
      `INSERT INTO ZICCLOUDSYNCINGOBJECT(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`
    ).run(id, entity, ...Object.values(fields));
    return id;
  };
  const account = insert(1, { ZIDENTIFIER: "ACCOUNT-1", ZNAME: "Personal" });
  const folder = insert(2, {
    ZIDENTIFIER: "DefaultFolder-1",
    ZTITLE2: "Notes",
    ZFOLDERTYPE: 0,
    ZOWNER: account,
  });
  const work = insert(2, {
    ZIDENTIFIER: "WORK",
    ZTITLE2: "Work/2024",
    ZFOLDERTYPE: 0,
    ZPARENT: folder,
    ZOWNER: account,
  });
  const trash = insert(2, {
    ZIDENTIFIER: "TRASH",
    ZTITLE2: "Recently Deleted",
    ZFOLDERTYPE: 1,
    ZOWNER: account,
  });
  const ids = new Map<string, number>();
  const note = (
    uuid: string,
    title: string,
    data: Uint8Array | null,
    fields: Record<string, string | number | null> = {}
  ) => {
    const id = insert(3, {
      ZIDENTIFIER: uuid,
      ZTITLE1: title,
      ZFOLDER: work,
      ZCREATIONDATE1: 700000000,
      ZMODIFICATIONDATE1: 700000001,
      ZISPINNED: 0,
      ...fields,
    });
    if (data) db.prepare("INSERT INTO ZICNOTEDATA VALUES(?,?,?)").run(id, id, data);
    ids.set(uuid, id);
    return id;
  };
  const attach = (identifier: string, uti: string) => ({
    text: "\uFFFC\n",
    attachmentInfo: { attachmentIdentifier: identifier, typeUti: uti },
  });
  const a = note(
    noteA,
    "Stored A",
    encodeNote([
      { text: "Note A\n", paragraphStyle: { styleType: 0 } },
      {
        text: "待办\n",
        paragraphStyle: { styleType: 103, checklist: { done: 0, uuid: Buffer.alloc(16, 1) } },
      },
      {
        text: "完成\n",
        paragraphStyle: { styleType: 103, checklist: { done: 1, uuid: Buffer.alloc(16, 2) } },
      },
      { text: "**literal** :note[x] $$money$$\n", fontWeight: 3, underlined: 1 },
      { text: "B link\n", link: `applenotes:note/${noteB}` },
      attach("IMAGE", "public.png"),
      attach("FILE", "public.data"),
      attach("TABLE", "com.apple.notes.table"),
      attach("TAG", "com.apple.notes.inlinetextattachment.hashtag"),
      attach("LINK", "com.apple.notes.inlinetextattachment.link"),
      attach("URL", "public.url"),
      attach("DRAW", "com.apple.paper"),
      attach("SCAN", "com.apple.notes.gallery"),
      attach("MISSING", "public.jpeg"),
    ]),
    { ZISPINNED: 1 }
  );
  note(
    noteB,
    "Stored B",
    encodeNote([{ text: "Note B\n" }, { text: "A link", link: `applenotes:note/${noteA}` }])
  );
  note("LOCKED", "Locked", encodeNote([{ text: "secret should be skipped" }]), {
    ZISPASSWORDPROTECTED: 1,
  });
  note("TRASHED", "Trash", encodeNote([{ text: "trash should be skipped" }]), { ZFOLDER: trash });
  note("DELETED", "Deleted", encodeNote([{ text: "deleted should be skipped" }]), {
    ZMARKEDFORDELETION: 1,
  });
  note("NOT-DOWNLOADED", "Cloud only", null);
  note("MALFORMED", "Malformed", new Uint8Array([31, 139, 0]));
  const image = insert(5, { ZIDENTIFIER: "MEDIA-IMAGE", ZFILENAME: "cover.png" });
  const binary = insert(5, { ZIDENTIFIER: "MEDIA-FILE", ZFILENAME: "file.bin" });
  const scan = insert(5, { ZIDENTIFIER: "MEDIA-SCAN", ZFILENAME: "page.png" });
  const attachment = (
    uuid: string,
    uti: string,
    fields: Record<string, string | number | null | Uint8Array>
  ) => insert(4, { ZIDENTIFIER: uuid, ZTYPEUTI: uti, ZNOTE: a, ...fields });
  attachment("IMAGE", "public.png", { ZMEDIA: image });
  attachment("FILE", "public.data", { ZMEDIA: binary });
  attachment("TABLE", "com.apple.notes.table", {
    ZMERGEABLEDATA1: await readFile(join(publicBlobs, "table_formats_gzipped.bin")),
  });
  attachment("TAG", "com.apple.notes.inlinetextattachment.hashtag", { ZALTTEXT: "#测试标签" });
  attachment("LINK", "com.apple.notes.inlinetextattachment.link", {
    ZALTTEXT: "Note B",
    ZTOKENCONTENTIDENTIFIER: `applenotes:note/${noteB}`,
  });
  attachment("URL", "public.url", { ZTITLE: "Example", ZURLSTRING: "https://example.com" });
  attachment("DRAW", "com.apple.paper", {
    ZFALLBACKIMAGEGENERATION: "GEN",
    ZHANDWRITINGSUMMARY: "recognized words",
  });
  const scanData = merging
    .encode(
      merging.create({
        mergableDataObject: {
          mergeableDataObjectData: {
            mergeableDataObjectEntry: [
              {
                customMap: { type: 0, mapEntry: [{ key: 0, value: { stringValue: "SCAN-PAGE" } }] },
              },
            ],
          },
        },
      })
    )
    .finish();
  attachment("SCAN", "com.apple.notes.gallery", { ZMERGEABLEDATA1: gzipSync(scanData) });
  attachment("SCAN-PAGE", "public.png", { ZMEDIA: scan, ZSIZEWIDTH: 100, ZSIZEHEIGHT: 100 });
  if (options.public) {
    for (const name of [
      "simple_note_protobuf_gzipped.bin",
      "block_quotes_gzipped.bin",
      "color_formatting_gzipped.bin",
      "emoji_formatting_1_gzipped.bin",
      "emoji_formatting_2_gzipped.bin",
      "emoji_formatting_3_gzipped.bin",
      "html_gzipped.bin",
      "list_indents_gzipped.bin",
      "text_decorations_gzipped.bin",
      "url_gzipped.bin",
      "wide_characters_gzipped.bin",
    ])
      note("PUBLIC-" + name, name, await readFile(join(publicBlobs, name)));
  }
  // Valid constructed PNG test media; it is not claimed to be a captured device photo.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jr9sAAAAASUVORK5CYII=",
    "base64"
  );
  for (const path of [
    "Media/MEDIA-IMAGE/cover.png",
    "Media/MEDIA-SCAN/page.png",
    "FallbackImages/DRAW/GEN/FallbackImage.png",
  ]) {
    const target = join(directory, "Accounts/ACCOUNT-1", path);
    await mkdir(resolve(target, ".."), { recursive: true });
    await writeFile(target, png);
  }
  const binaryPath = join(directory, "Accounts/ACCOUNT-1/Media/MEDIA-FILE/file.bin");
  await mkdir(resolve(binaryPath, ".."), { recursive: true });
  await writeFile(binaryPath, new Uint8Array([1, 2, 3, 4, 5]));
  if (!options.wal) db.close();
  return {
    file,
    ids,
    folder: work,
    account,
    db: options.wal ? db : undefined,
    close: () => {
      if (options.wal) db.close();
    },
  };
}
