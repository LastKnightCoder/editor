import Database from "better-sqlite3";
import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { NativeImporter } from "../types";
import { readJsonObjects } from "../json-array";
import { convertRoamPage, validateRoamPage, type RoamBlock, type RoamTarget } from "./convert";

export default {
  id: "roam-json",
  async run(context) {
    const path = join(context.outputDirectory, randomUUID() + ".sqlite"),
      db = new Database(path);
    try {
      db.exec(
        "PRAGMA cache_size=-2048; PRAGMA mmap_size=0; PRAGMA temp_store=FILE; PRAGMA synchronous=OFF; CREATE TABLE pages(id INTEGER PRIMARY KEY,file TEXT NOT NULL,source_id TEXT NOT NULL UNIQUE,title TEXT NOT NULL,raw TEXT NOT NULL); CREATE INDEX titles ON pages(file,title); CREATE TABLE blocks(file TEXT NOT NULL,uid TEXT NOT NULL,source_id TEXT NOT NULL,text TEXT NOT NULL,ambiguous INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(file,uid));"
      );
      const insertPage = db.prepare("INSERT INTO pages(file,source_id,title,raw) VALUES(?,?,?,?)");
      const insertBlock = db.prepare(
        "INSERT INTO blocks(file,uid,source_id,text) VALUES(?,?,?,?) ON CONFLICT(file,uid) DO UPDATE SET ambiguous=1"
      );
      for (const input of context.inputs) {
        db.exec("BEGIN");
        try {
          let index = 0;
          for await (const value of readJsonObjects(
            createReadStream(input.disk, { highWaterMark: 65536 }),
            context.checkpoint
          )) {
            const page = validateRoamPage(value),
              sourceId = `${input.path}#page:${page.uid ? encodeURIComponent(page.uid) : `index-${index}`}`;
            insertPage.run(input.path, sourceId, page.title.normalize("NFC"), JSON.stringify(page));
            const stack: RoamBlock[] = [...(page.children ?? [])];
            while (stack.length) {
              context.checkpoint();
              const block = stack.pop()!;
              if (block.uid) insertBlock.run(input.path, block.uid, sourceId, block.string ?? "");
              stack.push(...(block.children ?? []));
            }
            context.progress(++index, 0);
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          context.checkpoint();
          await context.emit({
            kind: "diagnostic",
            sourceId: input.path,
            code: "roam-invalid",
            severity: "error",
            message: error instanceof Error ? error.message : "无法读取 Roam JSON 图谱",
          });
        }
      }
      const pageQuery = db.prepare(
        "SELECT source_id,title FROM pages WHERE file=? AND title=? LIMIT 2"
      );
      const blockQuery = db.prepare(
        "SELECT source_id,substr(text,1,256) AS text FROM blocks WHERE file=? AND uid=? AND ambiguous=0"
      );
      const total = (db.prepare("SELECT count(*) AS n FROM pages").get() as { n: number }).n;
      let done = 0;
      for (const record of db
        .prepare("SELECT file,source_id,raw FROM pages ORDER BY id")
        .iterate() as Iterable<{ file: string; source_id: string; raw: string }>) {
        context.checkpoint();
        const page = validateRoamPage(JSON.parse(record.raw));
        const converted = convertRoamPage(
          page,
          record.source_id,
          {
            page(title) {
              const matches = pageQuery.all(record.file, title.normalize("NFC")) as {
                source_id: string;
                title: string;
              }[];
              return matches.length === 1
                ? { sourceId: matches[0].source_id, text: matches[0].title }
                : undefined;
            },
            block(uid): RoamTarget | undefined {
              const match = blockQuery.get(record.file, uid) as
                | { source_id: string; text: string }
                | undefined;
              return match ? { sourceId: match.source_id, text: match.text } : undefined;
            },
          },
          context.checkpoint
        );
        await context.emit({
          kind: "document",
          sourceId: record.source_id,
          title: page.title,
          folder: record.file.split("/").slice(0, -1),
          body: { markdown: converted.markdown },
          tags: converted.tags,
          diagnostics: converted.diagnostics,
          metadata: {
            createdAt: page["create-time"] ?? undefined,
            updatedAt: page["edit-time"] ?? undefined,
            properties: {
              pageUid: page.uid ?? null,
              attributes: converted.attributes,
              createdBy: page["create-email"] ?? null,
              editedBy: page["edit-email"] ?? null,
            },
          },
        });
        context.progress(++done, total);
      }
    } finally {
      db.close();
      await rm(path, { force: true });
    }
  },
} satisfies NativeImporter;
