import { expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import {
  ImporterRegistry,
  scanImportPlan,
  runImport,
  readImportReference,
  type ImporterDefinition,
} from "@tau/content-import";
import { importFromMarkdown } from "@/utils/markdown";
import { collectAssetUrls, mapAssetUrls } from "@/utils/content-transfer/assets";
import ContentImportTable from "../../../src-electron/main/modules/tables/content-import";
import {
  openImportTable,
  appendImportRows,
  closeImportTables,
  closeImportTable,
} from "../../../src-electron/main/services/import-table-stage";
import enex from "../enex.importer";
import csv from "../csv.importer";
import { openFixture } from "./source-fixture";

vi.mock("electron");
vi.mock("../../../src-electron/main/modules/video-note-index-queue");

it.runIf(process.env.TAU_IMPORT_STRESS === "1")(
  "imports large streamed ENEX and CSV through real source and business storage",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "tau-import-scale-"));
    const output = resolve("output/import-scale");
    await mkdir(output, { recursive: true });
    const notes = Number(process.env.TAU_IMPORT_STRESS_NOTES ?? 5000);
    const rows = Number(process.env.TAU_IMPORT_STRESS_ROWS ?? 200000);
    const attachmentBytes = Number(process.env.TAU_IMPORT_STRESS_ASSET_MIB ?? 128) * 1024 * 1024;
    const databasePath = join(directory, "main.db");
    const db = new Database(databasePath);
    db.exec(schema);
    const reports: unknown[] = [];
    const sample = () => ({
      heapMiB: process.memoryUsage().heapUsed / 1048576,
      rssMiB: process.memoryUsage().rss / 1048576,
    });
    let peakHeap = 0,
      peakRss = 0;
    const timer = setInterval(() => {
      const memory = sample();
      peakHeap = Math.max(peakHeap, memory.heapMiB);
      peakRss = Math.max(peakRss, memory.rssMiB);
    }, 50);
    const write = async (stream: ReturnType<typeof createWriteStream>, text: string) => {
      if (!stream.write(text)) await once(stream, "drain");
    };
    const end = async (stream: ReturnType<typeof createWriteStream>) => {
      stream.end();
      await once(stream, "finish");
    };
    try {
      const enexPath = join(directory, "large.enex");
      const stream = createWriteStream(enexPath);
      await write(stream, '<?xml version="1.0" encoding="UTF-8"?><en-export>');
      const paragraph = "复杂中文正文、emoji🙂，以及 Markdown 符号 * [ ]。 ".repeat(180);
      for (let index = 0; index < notes; index++) {
        await write(
          stream,
          `<note><title>笔记-${index}</title><content><![CDATA[<en-note><h2>第 ${index} 篇</h2><div>${paragraph}</div><ul style="--en-todo:true"><li style="--en-checked:false">待处理</li><li style="--en-checked:true">完成</li></ul></en-note>]]></content><tag>压测</tag></note>`
        );
      }
      const expectedHash = createHash("md5");
      for (let done = 0; done < attachmentBytes; done += 48 * 1024)
        expectedHash.update(Buffer.alloc(Math.min(48 * 1024, attachmentBytes - done), 117));
      const attachmentHash = expectedHash.digest("hex");
      // The attachment alone is larger than the per-document budget and is never buffered.
      await write(
        stream,
        `<note><title>超大附件</title><content><![CDATA[<en-note>附件流式读取<en-media type="application/octet-stream" hash="${attachmentHash}"/></en-note>]]></content><resource><data encoding="base64">`
      );
      const block = Buffer.alloc(48 * 1024, 117).toString("base64");
      for (let done = 0; done < attachmentBytes; done += 48 * 1024) {
        const size = Math.min(48 * 1024, attachmentBytes - done);
        await write(
          stream,
          size === 48 * 1024 ? block : Buffer.alloc(size, 117).toString("base64")
        );
      }
      await write(
        stream,
        "</data><mime>application/octet-stream</mime><resource-attributes><file-name>large.bin</file-name></resource-attributes></resource></note></en-export>"
      );
      await end(stream);
      const csvPath = join(directory, "large.csv"),
        csvStream = createWriteStream(csvPath);
      await write(csvStream, "名称,说明,状态\r\n");
      for (let index = 0; index < rows; index++)
        await write(
          csvStream,
          `记录-${index},"多行\n含""引号""，编号 ${index}",${index % 2 ? "完成" : "进行中"}\r\n`
        );
      await end(csvStream);
      const paragraphContract = await prepareContentContract("host.paragraph", {
        type: "paragraph",
        dataVersion: 1,
        kind: "block",
      });
      for (const [path, definition] of [
        [enexPath, enex],
        [csvPath, csv],
      ] as const) {
        const opened = await openFixture(path);
        const registry = new ImporterRegistry();
        registry.register("scale", definition as ImporterDefinition, new AbortController().signal);
        const startedAt = performance.now(),
          baseline = sample();
        try {
          const plan = await scanImportPlan({
            source: opened.host,
            reader: opened.source,
            registry,
            importerId: `scale:${definition.id}`,
            signal: new AbortController().signal,
            normalize: async body => ({
              content:
                "markdown" in body ? importFromMarkdown(body.markdown, ["yaml"]) : body.nodes,
            }),
            collectAssets: (content, contracts) => collectAssetUrls(content, undefined, contracts),
          });
          const scannedAt = performance.now();
          expect(plan.diagnostics).toEqual([]);
          let sequence = 0;
          const result = await runImport(
            plan,
            {
              target: "article",
              projectTitle: "",
              selected: new Set(plan.docs.map(doc => doc.key)),
              useSourceTags: true,
              importTables: true,
            },
            {
              mapAssets: (nodes, mapper, contracts) =>
                mapAssetUrls(nodes, mapper, { uploaded: true, contracts }),
              upload: async asset => {
                const reader = await opened.workspace.openReader(asset.location, asset.version);
                let total = 0;
                const hash = createHash("md5");
                for (;;) {
                  const chunk = await opened.workspace.readChunk(reader);
                  if (!chunk) break;
                  total += chunk.length;
                  hash.update(chunk);
                }
                expect(total).toBe(attachmentBytes);
                expect(hash.digest("hex")).toBe(attachmentHash);
                return "~/resources/scale";
              },
              createArticle: async input => {
                // Persist through the actual ownership transaction; the body normalization is
                // exercised separately by real-format regression and the production host run.
                const paragraph = {
                  type: "paragraph" as const,
                  collabId: `scale-${sequence++}`,
                  tauContract: paragraphContract.id,
                  children: [{ type: "formatted" as const, text: JSON.stringify(input.content) }],
                };
                const receipt = ContentImportTable.create(db, {
                  target: "article",
                  title: input.title,
                  tags: input.tags,
                  content: [paragraph],
                  contracts: { [paragraphContract.id]: paragraphContract.contract },
                });
                return receipt;
              },
              createCard: async () => {
                throw new Error("unexpected target");
              },
              createProject: async () => {
                throw new Error("unexpected target");
              },
              addProjectItem: async () => {
                throw new Error("unexpected target");
              },
              replaceContent: async () => {
                throw new Error("unexpected links");
              },
              createDatabaseStream: async input => {
                const stage = openImportTable(db, input);
                for await (const page of input.pages) appendImportRows(db, stage, page);
                return (await ContentImportTable.finishTable(db, stage)).id;
              },
            },
            {
              onProgress() {
                const memory = sample();
                peakHeap = Math.max(peakHeap, memory.heapMiB);
                peakRss = Math.max(peakRss, memory.rssMiB);
              },
            }
          );
          expect(result.stopped).toBeUndefined();
          if (definition.id === "enex") {
            expect(result.docCount).toBe(notes + 1);
            expect(result.assetCount).toBe(1);
          } else {
            const count = db
              .prepare(
                "SELECT json_array_length(t.rows) AS n FROM data_tables t JOIN database_item i ON i.data_table_id=t.id WHERE i.id=?"
              )
              .get(result.databaseIds[0]) as { n: number };
            expect(count.n).toBe(rows);
          }
          for (const doc of plan.docs)
            for (const url of doc.missingAssets)
              expect(readImportReference(url, "resource")).toBeUndefined();
          reports.push({
            format: definition.id,
            notes: result.docCount,
            rows: definition.id === "csv" ? rows : undefined,
            sourceBytes: (await stat(path)).size,
            scanSeconds: (scannedAt - startedAt) / 1000,
            writeSeconds: (performance.now() - scannedAt) / 1000,
            baseline,
            peakHeap,
            peakRss,
            end: sample(),
          });
          const persisted = db.prepare("SELECT count(*) AS n FROM articles").get() as { n: number };
          expect(persisted.n).toBe(notes + 1);
        } finally {
          await opened.host.close();
        }
      }
      const budgetStage = openImportTable(db, { title: "超额表格", headers: ["正文"] });
      const largeCell = "复杂数据".repeat(128 * 1024);
      let stagedRows = 0;
      try {
        expect(() => {
          for (; stagedRows < 128; stagedRows++) appendImportRows(db, budgetStage, [[largeCell]]);
        }).toThrow("存储预算");
        expect(stagedRows).toBeGreaterThan(0);
        expect(
          (db.prepare("SELECT count(*) AS n FROM database_item").get() as { n: number }).n
        ).toBe(1);
        reports.push({ format: "csv-storage-budget", stagedRows, rejectedBeforeCommit: true });
      } finally {
        closeImportTable(db, budgetStage);
      }
      const resource = db.prepare("SELECT count(*) AS n FROM content_documents").get() as {
        n: number;
      };
      expect(resource.n).toBe(notes + 1);
      peakRss = Math.max(peakRss, process.resourceUsage().maxRSS / 1024);
      expect(peakHeap).toBeLessThan(Number(process.env.TAU_IMPORT_STRESS_HEAP_MIB ?? 700));
      const report = {
        node: process.version,
        notes,
        rows,
        attachmentBytes,
        peakHeap,
        peakRss,
        reports,
      };
      await writeFile(
        join(output, `streamed-import-${notes}-${rows}.json`),
        JSON.stringify(report, null, 2)
      );
      console.log("IMPORT_STREAM_SCALE", JSON.stringify(report));
      // Verify the resulting database independently after checkpointing/reopening.
      db.pragma("wal_checkpoint(TRUNCATE)");
      const reopened = new Database(databasePath, { readonly: true });
      try {
        expect(
          (reopened.prepare("SELECT count(*) AS n FROM articles").get() as { n: number }).n
        ).toBe(notes + 1);
      } finally {
        reopened.close();
      }
    } finally {
      clearInterval(timer);
      closeImportTables(db);
      db.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  20 * 60_000
);
