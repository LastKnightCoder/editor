// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build, createServer } from "vite";
import { chromium } from "@playwright/test";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { ReplicaStore } from "@tau/database-replication/store";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import CardTable from "../../main/modules/tables/card";
import RandomWalkTable from "../../main/modules/tables/random-walk";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { nativeResourcePort } from "./native-resource-port";
import { walkPolicies } from "./walk-fixture";
import type {} from "../../../../mobile/validation/replication/business-entry";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const logical = (db: Database.Database) =>
  db.prepare("SELECT row_key,baseline,materialized FROM replica_rows ORDER BY row_key").all();
const semantic = (db: Database.Database) => ({
  visits: db
    .prepare(
      "SELECT w.kind,d.document_id,w.seen_count,w.last_seen_time,w.muted FROM walk_visits w JOIN cards c ON w.kind='card' AND c.id=w.entity_id JOIN content_documents d ON d.content_id=c.content_id ORDER BY w.kind,d.document_id"
    )
    .safeIntegers(true)
    .all(),
  decks: db
    .prepare(
      "SELECT w.date,w.cursor,json_extract(j.value,'$.reason.type') reason,json_extract(j.value,'$.reason.days') days,d.document_id FROM walk_daily_decks w JOIN json_each(w.items) j LEFT JOIN cards c ON c.id=json_extract(j.value,'$.ref.id') LEFT JOIN content_documents d ON d.content_id=c.content_id ORDER BY w.date,j.key"
    )
    .safeIntegers(true)
    .all(),
});

it.runIf(process.env.TAU_WALK_BROWSER === "1")(
  "真实资料的漫步并发首次足迹累计不丢次数，牌堆与游标经故障重开保持同一快照",
  async () => {
    const material = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/mobile-resource-input-latest.json"),
        "utf8"
      )
    ) as { directory: string };
    const sourceFile = join(material.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile));
    const directory = resolve("../../output/replica-business/walk-browser", randomUUID());
    mkdirSync(directory, { recursive: true });
    const original = new Database(sourceFile, { readonly: true, fileMustExist: true }),
      file = join(directory, "main.db");
    await original.backup(file);
    original.close();
    const db = new Database(file);
    ensureMainSchema(db);
    db.pragma("foreign_keys=ON");
    const documents = db
      .prepare("SELECT content_id,document_id FROM content_documents ORDER BY document_id LIMIT 2")
      .all() as { content_id: number; document_id: string }[];
    if (documents.length !== 2) throw new Error("two actual documents required");
    const cards = documents.map(
      document => CardTable.buildCardFromContent(db, document.content_id).id
    );
    expect(
      db
        .prepare("SELECT count(*) FROM walk_visits WHERE kind='card' AND entity_id IN(?,?)")
        .pluck()
        .get(...cards)
    ).toBe(0);
    db.prepare("INSERT INTO walk_visits VALUES('card',?,100,7,0,1,1)").run(cards[0]);
    const policies = walkPolicies(db);
    const baseline = await ReplicaStore.open(
      new ReplicaDriver({}, file),
      { source: "library", epoch: "walk", actor: "mobile" },
      policies,
      undefined,
      undefined,
      desktopReplicaCodecs,
      { projector: contentReplicaProjection }
    );
    const checkpoint = baseline.checkpoint(),
      configuration = {
        sourceId: "library",
        generation: "generation",
        epoch: "walk",
        actor: "mobile",
        profileHash: baseline.profile.hash,
        tables: [
          ...new Set([
            ...Object.entries(policies)
              .filter(([, policy]) => policy.scope !== "local")
              .map(([name]) => name),
          ]),
        ]
          .filter(name => !name.startsWith("replica_"))
          .sort(),
      };
    baseline.close();
    const savedState = db.prepare("SELECT * FROM replica_state").get() as Record<string, unknown>;
    db.exec("DELETE FROM replica_state");
    const openNative = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: file },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = openNative();
    let desktop: ReplicaStore | undefined,
      full: ReplicaStore | undefined,
      sync: AutomaticReplicaSync | undefined,
      browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") }),
      site = join(directory, "site");
    await build({
      configFile: false,
      root: resolve("../mobile"),
      logLevel: "error",
      build: {
        outDir: site,
        rolldownOptions: { input: resolve("../mobile/validation/replication/business.html") },
      },
    });
    const server = await createServer({
      configFile: false,
      root: site,
      logLevel: "error",
      plugins: [
        {
          name: "native-walk-verification",
          configureServer(current) {
            current.middlewares.use((request, response, next) => {
              if (request.url !== "/replica-native") {
                next();
                return;
              }
              void (async () => {
                try {
                  let raw = "";
                  for await (const chunk of request) raw += String(chunk);
                  const result = await port.request(JSON.parse(raw));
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
    let calls = 0,
      faults = 0,
      reopens = 0;
    const markers: {
      date: string;
      nativeTime: number;
      target: string;
      mobile: unknown;
      desktop: unknown;
    }[] = [];
    try {
      await port.request({ action: "configure", configuration });
      const keys = Object.keys(savedState);
      db.prepare(
        `INSERT INTO replica_state(${keys.join(",")})VALUES(${keys.map(() => "?").join(",")})`
      ).run(...Object.values(savedState));
      await db.backup(join(directory, "baseline.db"));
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
          { projector: contentReplicaProjection, eventWindow: actor === "full" ? false : undefined }
        );
      };
      desktop = await create("desktop");
      full = await create("full");
      const peer = desktop,
        managed = managedReplicaDatabase(peer);
      sync = new AutomaticReplicaSync(
        peer,
        new LoopbackReplicaProvider(relay.url, relay.token),
        1,
        600000
      );
      await sync.start();
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === "string") throw new Error("walk server absent");
      browser = await chromium.launch({
        headless: true,
        channel: process.env.TAU_BROWSER_CHANNEL ?? "msedge",
      });
      const page = await browser.newPage(),
        errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/validation/replication/business.html`);
      await page.waitForFunction(() => Boolean(window.mobileBusiness), {}, { timeout: 30000 });
      await page.evaluate(input => window.mobileBusiness.open(input), {
        scope: { database: "library", configuration },
        options: { policies, maxBatches: 31, projections: ["content"] as const },
        relayToken: relay.token,
      });
      const flush = async () => {
        await page.evaluate(() => window.mobileBusiness.flush());
        await sync?.flush();
        await page.evaluate(() => window.mobileBusiness.flush());
      };
      const business = async (sql: string) => {
        calls++;
        return port.request({ action: "business", kind: "transaction", sql });
      };
      const remoteCards = documents.map(document =>
        Number(
          peer.driver.db
            .prepare(
              "SELECT c.id FROM cards c JOIN content_documents d ON d.content_id=c.content_id WHERE d.document_id=?"
            )
            .pluck()
            .get(document.document_id)
        )
      );
      for (let round = 0; round < 12; round++) {
        const target = round % 2,
          date = `2030-01-${String(round + 1).padStart(2, "0")}`,
          nativeTime = 2000000000000 + round;
        const mobileEntries = cards.map(id => ({
          ref: { kind: "card", id },
          reason: { type: "random" },
        }));
        const desktopEntries = [...remoteCards]
          .reverse()
          .map(id => ({ ref: { kind: "card", id }, reason: { type: "stale", days: round } }));
        const nativeSql = `INSERT INTO walk_visits(kind,entity_id,last_seen_time,seen_count,muted,create_time,update_time)VALUES('card',${cards[target]},${nativeTime},3,0,${nativeTime},${nativeTime}) ON CONFLICT(kind,entity_id) DO UPDATE SET seen_count=seen_count+3,last_seen_time=${nativeTime},update_time=${nativeTime};INSERT INTO walk_daily_decks VALUES('${date}','${JSON.stringify(mobileEntries)}',1,${nativeTime},${nativeTime});`;
        if (round % 4 === 0) {
          const count = db
            .prepare("SELECT seen_count FROM walk_visits WHERE kind='card' AND entity_id=?")
            .pluck()
            .get(cards[target]);
          await port.request({ action: "fail" });
          await expect(business(nativeSql)).rejects.toThrow("native capture fault");
          expect(
            db
              .prepare("SELECT seen_count FROM walk_visits WHERE kind='card' AND entity_id=?")
              .pluck()
              .get(cards[target])
          ).toBe(count);
          await port.request({ action: "resume" });
          faults++;
        }
        await business(nativeSql);
        managed.transaction(() => {
          RandomWalkTable.markSeen(managed, { kind: "card", id: remoteCards[target] });
          RandomWalkTable.markSeen(managed, { kind: "card", id: remoteCards[target] });
          managed
            .prepare("INSERT INTO walk_daily_decks VALUES(?,?,0,?,?)")
            .run(date, JSON.stringify(desktopEntries), 3000 + round, 3000 + round);
          if (round === 1) RandomWalkTable.mute(managed, { kind: "card", id: remoteCards[1] });
        })();
        await sync.flush();
        if (round % 4 === 1) {
          await port.request({
            action: "unmanaged",
            sql: "CREATE TEMP TRIGGER fail_walk_receive BEFORE UPDATE ON main.walk_visits BEGIN SELECT RAISE(ABORT,'walk receive fault');END",
          });
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "Native apply refused"
          );
          await port.request({ action: "unmanaged", sql: "DROP TRIGGER fail_walk_receive" });
          faults++;
        }
        if (round % 4 === 2) {
          await page.evaluate(() => window.mobileBusiness.arm("lost"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "acknowledgement lost"
          );
          faults++;
        }
        if (round === 7) {
          await page.evaluate(() => window.mobileBusiness.arm("crash"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "exited 95"
          );
          await expect(port.close()).rejects.toThrow("exited 95");
          port = openNative();
          reopens++;
          faults++;
        }
        await flush();
        if (round >= 1) {
          expect(
            db
              .prepare("SELECT muted FROM walk_visits WHERE kind='card' AND entity_id=?")
              .pluck()
              .get(cards[1])
          ).toBe(1);
          expect(
            peer.driver.db
              .prepare("SELECT muted FROM walk_visits WHERE kind='card' AND entity_id=?")
              .pluck()
              .get(remoteCards[1])
          ).toBe(1n);
        }
        for (const [connection, localCards] of [
          [db, cards],
          [peer.driver.db, remoteCards],
        ] as const) {
          const row = connection
            .prepare(
              "SELECT seen_count,last_seen_time FROM walk_visits WHERE kind='card' AND entity_id=?"
            )
            .safeIntegers(true)
            .get(localCards[target]) as { seen_count: bigint; last_seen_time: bigint };
          expect(row.seen_count).toBe(
            BigInt((target === 0 ? 7 : 0) + (Math.floor(round / 2) + 1) * 5)
          );
          expect(row.last_seen_time).toBe(BigInt(nativeTime));
          const deck = connection
            .prepare("SELECT items,cursor FROM walk_daily_decks WHERE date=?")
            .safeIntegers(false)
            .get(date) as { items: string; cursor: number };
          const values = JSON.parse(deck.items) as {
            ref: { id: number };
            reason: { type: string; days?: number };
          }[];
          if (values[0].reason.type === "random") {
            expect(values.map(item => item.ref.id)).toEqual([...localCards]);
            expect(deck.cursor).toBe(1);
          } else {
            expect(values.map(item => item.ref.id)).toEqual([...localCards].reverse());
            expect(
              values.every(item => item.reason.type === "stale" && item.reason.days === round)
            ).toBe(true);
            expect(deck.cursor).toBe(0);
          }
        }
        managed.transaction(() => RandomWalkTable.dailyAdvance(managed, { date, cursor: 2 }))();
        await flush();
        if (round === 5 || round === 9) {
          await port.request({ action: "reopen" });
          reopens++;
          await flush();
        }
        expect(logical(db)).toEqual(logical(peer.driver.db));
        expect(semantic(db)).toEqual(semantic(peer.driver.db));
        markers.push({
          date,
          nativeTime,
          target: documents[target].document_id,
          mobile: mobileEntries,
          desktop: desktopEntries,
        });
      }
      const historical = { kind: "card", id: 987654321 };
      await business("INSERT INTO walk_visits VALUES('card',987654321,999,1,1,999,999)");
      managed.transaction(() => RandomWalkTable.markSeen(managed, historical))();
      await flush();
      expect(
        db
          .prepare(
            "SELECT count(*) FROM walk_visits w LEFT JOIN cards c ON c.id=w.entity_id WHERE w.kind='card' AND c.id IS NULL"
          )
          .pluck()
          .get()
      ).toBe(2);
      for (const frame of [...peer.frames()].reverse()) {
        await full.receive(frame);
        await full.receive(frame);
      }
      full.reconcile();
      expect(logical(db)).toEqual(logical(full.driver.db));
      expect(semantic(db)).toEqual(semantic(full.driver.db));
      for (const connection of [db, peer.driver.db, full.driver.db]) {
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(0);
      expect(db.prepare("SELECT count(*) FROM replica_capture_parts").pluck().get()).toBe(0);
      expect(errors).toEqual([]);
      expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
      const diagnostics = await page.evaluate(() => window.mobileBusiness.diagnostics());
      await page.evaluate(() => window.mobileBusiness.close());
      await db.backup(join(directory, "final-native.db"));
      const report = {
        directory,
        sourceFile,
        sourceHash,
        documents,
        markers,
        rounds: 12,
        calls,
        faults,
        reopens,
        configuration,
        diagnostics,
        productionBrowser: true,
        existingCount: 7,
        incrementsPerRound: 5,
        scopedKinds: ["card", "article"],
        nativeDesktopAndFullReplayEqual: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/walk-browser-latest.json"),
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
