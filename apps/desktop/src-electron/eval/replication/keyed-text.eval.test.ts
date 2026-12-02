import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalJson,
  type ReplicaCheckpoint,
  type ReplicaCheckpointSource,
} from "@tau/db-schema/replication";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";

const stores: ReplicaStore[] = [],
  directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
async function make(
  actor: string,
  checkpoint?: ReplicaCheckpoint | ReplicaCheckpointSource,
  path = ":memory:"
) {
  const driver = new ReplicaDriver({}, path);
  driver.db
    .exec(`CREATE TABLE IF NOT EXISTS owners(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS segments(series TEXT PRIMARY KEY NOT NULL,owner_id INTEGER NOT NULL REFERENCES owners(id),effective TEXT NOT NULL,value TEXT NOT NULL,UNIQUE(owner_id,effective));
    CREATE TABLE IF NOT EXISTS exceptions(series TEXT NOT NULL REFERENCES segments(series),day TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(series,day));`);
  if (
    !checkpoint &&
    !driver.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='replica_state'").get()
  )
    driver.db.exec("INSERT INTO owners(id,title) VALUES(42,'owner'),(43,'other')");
  const store = await ReplicaStore.open(
    driver,
    { source: "keyed-text", epoch: "epoch", actor },
    { segments: { identity: "keyed", identityKey: ["owner_id", "effective"] } },
    checkpoint
  );
  stores.push(store);
  return store;
}
async function receive(target: ReplicaStore, frames: readonly Uint8Array[]) {
  for (const frame of frames) expect(await target.receive(frame)).toBe("known");
  target.reconcile();
}
function owner(store: ReplicaStore, title = "owner") {
  const id = store.driver.db.prepare("SELECT id FROM owners WHERE title=?").pluck().get(title);
  if (typeof id !== "bigint") throw new Error("拥有者缺失");
  return id;
}

it("相同逻辑分段的不同文本主键合为一个对象，双方后续例外引用各自原地址且不串绑", async () => {
  const left = await make("a"),
    right = await make("z", left.checkpoint());
  const create = (store: ReplicaStore, series: string, value: string) =>
    store.write(db => {
      db.prepare("INSERT INTO segments VALUES(?,?,'2026-10-01',?)").run(
        series,
        owner(store),
        value
      );
      db.prepare("INSERT INTO exceptions VALUES(?,'2026-10-02',?)").run(series, value);
    });
  create(left, "left-series", "left");
  create(right, "right-series", "right");
  await receive(left, right.frames().reverse());
  await receive(right, left.frames());
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  expect(left.driver.db.prepare("SELECT series,value FROM segments").get()).toEqual({
    series: "left-series",
    value: "right",
  });
  expect(right.driver.db.prepare("SELECT series,value FROM segments").get()).toEqual({
    series: "right-series",
    value: "right",
  });
  left.write(db => db.exec("INSERT INTO exceptions VALUES('left-series','2026-10-03','later')"));
  await receive(right, left.frames());
  expect(
    right.driver.db.prepare("SELECT series,value FROM exceptions WHERE day='2026-10-03'").get()
  ).toEqual({ series: "right-series", value: "later" });
  for (const store of [left, right]) {
    expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
    expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
  }
});

it("两端相同文本地址的独立逻辑分段保持独立，晚到依赖等待且重开保留映射", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-keyed-text-"));
  directories.push(directory);
  const left = await make("a"),
    right = await make("z", left.checkpoint()),
    path = join(directory, "joined.db");
  let joined = await make("joined", left.checkpointSource(), path);
  left.write(db =>
    db.prepare("INSERT INTO segments VALUES('local',?,'2026-10-01','left')").run(owner(left))
  );
  right.write(db =>
    db
      .prepare("INSERT INTO segments VALUES('local',?,'2026-10-01','right')")
      .run(owner(right, "other"))
  );
  left.write(db => db.exec("INSERT INTO exceptions VALUES('local','2026-10-02','late')"));
  const frames = left.frames(),
    creation = frames[0],
    exception = frames[1];
  if (!creation || !exception) throw new Error("例外片段缺失");
  await receive(joined, [exception]);
  expect(joined.outcomes()).toContainEqual(
    expect.objectContaining({ event: "a#2", status: "waiting" })
  );
  await receive(joined, right.frames());
  await receive(joined, [creation]);
  const addresses = joined.driver.db
    .prepare("SELECT series FROM segments ORDER BY value")
    .pluck()
    .all();
  expect(new Set(addresses).size).toBe(2);
  expect(addresses.includes("local")).toBe(false);
  joined.close();
  joined = await make("joined", undefined, path);
  joined.reconcile();
  expect(
    joined.driver.db.prepare("SELECT series FROM segments ORDER BY value").pluck().all()
  ).toEqual(addresses);
  const newPeer = await make("new", joined.checkpointSource());
  await receive(newPeer, joined.frames());
  expect(canonicalJson(newPeer.logicalRows())).toBe(canonicalJson(joined.logicalRows()));
  expect(
    newPeer.driver.db
      .prepare(
        "SELECT s.value AS segment,e.value AS exception FROM exceptions e JOIN segments s ON s.series=e.series"
      )
      .get()
  ).toEqual({ segment: "left", exception: "late" });
});

it("文本槽位键不能被改为另一拥有者，失败保留原行及原事件", async () => {
  const store = await make("actor");
  store.write(db =>
    db.prepare("INSERT INTO segments VALUES('series',?,'2026-10-01','value')").run(owner(store))
  );
  const before = canonicalJson(store.logicalRows()),
    events = store.frames();
  expect(() =>
    store.write(db => db.prepare("UPDATE segments SET owner_id=?").run(owner(store, "other")))
  ).toThrow("key-mutated");
  expect(canonicalJson(store.logicalRows())).toBe(before);
  expect(store.frames()).toEqual(events);
});
