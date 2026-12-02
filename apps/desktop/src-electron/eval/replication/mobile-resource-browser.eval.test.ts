// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build, createServer } from "vite";
import { chromium } from "@playwright/test";
import schema from "@tau/db-schema/schema/main.sql?raw";
import declarations from "@tau/db-schema/schema/main/40_resource.replication";
import {
  compileReplicationProfile,
  replicaMetadataPolicies,
  type TablePolicy,
} from "@tau/db-schema/replication";
import { CHUNK_BYTES, type ChunkManifest } from "@tau/db-schema/sync-protocol";
import { ReplicaStore } from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { ReplicaResourceFiles } from "../../main/modules/database-replication/resource-files";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { nativeResourcePort } from "./native-resource-port";
import type {} from "../../../../mobile/validation/replication/resources-entry";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
it.runIf(process.env.TAU_MOBILE_RESOURCE_BROWSER === "1")(
  "实际移动自动宿主分页传输真实附件，坏片缺片及提交后退出重开仍逐字节收敛",
  async () => {
    const originals = (
      JSON.parse(
        readFileSync(resolve("../../output/replica-business/capture-resources-latest.json"), "utf8")
      ) as { originals: { file: string; hash: string }[] }
    ).originals;
    if (originals.length !== 4) throw new Error("four actual read-only resources required");
    for (const original of originals) expect(hash(readFileSync(original.file))).toBe(original.hash);
    const directory = resolve(
      "../../output/replica-business/mobile-resource-browser",
      randomUUID()
    );
    mkdirSync(join(directory, "inputs"), { recursive: true });
    const file = join(directory, "main.db"),
      db = new Database(file);
    db.exec(schema);
    db.pragma("foreign_keys=ON");
    db.exec(
      "INSERT INTO library_identity VALUES(1,'library','base',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1)"
    );
    const catalog = readReplicationCatalog(db),
      policies: Record<string, TablePolicy> = Object.fromEntries(
        catalog.map(table => [
          table.name,
          table.name === "resource_blobs" ? declarations.resource_blobs.policy : { scope: "local" },
        ])
      );
    const profile = await compileReplicationProfile(
      catalog,
      { ...policies, ...replicaMetadataPolicies },
      async bytes => hash(bytes)
    );
    const configuration = {
      sourceId: "library",
      generation: "generation",
      epoch: "mobile-resource-browser",
      actor: "mobile-resources",
      profileHash: profile.hash,
      tables: ["resource_blobs", "resource_local_files"],
    };
    const scope = { database: "library", configuration };
    const resourceScope = {
      expectedDatabaseName: "library",
      expectedGeneration: "generation",
      expectedSourceId: "library",
    };
    const openNative = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: file },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = openNative();
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
    const provider = new LoopbackReplicaProvider(relay.url, relay.token);
    let desktop: ReplicaStore | undefined,
      full: ReplicaStore | undefined,
      sync: AutomaticReplicaSync | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const site = join(directory, "site");
    await build({
      configFile: false,
      root: resolve("../mobile"),
      logLevel: "error",
      build: {
        outDir: site,
        rolldownOptions: { input: resolve("../mobile/validation/replication/resources.html") },
      },
    });
    const server = await createServer({
      configFile: false,
      root: site,
      logLevel: "error",
      plugins: [
        {
          name: "native-resource-bridge",
          configureServer(current) {
            current.middlewares.use((request, response, next) => {
              if (request.url !== "/replica-native") {
                next();
                return;
              }
              void (async () => {
                try {
                  let body = "";
                  for await (const chunk of request) body += String(chunk);
                  const result = await port.request(JSON.parse(body));
                  response.setHeader("content-type", "application/json");
                  response.end(JSON.stringify({ result }));
                } catch (error) {
                  response.statusCode = 500;
                  response.end(
                    JSON.stringify({
                      error: error instanceof Error ? error.message : String(error),
                    })
                  );
                }
              })();
            });
          },
        },
      ],
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: { "/objects": relay.url, "/changes": relay.url },
      },
    });
    const records: {
      reference: string;
      hash: string;
      bytes: number;
      origin: "mobile" | "desktop";
    }[] = [];
    let captureFaults = 0,
      crashes = 0,
      duplicateImports = 0;
    try {
      await port.request({ action: "configure", configuration });
      const baseline = await ReplicaStore.open(
        new ReplicaDriver({}, file),
        { source: "library", epoch: configuration.epoch, actor: configuration.actor },
        policies,
        undefined,
        undefined,
        desktopReplicaCodecs
      );
      const checkpoint = baseline.checkpoint();
      baseline.close();
      const create = async (actor: string) => {
        const driver = new ReplicaDriver({}, join(directory, `${actor}.db`));
        driver.db.exec(schema);
        return ReplicaStore.open(
          driver,
          { source: "library", epoch: configuration.epoch, actor },
          policies,
          checkpoint,
          undefined,
          desktopReplicaCodecs,
          { eventWindow: actor === "full" ? false : undefined }
        );
      };
      desktop = await create("desktop");
      full = await create("full");
      const sourceFiles = new ReplicaResourceFiles(
        desktop,
        join(directory, "desktop-files"),
        provider
      );
      sync = new AutomaticReplicaSync(desktop, provider, 1, 60000, check =>
        sourceFiles.sync(check)
      );
      await sync.start();
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === "string")
        throw new Error("resource browser server absent");
      browser = await chromium.launch({
        headless: true,
        channel: process.env.TAU_BROWSER_CHANNEL ?? "msedge",
      });
      const page = await browser.newPage(),
        errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/validation/replication/resources.html`);
      await page.waitForFunction(() => Boolean(window.resourceBrowser), {}, { timeout: 30000 });
      await page.evaluate(input => window.resourceBrowser.open(input), {
        scope,
        options: { policies, maxBatches: 16 },
        relayToken: relay.token,
      });
      await page.evaluate(() => window.resourceBrowser.pause());
      for (let round = 0; round < 24; round++) {
        const input = join(directory, "inputs", "same-path.bin");
        if (round < 4) {
          const original = originals[round];
          if (!original) throw new Error("original absent");
          copyFileSync(original.file, input);
        } else
          writeFileSync(
            input,
            Buffer.concat([
              Buffer.alloc(CHUNK_BYTES, 37),
              Buffer.from(`mobile-resource-browser-${round}-中文`),
            ])
          );
        const bytes = readFileSync(input),
          origin = round % 2 === 0 ? "mobile" : "desktop";
        let reference: string;
        if (origin === "mobile") {
          if (round % 6 === 0) {
            const count = db.prepare("SELECT count(*) FROM resource_blobs").pluck().get();
            await port.request({ action: "fail" });
            await expect(
              port.request({ action: "importResource", path: input, scope: resourceScope })
            ).rejects.toThrow("native capture fault");
            expect(db.prepare("SELECT count(*) FROM resource_blobs").pluck().get()).toBe(count);
            await port.request({ action: "resume" });
            captureFaults++;
          }
          reference = await port.request<string>({
            action: "importResource",
            path: input,
            scope: resourceScope,
          });
          if (round % 4 === 0) {
            await port.request({ action: "importResource", path: input, scope: resourceScope });
            duplicateImports++;
          }
        } else reference = await sourceFiles.importFile(input);
        records.push({ reference, hash: hash(bytes), bytes: bytes.length, origin });
      }
      await sync.flush();
      await page.evaluate(() => window.resourceBrowser.setMode("missing"));
      const absent = await page.evaluate(() => window.resourceBrowser.flush());
      expect(absent.status?.resources?.pending).toBeGreaterThan(0);
      await page.evaluate(() => window.resourceBrowser.setMode("corrupt"));
      let damaged = false;
      for (let pass = 0; pass < 6; pass++) {
        const result = await page.evaluate(() => window.resourceBrowser.flush());
        damaged ||= Boolean(result.status?.resources?.failed.length);
      }
      expect(damaged).toBe(true);
      const lateInput = join(directory, "inputs", "same-path.bin");
      const lateBytes = Buffer.concat([
        Buffer.alloc(CHUNK_BYTES, 37),
        Buffer.from("late resource upload acknowledgement"),
      ]);
      writeFileSync(lateInput, lateBytes);
      const lateReference = await port.request<string>({
        action: "importResource",
        path: lateInput,
        scope: resourceScope,
      });
      records.push({
        reference: lateReference,
        hash: hash(lateBytes),
        bytes: lateBytes.length,
        origin: "mobile",
      });
      await page.evaluate(() => window.resourceBrowser.setMode("lost-upload"));
      for (let pass = 0; pass < 7; pass++) {
        await page.evaluate(() => window.resourceBrowser.flush());
        await sync.flush();
      }
      await page.evaluate(() => window.resourceBrowser.setMode("normal"));
      const emptyInput = join(directory, "inputs", "empty.bin");
      writeFileSync(emptyInput, Buffer.alloc(0));
      const emptyReference = await sourceFiles.importFile(emptyInput);
      records.push({
        reference: emptyReference,
        hash: hash(Buffer.alloc(0)),
        bytes: 0,
        origin: "desktop",
      });
      await sync.flush();
      const settle = async () => {
        for (let pass = 0; pass < 8; pass++) {
          await page.evaluate(() => window.resourceBrowser.flush());
          await sync?.flush();
          const status = await page.evaluate(() => window.resourceBrowser.status());
          if (
            status?.resources?.pending === 0 &&
            sync?.status.resources?.pending === 0 &&
            status.resources.failed.length === 0 &&
            sync.status.resources.failed.length === 0
          )
            return;
        }
        throw new Error("resource host did not settle");
      };
      await settle();
      const idleBefore = await page.evaluate(() => window.resourceBrowser.diagnostics());
      for (let pageIndex = 0; pageIndex < 7; pageIndex++)
        await page.evaluate(() => window.resourceBrowser.flush());
      const idleAfter = await page.evaluate(() => window.resourceBrowser.diagnostics());
      expect(idleAfter.nativeChunkReads).toBe(idleBefore.nativeChunkReads);
      expect(idleAfter.uploadedBytes).toBe(idleBefore.uploadedBytes);
      const target = records.find(
        record => record.origin === "desktop" && record.bytes > CHUNK_BYTES
      );
      if (!target) throw new Error("multipart target absent");
      const id = target.reference.slice("tau-resource:".length);
      const manifest = JSON.parse(
        db.prepare("SELECT manifest FROM resource_blobs WHERE id=?").pluck().get(id) as string
      ) as ChunkManifest;
      const tail = manifest.chunks.at(-1);
      if (!tail) throw new Error("target tail absent");
      const forgetTarget = () => {
        rmSync(join(directory, "resource-cache", "blobs", `${id}.bin`), { force: true });
        rmSync(join(directory, "resource-cache", "chunks", `${tail.sha256}.part`), { force: true });
      };
      await page.evaluate(() => window.resourceBrowser.pause());
      forgetTarget();
      await page.evaluate(
        reference => window.resourceBrowser.armCrash("installChunk", reference),
        target.reference
      );
      let exited = false;
      for (let pass = 0; pass < 7 && !exited; pass++) {
        const result = await page.evaluate(() => window.resourceBrowser.flush());
        exited = Boolean(result.error);
      }
      expect(exited).toBe(true);
      await page.evaluate(() => window.resourceBrowser.pause());
      await expect(port.close()).rejects.toThrow("exited 96");
      port = openNative();
      crashes++;
      expect(
        readFileSync(join(directory, "resource-cache", "chunks", `${tail.sha256}.part`)).length
      ).toBe(tail.size);
      await settle();
      await page.evaluate(() => window.resourceBrowser.pause());
      rmSync(join(directory, "resource-cache", "blobs", `${id}.bin`), { force: true });
      await port.request({
        action: "unmanaged",
        sql: `DELETE FROM resource_local_files WHERE blob_id='${id}'`,
      });
      await page.evaluate(
        reference => window.resourceBrowser.armCrash("resolve", reference),
        target.reference
      );
      let receiptFailure: string | undefined;
      for (let pass = 0; pass < 7 && !receiptFailure; pass++) {
        const result = await page.evaluate(() => window.resourceBrowser.flush());
        receiptFailure = result.error;
      }
      expect(receiptFailure).toMatch(/native resource peer (exited 96|unavailable)/);
      await page.evaluate(() => window.resourceBrowser.pause());
      await expect(port.close()).rejects.toThrow("exited 96");
      port = openNative();
      crashes++;
      expect(hash(readFileSync(join(directory, "resource-cache", "blobs", `${id}.bin`)))).toBe(
        target.hash
      );
      expect(
        db.prepare("SELECT file_path FROM resource_local_files WHERE blob_id=?").pluck().get(id)
      ).toBe(join(directory, "resource-cache", "blobs", `${id}.bin`));
      await settle();
      await page.evaluate(() => window.resourceBrowser.pause());
      await page.evaluate(() => window.resourceBrowser.armBarrier());
      const blocked = page.evaluate(() => window.resourceBrowser.flush());
      await page.evaluate(() => window.resourceBrowser.waitBarrier());
      await page.evaluate(() => window.resourceBrowser.cancelBarrier());
      await blocked;
      await port.request({ action: "reopen" });
      await settle();
      for (const record of records) {
        const value = record.reference.slice("tau-resource:".length);
        const nativePath = join(directory, "resource-cache", "blobs", `${value}.bin`);
        const desktopPath = await sourceFiles.resolve(record.reference);
        if (!desktopPath) throw new Error("desktop attachment unavailable");
        expect(hash(readFileSync(nativePath))).toBe(record.hash);
        expect(hash(readFileSync(desktopPath))).toBe(record.hash);
      }
      await page.evaluate(() => window.resourceBrowser.flush());
      for (const frame of [...desktop.frames()].reverse()) {
        await full.receive(frame);
        await full.receive(frame);
      }
      full.reconcile();
      const logical = (connection: Database.Database) =>
        connection
          .prepare(
            "SELECT row_key,COALESCE(materialized,baseline) value FROM replica_rows ORDER BY row_key"
          )
          .all();
      expect(logical(db)).toEqual(logical(desktop.driver.db));
      expect(logical(db)).toEqual(logical(full.driver.db));
      expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(0);
      expect(db.prepare("SELECT count(*) FROM resource_local_files").pluck().get()).toBe(
        records.length
      );
      for (const original of originals)
        expect(hash(readFileSync(original.file))).toBe(original.hash);
      for (const connection of [db, desktop.driver.db, full.driver.db]) {
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      expect(errors).toEqual([]);
      const diagnostics = await page.evaluate(() => window.resourceBrowser.diagnostics());
      expect(diagnostics.missingParts).toBeGreaterThan(0);
      expect(diagnostics.corruptParts).toBeGreaterThan(0);
      expect(diagnostics.lostUploads).toBe(1);
      await page.evaluate(() => window.resourceBrowser.close());
      await db.backup(join(directory, "final-native.db"));
      const report = {
        directory,
        records,
        originals,
        captureFaults,
        duplicateImports,
        crashes,
        fileBytes: records.reduce((sum, row) => sum + row.bytes, 0),
        diagnostics,
        productionBrowser: true,
        automaticMobileResourceHost: true,
        missingAndBadPartsRecovered: true,
        committedPartsAndReceiptsSurviveCrash: true,
        canceledNativeRequestDrained: true,
        nativeDesktopAndFullReplayEqual: true,
        originalFilesUnchanged: true,
        idleDidNotReadChunksAgain: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/mobile-resource-browser-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      await sync?.stop();
      await browser?.close();
      await server.close();
      await relay.close();
      await port.close();
      desktop?.close();
      full?.close();
      if (db.open) db.close();
    }
  },
  900000
);
