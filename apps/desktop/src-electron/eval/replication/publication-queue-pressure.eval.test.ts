import { afterEach, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { ReplicaCheckpoint } from "@tau/db-schema/replication";
import type { ReplicaStore } from "@tau/database-replication/store";
import { referencedPublicationScopes } from "@tau/database-replication/publication-queue";
import { peer, policies, visible } from "./fixture";

const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});

async function create(path: string, actor: string, checkpoint?: ReplicaCheckpoint) {
  const store = await peer(checkpoint, path, actor, {
    initialize: db => {
      db.exec(
        "CREATE TABLE IF NOT EXISTS preparation_ready(note_id INTEGER PRIMARY KEY,ready INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS feature(id INTEGER PRIMARY KEY AUTOINCREMENT,note_id INTEGER NOT NULL REFERENCES notes(id),value TEXT NOT NULL)"
      );
      for (let id = 1; id <= 64; id++)
        db.prepare("INSERT OR IGNORE INTO preparation_ready VALUES(?,0)").run(id);
      if (!checkpoint && !db.prepare("SELECT 1 FROM notes").get()) {
        const insert = db.prepare("INSERT INTO notes(id,title,body) VALUES(?,?,'v0')");
        for (let id = 1; id <= 64; id++) insert.run(id, `document-${id}`);
      }
    },
    policies: { ...policies, preparation_ready: { scope: "local" } },
    storeOptions: {
      publicationPolicy: db => ({
        scopes: (event, current) => referencedPublicationScopes(event, current, "notes"),
        ready: scope => {
          const ref: unknown = JSON.parse(scope);
          if (!Array.isArray(ref) || ref.length !== 3) throw new Error("压力范围损坏");
          return Boolean(
            db
              .prepare(
                "SELECT r.ready FROM replica_identity i JOIN preparation_ready r ON r.note_id=CAST(json_extract(i.local_key,'$[0].value') AS INTEGER) WHERE i.table_name=? AND i.global_key=? AND i.birth=?"
              )
              .pluck()
              .get(...ref)
          );
        },
      }),
    },
  });
  stores.push(store);
  return store;
}

it.runIf(process.env.TAU_PUBLICATION_QUEUE_STRESS === "1")(
  "自动等待队列在复杂冷写、重开、回滚和封存故障后不漏传也不呈现中间正文",
  async () => {
    const directory = resolve(
      "../../output/replica-business/publication-queue-pressure",
      crypto.randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const sourcePath = join(directory, "source.db");
    let source = await create(sourcePath, "automatic-pressure");
    const target = await create(join(directory, "target.db"), "receiver", source.checkpoint());
    let rollbacks = 0,
      restarts = 0,
      attempts = 0;
    for (let id = 1; id <= 64; id++) {
      if (id % 8 === 0) await setImmediate();
      for (let round = 1; round <= 4; round++) {
        attempts++;
        if (attempts % 13 === 0) {
          const before = source.driver.db
            .prepare("SELECT body FROM notes WHERE id=?")
            .pluck()
            .get(id);
          source.driver.db.exec(
            "CREATE TRIGGER reject_queue_capture BEFORE INSERT ON replica_publication_pending BEGIN SELECT RAISE(ABORT,'capture-fault'); END;"
          );
          expect(() =>
            source.write(db =>
              db.prepare("UPDATE notes SET body=? WHERE id=?").run(`v${round}`, id)
            )
          ).toThrow("capture-fault");
          expect(
            source.driver.db.prepare("SELECT body FROM notes WHERE id=?").pluck().get(id)
          ).toBe(before);
          source.driver.db.exec("DROP TRIGGER reject_queue_capture");
          rollbacks++;
        }
        source.write(db => db.prepare("UPDATE notes SET body=? WHERE id=?").run(`v${round}`, id));
      }
      source.write(db =>
        db.prepare("INSERT INTO feature(note_id,value) VALUES(?,?)").run(id, `feature-${id}`)
      );
      source.write(db =>
        db.prepare("INSERT INTO folders(title) VALUES(?)").run(`independent-${id}`)
      );
      if (id % 8 === 0) {
        source.close();
        source = await create(sourcePath, "automatic-pressure");
        restarts++;
      }
    }
    const check = () =>
      expect(
        target.driver.db.prepare("SELECT title,body FROM notes WHERE body NOT IN('v0','v4')").all()
      ).toEqual([]);
    const receive = async () => {
      const frames = source.frames().reverse();
      for (const [at, frame] of frames.entries()) {
        if (at % 16 === 0) await setImmediate();
        expect(await target.receive(frame)).toBe("known");
        target.reconcile();
        check();
      }
    };
    for (let pass = 0; pass < 24; pass++) source.flushPublications();
    await receive();
    expect(target.driver.db.prepare("SELECT COUNT(*) FROM folders").pluck().get()).toBe(64n);
    expect(target.driver.db.prepare("SELECT COUNT(*) FROM feature").pluck().get()).toBe(0n);
    source.driver.db.exec(
      "CREATE TRIGGER reject_first_seal BEFORE INSERT ON replica_publication_members WHEN NEW.event_id='automatic-pressure#1' BEGIN SELECT RAISE(ABORT,'seal-fault'); END;"
    );
    source.write(db => db.exec("UPDATE preparation_ready SET ready=1 WHERE note_id<=32"));
    for (let pass = 0; pass < 24; pass++) source.flushPublications();
    await receive();
    expect(
      target.driver.db.prepare("SELECT COUNT(*) FROM notes WHERE body='v4'").pluck().get()
    ).toBe(31n);
    expect(
      source.driver.db
        .prepare(
          "SELECT detail FROM replica_publication_pending WHERE event_id='automatic-pressure#1'"
        )
        .pluck()
        .get()
    ).toContain("seal-fault");
    source.write(db => db.exec("UPDATE preparation_ready SET ready=1"));
    for (let pass = 0; pass < 24; pass++) source.flushPublications();
    await receive();
    expect(
      target.driver.db.prepare("SELECT COUNT(*) FROM notes WHERE body='v4'").pluck().get()
    ).toBe(63n);
    source.driver.db.exec("DROP TRIGGER reject_first_seal");
    for (let pass = 0; pass < 24; pass++) source.flushPublications();
    await receive();
    expect(
      source.driver.db.prepare("SELECT event_id FROM replica_publication_pending").all()
    ).toEqual([]);
    expect(
      source.driver.db.prepare("SELECT event_id FROM replica_publication_links").all()
    ).toEqual([]);
    expect(
      target.driver.db.prepare("SELECT COUNT(*) FROM notes WHERE body='v4'").pluck().get()
    ).toBe(64n);
    expect(target.driver.db.prepare("SELECT COUNT(*) FROM feature").pluck().get()).toBe(64n);
    expect(visible(target)).toEqual(visible(source));
    expect(target.driver.db.pragma("foreign_key_check")).toEqual([]);
    expect(target.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
    const summary = {
      documents: 64,
      bodyWrites: 256,
      featureWrites: 64,
      independentWrites: 64,
      captureRollbacks: rollbacks,
      restarts,
      isolatedSealFailure: "automatic-pressure#1",
      scope:
        "real SQLite auto capture/scopes/queue/merge; fixture storage readiness, no Tau content runtime or phone",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
    writeFileSync(
      "../../output/replica-business/publication-queue-pressure-latest.json",
      JSON.stringify({ directory, ...summary }, null, 2)
    );
  },
  180000
);
