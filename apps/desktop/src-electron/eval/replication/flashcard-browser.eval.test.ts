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
import FlashcardTable from "../../main/modules/tables/flashcard";
import CardTable from "../../main/modules/tables/card";
import type { FlashcardReviewPayload } from "@/types";
import { fsrsElapsedDays, fsrsGradeOf, fsrsSchedule } from "@tau/shared/fsrs-schedule";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { nativeResourcePort } from "./native-resource-port";
import { flashcardPolicies, flashcardProjection } from "./flashcard-fixture";
import type {} from "../../../../mobile/validation/replication/business-entry";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const logical = (db: Database.Database) =>
  db.prepare("SELECT row_key,baseline,materialized FROM replica_rows ORDER BY row_key").all();
const semantic = (db: Database.Database) => ({
  cards: db
    .prepare(
      "SELECT d.name,f.prompt,f.review_count,f.due_time,f.last_review_time,f.memory_stability,f.memory_difficulty,f.status,f.suspended,f.reference_summary FROM flashcards f JOIN flashcard_decks d ON d.id=f.deck_id ORDER BY d.name,f.prompt"
    )
    .safeIntegers(true)
    .all(),
  reviews: db
    .prepare(
      "SELECT d.name,f.prompt,r.rating,r.notes,r.review_time,r.interval,r.stability,r.difficulty FROM flashcard_reviews r JOIN flashcards f ON f.id=r.card_id JOIN flashcard_decks d ON d.id=r.deck_id ORDER BY d.name,f.prompt,r.notes"
    )
    .safeIntegers(true)
    .all(),
  references: db
    .prepare(
      "SELECT d.name,f.prompt,r.title,c.document_id FROM flashcard_references r JOIN flashcards f ON f.id=r.card_id JOIN flashcard_decks d ON d.id=f.deck_id JOIN content_documents c ON c.content_id=r.content_id ORDER BY d.name,f.prompt,r.title"
    )
    .safeIntegers(true)
    .all(),
});

it.runIf(process.env.TAU_FLASHCARD_BROWSER === "1")(
  "真实资料副本的闪卡并发复习按逻辑历史重算，撤销暂停和原生确认故障不丢评分或覆盖排期",
  async () => {
    const material = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/mobile-resource-input-latest.json"),
        "utf8"
      )
    ) as { directory: string };
    const sourceFile = join(material.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile));
    const directory = resolve("../../output/replica-business/flashcard-browser", randomUUID());
    mkdirSync(directory, { recursive: true });
    const original = new Database(sourceFile, { readonly: true, fileMustExist: true }),
      file = join(directory, "main.db");
    await original.backup(file);
    original.close();
    const db = new Database(file);
    ensureMainSchema(db);
    db.pragma("foreign_keys=ON");
    for (const table of [
      "flashcard_decks",
      "flashcards",
      "flashcard_reviews",
      "flashcard_references",
    ])
      expect(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
    const documents = db
      .prepare("SELECT content_id,document_id FROM content_documents ORDER BY document_id LIMIT 2")
      .all() as { content_id: number; document_id: string }[];
    if (documents.length !== 2) throw new Error("two actual documents required");
    for (const document of documents) CardTable.buildCardFromContent(db, document.content_id);
    db.transaction(() => {
      const deck = FlashcardTable.createDeck(db, { name: "shared deck" });
      FlashcardTable.createFlashcard(db, {
        deckId: deck.id,
        type: "qa",
        prompt: [{ type: "paragraph", children: [{ type: "formatted", text: "shared question" }] }],
        data: { answer: "shared answer" },
        references: [
          { refType: "content", contentId: documents[0].content_id, title: "shared actual body" },
        ],
      });
    })();
    const policies = flashcardPolicies(db);
    const baseline = await ReplicaStore.open(
      new ReplicaDriver({}, file),
      { source: "library", epoch: "flashcards", actor: "mobile" },
      policies,
      undefined,
      undefined,
      desktopReplicaCodecs,
      { projector: flashcardProjection }
    );
    const checkpoint = baseline.checkpoint(),
      configuration = {
        sourceId: "library",
        generation: "generation",
        epoch: "flashcards",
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
          name: "native-flashcard-verification",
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
                  const input = JSON.parse(raw);
                  if (input.action === "endpoint" && input.payload?.request?.command === "commit") {
                    const check = new ReplicaDriver();
                    try {
                      const tables = [
                        ...new Set(
                          check
                            .inspect(Buffer.from(input.payload.request.bytes, "base64"))
                            .map(row => row.table)
                        ),
                      ];
                      const outside = tables.filter(
                        name => !configuration.tables.includes(name) && !name.startsWith("replica_")
                      );
                      if (outside.length)
                        throw new Error(`unconfigured install tables: ${outside.join(",")}`);
                    } finally {
                      check.close();
                    }
                  }
                  const result = await port.request(input);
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
      reopens = 0,
      collisions = 0;
    const markers: { origin: string; deck: string; document: string; deleted: boolean }[] = [];
    let undone = 0;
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
          { projector: flashcardProjection, eventWindow: actor === "full" ? false : undefined }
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
      if (!address || typeof address === "string") throw new Error("flashcard server absent");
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
        options: { policies, maxBatches: 31, projections: ["content", "flashcards"] as const },
        relayToken: relay.token,
      });
      const flush = async () => {
        await page.evaluate(() => window.mobileBusiness.flush());
        await sync?.flush();
        await page.evaluate(() => window.mobileBusiness.flush());
      };
      const nativeCall = async <T>(kind: string, request: unknown, method?: string) => {
        calls++;
        return port.request<T>({ action: "business", kind, request, method });
      };
      const nativeShared = () =>
        db
          .prepare(
            "SELECT f.id,f.deck_id FROM flashcards f JOIN flashcard_decks d ON d.id=f.deck_id WHERE d.name='shared deck'"
          )
          .get() as { id: number; deck_id: number };
      const desktopShared = () =>
        peer.driver.db
          .prepare(
            "SELECT f.id,f.deck_id FROM flashcards f JOIN flashcard_decks d ON d.id=f.deck_id WHERE d.name='shared deck'"
          )
          .safeIntegers(false)
          .get() as { id: number; deck_id: number };
      for (let round = 0; round < 12; round++) {
        const mobileDocument = documents[round % 2],
          remoteDocument = documents[(round + 1) % 2];
        const nativeDeck = await nativeCall<{ id: number }>(
          "flashcard",
          { name: `mobile deck ${round}` },
          "createDeck"
        );
        const nativeCard = await nativeCall<{ id: number }>(
          "flashcard",
          {
            deckId: nativeDeck.id,
            type: "qa",
            prompt: [
              {
                type: "paragraph",
                children: [{ type: "formatted", text: `mobile question ${round}` }],
              },
            ],
            data: { answer: `mobile answer ${round}` },
            references: [
              {
                refType: "content",
                contentId: mobileDocument.content_id,
                title: `mobile body ${round}`,
              },
            ],
          },
          "createCard"
        );
        let desktopCard = 0;
        managed.transaction(() => {
          const deck = FlashcardTable.createDeck(managed, { name: `desktop deck ${round}` });
          const body = Number(
            peer.driver.db
              .prepare("SELECT content_id FROM content_documents WHERE document_id=?")
              .pluck()
              .get(remoteDocument.document_id)
          );
          desktopCard = FlashcardTable.createFlashcard(managed, {
            deckId: deck.id,
            type: "qa",
            prompt: [
              {
                type: "paragraph",
                children: [{ type: "formatted", text: `desktop question ${round}` }],
              },
            ],
            data: { answer: `desktop answer ${round}` },
            references: [{ refType: "content", contentId: body, title: `desktop body ${round}` }],
          }).id;
        })();
        if (nativeCard.id === desktopCard) collisions++;
        const shared = nativeShared();
        const request = {
          cardId: shared.id,
          deckId: shared.deck_id,
          rating: round % 2 === 0 ? "normal" : "easy",
          notes: `mobile review ${round}`,
        };
        if (round % 4 === 0) {
          const count = db.prepare("SELECT count(*) FROM flashcard_reviews").pluck().get();
          await port.request({ action: "fail" });
          await expect(nativeCall("flashcardReview", request)).rejects.toThrow(
            "native capture fault"
          );
          expect(db.prepare("SELECT count(*) FROM flashcard_reviews").pluck().get()).toBe(count);
          await port.request({ action: "resume" });
          faults++;
        }
        await nativeCall("flashcardReview", request);
        managed.transaction(() => {
          const card = desktopShared();
          const review = FlashcardTable.submitReview(managed, {
            cardId: card.id,
            deckId: card.deck_id,
            rating: round % 2 === 0 ? "hard" : "normal",
            notes: `desktop review ${round}`,
          } as FlashcardReviewPayload);
          if (!review) throw new Error("desktop review absent");
        })();
        if (round % 4 === 0) {
          const card = desktopShared();
          const result = managed.transaction(() =>
            FlashcardTable.submitReview(managed, {
              cardId: card.id,
              deckId: card.deck_id,
              rating: "easy",
              notes: `undone review ${round}`,
            })
          )();
          if (!result) throw new Error("undo review absent");
          managed.transaction(() => FlashcardTable.undoReview(managed, result.undo))();
          undone++;
        }
        if (round === 3 || round === 8) {
          const card = desktopShared();
          managed.transaction(() =>
            FlashcardTable.updateFlashcard(managed, { id: card.id, status: "suspended" })
          )();
        }
        await sync.flush();
        if (round % 4 === 1) {
          await port.request({
            action: "unmanaged",
            sql: "CREATE TEMP TRIGGER fail_flashcard_receive BEFORE UPDATE ON main.flashcards BEGIN SELECT RAISE(ABORT,'flashcard receive fault');END",
          });
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "Native apply refused"
          );
          await port.request({ action: "unmanaged", sql: "DROP TRIGGER fail_flashcard_receive" });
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
        for (const connection of [db, peer.driver.db]) {
          const row = connection
            .prepare(
              "SELECT f.review_count,f.status FROM flashcards f JOIN flashcard_decks d ON d.id=f.deck_id WHERE d.name='shared deck'"
            )
            .safeIntegers(true)
            .get() as { review_count: bigint; status: string };
          expect(row.review_count).toBe(BigInt((round + 1) * 2));
          if (round === 3 || round === 8) expect(row.status).toBe("suspended");
        }
        if (round === 3 || round === 8) {
          const card = desktopShared();
          managed.transaction(() =>
            FlashcardTable.updateFlashcard(managed, { id: card.id, status: "review" })
          )();
          await flush();
        }
        if (round % 3 === 0) {
          const id = Number(
            peer.driver.db
              .prepare(
                "SELECT f.id FROM flashcards f JOIN flashcard_decks d ON d.id=f.deck_id WHERE d.name=?"
              )
              .pluck()
              .get(`desktop deck ${round}`)
          );
          managed.transaction(() => FlashcardTable.deleteFlashcard(managed, id))();
          await flush();
        }
        if (round === 5 || round === 9) {
          await port.request({ action: "reopen" });
          reopens++;
          await flush();
        }
        expect(logical(db)).toEqual(logical(peer.driver.db));
        expect(semantic(db)).toEqual(semantic(peer.driver.db));
        markers.push(
          {
            origin: "mobile",
            deck: `mobile deck ${round}`,
            document: mobileDocument.document_id,
            deleted: false,
          },
          {
            origin: "desktop",
            deck: `desktop deck ${round}`,
            document: remoteDocument.document_id,
            deleted: round % 3 === 0,
          }
        );
      }
      expect(collisions).toBeGreaterThan(0);
      const beforeTail = peer.driver.db
        .prepare(
          "SELECT memory_stability,memory_difficulty,last_review_time FROM flashcards WHERE id=?"
        )
        .safeIntegers(false)
        .get(desktopShared().id) as {
        memory_stability: number;
        memory_difficulty: number;
        last_review_time: number;
      };
      const nativeTail = nativeShared();
      await nativeCall("flashcardReview", {
        cardId: nativeTail.id,
        deckId: nativeTail.deck_id,
        rating: "easy",
        notes: "mobile-only tail",
      });
      await page.evaluate(() => window.mobileBusiness.flush());
      const tail = db
        .prepare(
          "SELECT memory_stability,memory_difficulty,last_review_time,review_count FROM flashcards WHERE id=?"
        )
        .get(nativeTail.id) as {
        memory_stability: number;
        memory_difficulty: number;
        last_review_time: number;
        review_count: number;
      };
      const expectedTail = fsrsSchedule(
        { stability: beforeTail.memory_stability, difficulty: beforeTail.memory_difficulty },
        fsrsElapsedDays(beforeTail.last_review_time, tail.last_review_time),
        fsrsGradeOf("easy")
      );
      expect(tail.review_count).toBe(25);
      expect(tail.memory_stability).toBe(expectedTail.stability);
      expect(tail.memory_difficulty).toBe(expectedTail.difficulty);
      await flush();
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
        collisions,
        configuration,
        diagnostics,
        productionBrowser: true,
        sourceFlashcardTablesInitiallyEmpty: true,
        sharedReviews: 25,
        localOnlyReviewNormalizedBeforePeerReceive: true,
        undone,
        nativeDesktopAndFullReplayEqual: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/flashcard-browser-latest.json"),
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
