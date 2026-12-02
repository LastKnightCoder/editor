import { expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getHeapStatistics } from "node:v8";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { ImporterRegistry, runImport, scanImportPlan } from "@tau/content-import";
import { fileAttachmentElementDefinition } from "@/editor-extensions/element-definitions";
import { collectAssetUrls, mapAssetUrls } from "@/utils/content-transfer/assets";
import ContentImportTable from "../../../src-electron/main/modules/tables/content-import";
import ContentTable from "../../../src-electron/main/modules/tables/content";
import { ImportHistory } from "../../../src-electron/main/services/import-history";
import keep from "../keep.importer";
import bear from "../bear.importer";
import { openFixture } from "./source-fixture";
import { convertKeep } from "../keep";

const boundary = vi.hoisted(() => ({ root: "" }));
vi.mock("electron");
vi.mock("../../../src-electron/main/modules/video-note-index-queue");
vi.mock("../../../src-electron/main/utils/PathUtil", async importOriginal => {
  const original =
    await importOriginal<typeof import("../../../src-electron/main/utils/PathUtil")>();
  return {
    default: class extends original.default {
      static getHomeDir() {
        return boundary.root;
      }
    },
  };
});

const isBear = process.env.TAU_BEAR_STRESS === "1";
it.runIf(process.env.TAU_KEEP_STRESS === "1" || isBear)(
  `imports large ${isBear ? "Bear SQLite" : "Keep"} bodies with bounded receipts, streams the shared resource and undoes every page`,
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "tau-keep-scale-"));
    boundary.root = join(directory, "home");
    const sourcePath = join(directory, "Takeout", "Keep");
    await mkdir(sourcePath, { recursive: true });
    const count = Number(
      process.env.TAU_SOURCE_STRESS_NOTES ?? process.env.TAU_KEEP_STRESS_NOTES ?? 5000
    );
    const assetBytes =
      Number(
        process.env.TAU_SOURCE_STRESS_ASSET_MIB ?? process.env.TAU_KEEP_STRESS_ASSET_MIB ?? 64
      ) * 1048576;
    const template = JSON.parse(
      await readFile(resolve(__dirname, "fixtures/upstream/keep/notes/Labelled note.json"), "utf8")
    );
    const body =
      (isBear
        ? "复杂正文和 emoji🙂，正文、来源身份和附件按记录处理。"
        : "复杂正文和 emoji🙂 :file-attachment{example} *字面文本*。"
      ).repeat(1024) + "\n\n尾段";
    const heapLimitMiB = getHeapStatistics().heap_size_limit / 1048576;
    let peakHeapMiB = 0,
      peakRssMiB = 0;
    const sample = () => {
      const memory = process.memoryUsage();
      peakHeapMiB = Math.max(peakHeapMiB, memory.heapUsed / 1048576);
      peakRssMiB = Math.max(peakRssMiB, memory.rss / 1048576);
    };
    const timer = setInterval(sample, 50);
    const db = new Database(join(directory, "main.sqlite"));
    db.exec(schema);
    const history = new ImportHistory(join(directory, "history.sqlite"));
    let opened: Awaited<ReturnType<typeof openFixture>> | undefined;
    try {
      expect(heapLimitMiB).toBeLessThanOrEqual(576);
      let resourcePathInSource = join(sourcePath, "shared.bin");
      if (isBear) {
        const applicationData = join(sourcePath, "Application Data");
        await mkdir(applicationData);
        const sourceDatabase = new Database(join(applicationData, "database.sqlite"));
        sourceDatabase.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-4096;
        CREATE TABLE ZSFNOTE(Z_PK INTEGER PRIMARY KEY,ZUNIQUEIDENTIFIER TEXT,ZTITLE TEXT,ZTEXT TEXT,ZCREATIONDATE REAL,ZMODIFICATIONDATE REAL,ZARCHIVED INTEGER,ZARCHIVEDDATE REAL,ZTRASHED INTEGER,ZTRASHEDDATE REAL,ZENCRYPTED INTEGER,ZPERMANENTLYDELETED INTEGER);
        CREATE TABLE ZSFNOTEFILE(Z_PK INTEGER PRIMARY KEY,ZNOTE INTEGER,ZPERMANENTLYDELETED INTEGER,ZUNUSED INTEGER,ZFILENAME TEXT,ZUNIQUEIDENTIFIER TEXT);`);
        try {
          const note = sourceDatabase.prepare(
            "INSERT INTO ZSFNOTE VALUES(?,?,?,?,1.0004,2.9996,0,NULL,0,NULL,0,0)"
          );
          const attachment = sourceDatabase.prepare(
            "INSERT INTO ZSFNOTEFILE VALUES(?,?,0,0,'shared.bin','ASSET')"
          );
          sourceDatabase.transaction(() => {
            for (let index = 0; index < count; index++) {
              note.run(
                index + 1,
                `NOTE-${index}`,
                `Keep-${index}`,
                `${index}\n${body}\n\n[附件](shared.bin)`
              );
              attachment.run(index + 1, index + 1);
            }
          })();
        } finally {
          sourceDatabase.close();
        }
        const assets = join(sourcePath, "Local Files", "ASSET");
        await mkdir(assets, { recursive: true });
        resourcePathInSource = join(assets, "shared.bin");
      } else
        for (let index = 0; index < count; index++)
          await writeFile(
            join(sourcePath, `${index}.json`),
            JSON.stringify({
              ...template,
              title: `Keep-${index}`,
              textContent: `${index}\n${body}`,
              attachments: [{ filePath: "shared.bin", mimetype: "application/octet-stream" }],
            })
          );
      const stream = createWriteStream(resourcePathInSource);
      const expectedHash = createHash("sha256");
      for (let done = 0; done < assetBytes; done += 65536) {
        const bytes = Buffer.alloc(Math.min(65536, assetBytes - done), 117);
        expectedHash.update(bytes);
        if (!stream.write(bytes)) await once(stream, "drain");
      }
      stream.end();
      await once(stream, "finish");
      opened = await openFixture(sourcePath);
      const workspace = opened.workspace;
      const sourceBytes = opened.host.entries?.reduce((total, entry) => total + entry.size, 0) ?? 0;
      const registry = new ImporterRegistry();
      const signal = new AbortController().signal;
      registry.register("scale", isBear ? bear : keep, signal);
      const contract = await prepareContentContract("host.paragraph", {
        type: "paragraph",
        kind: "block",
        dataVersion: 1,
      });
      const fileContract = await prepareContentContract(
        "host.file-attachment",
        fileAttachmentElementDefinition
      );
      const contracts = {
        [contract.id]: contract.contract,
        [fileContract.id]: fileContract.contract,
      };
      const started = performance.now();
      const plan = await scanImportPlan({
        source: opened.host,
        reader: opened.source,
        registry,
        importerId: isBear ? "scale:bear" : "scale:google-keep",
        signal,
        normalize: async input => {
          if (!("nodes" in input)) throw new Error("Expected native source body");
          return {
            content: input.nodes.map(node => ({
              ...node,
              tauContract: node.type === "paragraph" ? contract.id : fileContract.id,
            })),
            contracts,
          };
        },
        collectAssets: (content, contracts) => collectAssetUrls(content, undefined, contracts),
        onProgress: sample,
      });
      const scanned = performance.now();
      expect(plan.docs).toHaveLength(count);
      expect(plan.assets.size).toBe(1);
      expect(plan.diagnostics).toEqual([]);
      const sourceId = ContentImportTable.identity(db),
        runId = isBear ? "bear-scale" : "keep-scale";
      history.begin(runId, sourceId);
      let sequence = 0;
      const unexpected = async (): Promise<never> => {
        throw new Error("Unexpected target or cross-link");
      };
      const result = await runImport(
        plan,
        {
          target: "article",
          projectTitle: "",
          selected: new Set(plan.docs.map(doc => doc.key)),
          useSourceTags: true,
          importTables: false,
        },
        {
          mapAssets: (content, mapper, contracts) =>
            mapAssetUrls(content, mapper, { uploaded: true, contracts }),
          upload: asset =>
            workspace.copyAsset(asset.location, asset.fileName, false, asset.version),
          createArticle: async input =>
            db.transaction(() => {
              // The large plain paragraphs use the real business snapshot and metadata transaction.
              const content = input.content.map(node =>
                node.type === "paragraph"
                  ? { ...node, tauContract: contract.id, collabId: `keep-${sequence++}` }
                  : node
              );
              const receipt = ContentImportTable.create(db, {
                ...input,
                target: "article",
                content,
              });
              expect(Object.hasOwn(receipt, "content")).toBe(false);
              history.add(runId, receipt);
              return receipt;
            })(),
          createCard: unexpected,
          createProject: unexpected,
          addProjectItem: unexpected,
          replaceContent: unexpected,
          createDatabaseStream: unexpected,
        },
        { signal, onProgress: sample }
      );
      const written = performance.now();
      expect(result.stopped).toBeUndefined();
      expect(result.docCount).toBe(count);
      expect(result.assetCount).toBe(1);
      expect(result.warnings).toEqual([]);
      expect(
        db
          .prepare("SELECT count(*) AS n FROM content_import_origins WHERE created_at=?")
          .get(isBear ? 978307201000 : Math.floor(template.createdTimestampUsec / 1000))
      ).toEqual({ n: count });
      const first = db.prepare("SELECT content_id FROM articles WHERE title='Keep-0'").get() as {
        content_id: number;
      };
      const stored = ContentTable.getContentById(db, first.content_id);
      expect(JSON.stringify(stored?.content)).toContain("尾段");
      const resourceDirectory = join(boundary.root, ".editor", "resources");
      const resources = await readdir(resourceDirectory);
      expect(resources).toHaveLength(1);
      const resourcePath = join(resourceDirectory, resources[0]);
      expect((await stat(resourcePath)).size).toBe(assetBytes);
      const actualHash = createHash("sha256");
      for await (const chunk of createReadStream(resourcePath)) actualHash.update(chunk);
      expect(actualHash.digest("hex")).toBe(expectedHash.digest("hex"));
      let removed = 0;
      for (;;) {
        const page = history.page(runId, sourceId, 0);
        if (!page.length) break;
        for (const entry of page) {
          expect(JSON.stringify(entry.receipt).length).toBeLessThan(1024);
          ContentImportTable.undo(db, entry.receipt);
          history.remove(runId, entry.id);
          removed++;
        }
        sample();
      }
      expect(removed).toBe(count);
      expect(history.count(runId, sourceId)).toBe(0);
      expect(db.prepare("SELECT count(*) AS n FROM articles").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT count(*) AS n FROM content_import_origins").get()).toEqual({
        n: 0,
      });
      sample();
      const output = resolve("output/import-scale");
      await mkdir(output, { recursive: true });
      const report = {
        count,
        sourceBytes,
        generatedFrom: isBear
          ? "upstream Core Data schema; generated capacity workload"
          : "authentic Keep Labelled note.json",
        bodyBytes: Buffer.byteLength(body),
        assetBytes,
        heapLimitMiB,
        peakHeapMiB,
        peakRssMiB,
        maxRssMiB: process.resourceUsage().maxRSS / 1024,
        scanSeconds: (scanned - started) / 1000,
        writeSeconds: (written - scanned) / 1000,
        undoSeconds: (performance.now() - written) / 1000,
      };
      await writeFile(
        join(output, `${isBear ? "bear" : "keep"}-${count}.json`),
        JSON.stringify(report, null, 2)
      );
      console.log(JSON.stringify(report));
      expect(peakHeapMiB).toBeLessThan(490);
    } finally {
      clearInterval(timer);
      opened?.workspace.close();
      history.close();
      db.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  900_000
);

it.runIf(process.env.TAU_LITERAL_STRESS === "1")(
  "keeps punctuation-dense rich text bounded under the actual worker heap cap",
  async () => {
    expect(getHeapStatistics().heap_size_limit / 1048576).toBeLessThanOrEqual(576);
    const literal = ":$".repeat(2 * 1024 * 1024),
      started = performance.now();
    const result = convertKeep(
      {
        title: "Literal pressure",
        createdTimestampUsec: 1000000,
        userEditedTimestampUsec: 2000000,
        textContentHtml: `<p>${literal}</p>`,
      },
      "literal.json",
      { kind: "files" },
      new Set()
    );
    if (!("kind" in result) || !("nodes" in result.body)) throw new Error("Expected native body");
    const text = result.body.nodes
      .flatMap(node =>
        "children" in node
          ? node.children.flatMap(child => ("text" in child ? [child.text] : []))
          : []
      )
      .join("");
    expect(createHash("sha256").update(text).digest("hex")).toBe(
      createHash("sha256").update(literal).digest("hex")
    );
    const output = resolve("output/import-scale");
    await mkdir(output, { recursive: true });
    const report = {
      bytes: Buffer.byteLength(literal),
      heapLimitMiB: getHeapStatistics().heap_size_limit / 1048576,
      heapAfterMiB: process.memoryUsage().heapUsed / 1048576,
      maxRssMiB: process.resourceUsage().maxRSS / 1024,
      seconds: (performance.now() - started) / 1000,
    };
    await writeFile(join(output, "literal-rich-text.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  },
  120_000
);
