// @vitest-environment node
import { expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { createServer, build } from "vite";
import { chromium } from "@playwright/test";
import metadata from "@tau/db-schema/schema/main/54_replication.sql?raw";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import type { TablePolicy } from "@tau/db-schema/replication";
import { startLocalReplicaRelay } from "../../main/modules/database-replication/local-relay";
import { nativeResourcePort } from "./native-resource-port";
import type { BrowserReplicaFixture } from "../../../../mobile/validation/replication/browser-entry";

it.runIf(process.env.TAU_WASM_BROWSER === "1")(
  "实际Chromium运行WASM规划器并确认Rust原生捕获，三端HTTP和完整重放保留并发输入",
  async () => {
    const directory = resolve("../../output/replica-business/wasm-browser", randomUUID());
    mkdirSync(directory, { recursive: true });
    const productionBuild = process.env.TAU_WASM_BROWSER_PRODUCTION === "1";
    const site = productionBuild ? join(directory, "site") : resolve("../mobile");
    if (productionBuild)
      await build({
        configFile: false,
        root: resolve("../mobile"),
        logLevel: "error",
        build: {
          outDir: site,
          rolldownOptions: { input: resolve("../mobile/validation/replication/index.html") },
        },
      });
    const schema = `${metadata};CREATE TABLE library_identity(id INTEGER PRIMARY KEY,source_id TEXT NOT NULL);INSERT INTO library_identity VALUES(1,'library');CREATE TABLE schema_meta(key TEXT PRIMARY KEY NOT NULL,value TEXT NOT NULL);INSERT INTO schema_meta VALUES('local_generation','generation');CREATE TABLE browser_facts(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT NOT NULL,score INTEGER NOT NULL,note TEXT NOT NULL,bytes BLOB,wide INTEGER);CREATE TABLE browser_refs(id INTEGER PRIMARY KEY AUTOINCREMENT,owner INTEGER NOT NULL REFERENCES browser_facts(id));`;
    const ownedSchema =
      schema +
      "CREATE TABLE browser_owned(owner INTEGER PRIMARY KEY REFERENCES browser_facts(id) ON DELETE CASCADE,native_note TEXT NOT NULL DEFAULT '',remote_note TEXT NOT NULL DEFAULT '');";
    const file = join(directory, "main.db"),
      db = new Database(file);
    db.exec(ownedSchema);
    db.exec("INSERT INTO browser_facts(label,score,note)VALUES('initial',0,'initial')");
    db.exec("INSERT INTO browser_owned(owner)VALUES(1)");
    db.exec(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1024) INSERT INTO browser_facts(label,score,note,bytes,wide) SELECT 'baseline-'||i,i,'paged checkpoint',x'BEEF',9007199254740993 FROM n"
    );
    const policies: Record<string, TablePolicy> = Object.fromEntries(
      readReplicationCatalog(db).map(table => [
        table.name,
        table.name.startsWith("browser_") ? {} : { scope: "local" },
      ])
    );
    const baseline = await ReplicaStore.open(
      new ReplicaDriver({}, db),
      { source: "library", epoch: "browser", actor: "native-browser" },
      policies
    );
    const configuration = {
      sourceId: "library",
      generation: "generation",
      epoch: "browser",
      actor: "native-browser",
      profileHash: baseline.profile.hash,
      tables: baseline.profile.tables.map(table => table.name),
    };
    const state = db.prepare("SELECT * FROM replica_state").get() as Record<string, unknown>;
    db.exec("DELETE FROM replica_state");
    const openNative = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: file },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = openNative();
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
    const server = await createServer({
      configFile: false,
      root: site,
      logLevel: "error",
      plugins: [
        {
          name: "native-replica-validation",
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
                  const input = JSON.parse(body) as { action?: string };
                  let result: unknown;
                  if (input.action === "reopen") {
                    await port.close().catch(error => {
                      if (!(error instanceof Error) || !error.message.includes("exited 95"))
                        throw error;
                    });
                    port = openNative();
                    result = true;
                  } else result = await port.request(input);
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
        fs: { allow: [resolve("../..")] },
        proxy: { "/objects": relay.url, "/changes": relay.url },
      },
      optimizeDeps: {
        entries: [resolve("../mobile/validation/replication/index.html")],
        exclude: ["@sqlite.org/sqlite-wasm"],
        include: ["@tau/collaboration/replication"],
      },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      await port.request({ action: "configure", configuration });
      const keys = Object.keys(state);
      db.prepare(
        `INSERT INTO replica_state(${keys.join(",")})VALUES(${keys.map(() => "?").join(",")})`
      ).run(...Object.values(state));
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === "string")
        throw new Error("browser validation server absent");
      browser = await chromium.launch({
        headless: true,
        channel: process.env.TAU_BROWSER_CHANNEL ?? "msedge",
      });
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/validation/replication/index.html`);
      await page.waitForFunction(
        () => typeof window.runReplicationBrowser === "function",
        {},
        { timeout: 30000 }
      );
      const fixture: BrowserReplicaFixture = {
        configuration,
        policies,
        schema: ownedSchema,
        relayToken: relay.token,
      };
      const result = await page.evaluate(value => window.runReplicationBrowser(value), fixture);
      expect(errors).toEqual([]);
      expect(result.writes).toBe(32);
      expect(result.faults).toBe(4);
      expect(result.nativeEvents).toBe("32");
      expect(result.planner.tailBatches).toBeGreaterThan(0);
      expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(0n);
      expect(db.prepare("SELECT score FROM browser_facts WHERE id=1").pluck().get()).toBe(74n);
      expect(result.receive.nativeHttpAndFullReplayEqual).toBe(true);
      expect(result.receive.crashes).toBe(2);
      expect(result.worker.runtime).toBe("dedicated-worker");
      expect(result.worker.heartbeatTicks).toBeGreaterThan(0);
      expect(result.worker.checkpointPages).toBeGreaterThan(1);
      expect(result.lifecycle.pauseResumeAndFullReplayEqual).toBe(true);
      for (const peer of result.peerImages)
        writeFileSync(join(directory, `${peer.actor}.db`), Buffer.from(peer.image, "base64"));
      const report = {
        directory,
        productionBuild,
        ...Object.fromEntries(Object.entries(result).filter(([key]) => key !== "peerImages")),
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/wasm-browser-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      await browser?.close();
      await server.close();
      await relay.close();
      await port.close();
      if (db.open) baseline.close();
    }
  },
  480000
);
