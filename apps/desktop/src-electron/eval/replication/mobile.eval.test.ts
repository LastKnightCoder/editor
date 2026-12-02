import { afterEach, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import metadata from "@tau/db-schema/schema/main/54_replication.sql?raw";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
  type NativePeerConnection,
} from "../../main/modules/database-replication/native-endpoint";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import type { ReplicaStore } from "@tau/database-replication/store";
import { peer, binding, namespace, policies, schema } from "./fixture";
import { referencedPublicationScopes } from "@tau/database-replication/publication-queue";
import type { ReplicaStoreOptions } from "@tau/database-replication/store";
import { canonicalJson, wrapReplicaPublicationFrame } from "@tau/db-schema/replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";

it("Rust 持久连接一起提交事实和派生表，派生失败不通知且原收件可重试", async () => {
  const extra = "CREATE TABLE note_projection(id INTEGER PRIMARY KEY,title TEXT NOT NULL);",
    declaration = { ...policies, note_projection: { scope: "projection" as const } },
    control = { fail: false, suffix: "" };
  const options: ReplicaStoreOptions = {
    projector: db => ({
      tables: ["note_projection"],
      apply: () => {
        let changes = db
          .prepare("DELETE FROM note_projection WHERE id NOT IN(SELECT id FROM notes)")
          .run().changes;
        changes += db
          .prepare(
            "INSERT INTO note_projection SELECT id,title||? FROM notes WHERE true ON CONFLICT(id) DO UPDATE SET title=excluded.title WHERE note_projection.title IS NOT excluded.title"
          )
          .run(control.suffix).changes;
        if (control.fail) throw new Error("native-projection-failure");
        return changes ? ["note_projection"] : [];
      },
    }),
  };
  const pc = await peer(undefined, ":memory:", "projection-pc", {
    initialize: db => db.exec(extra + "INSERT INTO notes(title,body)VALUES('original','body')"),
    policies: declaration,
    storeOptions: options,
  });
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-projection-")),
    connection = await native(directory, extra),
    configuration = { ...namespace, actor: "projection-phone" };
  let phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration,
    pc.checkpoint(),
    {},
    options
  );
  endpoints.push(phone);
  await phone.reconcile();
  expect(await phone.rows("SELECT title FROM note_projection")).toEqual([{ title: "original" }]);
  pc.write(db => db.exec("UPDATE notes SET title='changed'"));
  for (const frame of pc.frames()) await phone.receive(frame);
  const notices: unknown[] = [];
  phone.onCommitted(change => notices.push(change));
  control.fail = true;
  await expect(phone.reconcile()).rejects.toThrow("native-projection-failure");
  expect(
    await phone.rows(
      "SELECT n.title,p.title AS projected FROM notes n JOIN note_projection p ON p.id=n.id"
    )
  ).toEqual([{ title: "original", projected: "original" }]);
  expect(notices).toEqual([]);
  control.fail = false;
  await phone.reconcile();
  expect(
    await phone.rows(
      "SELECT n.title,p.title AS projected FROM notes n JOIN note_projection p ON p.id=n.id"
    )
  ).toEqual([{ title: "changed", projected: "changed" }]);
  expect(notices).toEqual([expect.objectContaining({ tables: ["note_projection", "notes"] })]);
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration,
    undefined,
    {},
    options
  );
  endpoints.push(phone);
  await phone.reconcile();
  const frames = await phone.frames(),
    before = phone.diagnostics.snapshots;
  control.suffix = "-local";
  await phone.refreshProjections();
  expect(await phone.rows("SELECT title FROM note_projection")).toEqual([
    { title: "changed-local" },
  ]);
  expect(await phone.frames()).toEqual(frames);
  expect(phone.diagnostics.snapshots).toBe(before);
});

it("Rust 持久进程合并 JSON 例外的独立属性，重开后仍保留原属性版本和删除", async () => {
  const extra = "ALTER TABLE notes ADD COLUMN state_json TEXT NOT NULL DEFAULT '{}';";
  const declaration = {
    ...policies,
    notes: { ...policies.notes, codecs: { state_json: "task-occurrence@2" } },
  };
  const pc = await peer(undefined, ":memory:", "object-pc", {
    initialize: db => db.exec(extra + "INSERT INTO notes(title,body)VALUES('occurrence','body')"),
    policies: declaration,
    codecs: standardReplicaCodecs,
  });
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-object-")),
    connection = await native(directory, extra),
    configuration = { ...namespace, actor: "object-phone" };
  let phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration,
    pc.checkpoint(),
    standardReplicaCodecs
  );
  endpoints.push(phone);
  pc.write(db =>
    db
      .prepare("UPDATE notes SET state_json=?")
      .run(JSON.stringify({ completedAt: 10, skipped: false, completionCreatedAt: 7 }))
  );
  await phone.write(db =>
    db.prepare("UPDATE notes SET state_json=?").run(JSON.stringify({ scheduledAt: "2026-10-02" }))
  );
  for (const frame of pc.frames()) await phone.receive(frame);
  await phone.reconcile();
  for (const frame of await phone.frames()) await pc.receive(frame);
  pc.reconcile();
  expect(
    JSON.parse(String(pc.driver.db.prepare("SELECT state_json FROM notes").pluck().get()))
  ).toEqual({ completedAt: 10, skipped: false, completionCreatedAt: 7, scheduledAt: "2026-10-02" });
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration,
    undefined,
    standardReplicaCodecs
  );
  endpoints.push(phone);
  await phone.write(db =>
    db.exec("UPDATE notes SET state_json=json_remove(state_json,'$.scheduledAt')")
  );
  for (const frame of await phone.frames()) await pc.receive(frame);
  pc.reconcile();
  expect(
    JSON.parse(String(pc.driver.db.prepare("SELECT state_json FROM notes").pluck().get()))
  ).toEqual({ completedAt: 10, skipped: false, completionCreatedAt: 7 });
  expect(await phone.rows("SELECT detail FROM replica_applications ORDER BY event_id")).toEqual(
    pc.driver.db.prepare("SELECT detail FROM replica_applications ORDER BY event_id").all()
  );
  expect(await phone.rows("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
});

it("Rust 持久端的可选系统槽位与文本历史地址在离线创建、转发和重建后保持引用", async () => {
  const extra =
    "CREATE TABLE slot_groups(id INTEGER PRIMARY KEY AUTOINCREMENT,slot TEXT,title TEXT NOT NULL); CREATE TABLE segments(series TEXT PRIMARY KEY NOT NULL,group_id INTEGER NOT NULL REFERENCES slot_groups(id),day TEXT NOT NULL,value TEXT NOT NULL,UNIQUE(group_id,day)); CREATE TABLE exceptions(series TEXT NOT NULL REFERENCES segments(series),day TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(series,day));";
  const declaration = {
    ...policies,
    slot_groups: { slotKey: "slot" },
    segments: { identity: "keyed" as const, identityKey: ["group_id", "day"] },
  };
  const pc = await peer(undefined, ":memory:", "slot-pc", {
    initialize: db => db.exec(extra),
    policies: declaration,
  });
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-slots-")),
    connection = await native(directory, extra),
    configuration = { ...namespace, actor: "slot-phone" };
  let phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration,
    pc.checkpoint()
  );
  endpoints.push(phone);
  pc.write(db =>
    db.exec(
      "INSERT INTO slot_groups VALUES(42,NULL,'pc-user'),(43,'system:all','pc-system');INSERT INTO segments VALUES('pc-series',43,'2026-10-01','pc');INSERT INTO exceptions VALUES('pc-series','2026-10-02','pc');"
    )
  );
  await phone.write(db =>
    db.exec(
      "INSERT INTO slot_groups VALUES(42,NULL,'phone-user'),(43,'system:all','phone-system');INSERT INTO segments VALUES('phone-series',43,'2026-10-01','phone');INSERT INTO exceptions VALUES('phone-series','2026-10-02','phone');"
    )
  );
  for (const frame of pc.frames()) await phone.receive(frame);
  await phone.reconcile();
  for (const frame of await phone.frames()) await pc.receive(frame);
  pc.reconcile();
  expect(
    pc.driver.db
      .prepare("SELECT title FROM slot_groups WHERE slot IS NULL ORDER BY title")
      .pluck()
      .all()
  ).toEqual(["pc-user", "phone-user"]);
  expect(
    await phone.rows("SELECT count(*) AS count FROM slot_groups WHERE slot='system:all'")
  ).toEqual([{ count: 1n }]);
  expect(pc.driver.db.prepare("SELECT series FROM segments").pluck().all()).toEqual(["pc-series"]);
  expect(await phone.rows("SELECT series FROM segments")).toEqual([{ series: "phone-series" }]);
  pc.write(db => db.exec("INSERT INTO exceptions VALUES('pc-series','2026-10-03','later')"));
  for (const frame of pc.frames()) await phone.receive(frame);
  await phone.reconcile();
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration
  );
  endpoints.push(phone);
  await phone.reconcile();
  expect(await phone.rows("SELECT series,value FROM exceptions WHERE day='2026-10-03'")).toEqual([
    { series: "phone-series", value: "later" },
  ]);
  expect(await phone.rows("SELECT detail FROM replica_applications ORDER BY event_id")).toEqual(
    pc.driver.db.prepare("SELECT detail FROM replica_applications ORDER BY event_id").all()
  );
  expect(await phone.rows("PRAGMA foreign_key_check")).toEqual([]);
});

it("Rust 持久端安装主提醒变更保留另一端新增提醒，后续本机单值写入仍正常清理", async () => {
  const extra =
    "ALTER TABLE notes ADD COLUMN remind_before INTEGER; CREATE TABLE additional_reminders(note_id INTEGER NOT NULL REFERENCES notes(id),offset INTEGER NOT NULL,PRIMARY KEY(note_id,offset)); CREATE TRIGGER reset_additional AFTER UPDATE OF remind_before ON notes WHEN OLD.remind_before IS NOT NEW.remind_before AND (SELECT active FROM replica_install_context WHERE id='main')=0 BEGIN DELETE FROM additional_reminders WHERE note_id=NEW.id; END;";
  const declaration = {
    ...policies,
    notes: { ...policies.notes, triggerRoles: { reset_additional: "fact" as const } },
    additional_reminders: { identity: "natural" as const },
  };
  const pc = await peer(undefined, ":memory:", "reminder-pc", {
    initialize: db => db.exec(extra + "INSERT INTO notes(title,body) VALUES('task','body')"),
    policies: declaration,
  });
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-reminder-")),
    connection = await native(directory, extra);
  const phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    { ...namespace, actor: "reminder-mobile" },
    declaration,
    pc.checkpoint()
  );
  endpoints.push(phone);
  const id = Number((await phone.rows("SELECT id FROM notes"))[0]?.id);
  await phone.write(db => db.prepare("INSERT INTO additional_reminders VALUES(?,120000)").run(id));
  pc.write(db => db.exec("UPDATE notes SET remind_before=60000"));
  for (const frame of pc.frames()) await phone.receive(frame);
  await phone.reconcile();
  expect(await phone.rows("SELECT offset FROM additional_reminders")).toEqual([
    { offset: 120000n },
  ]);
  expect(await phone.rows("SELECT active FROM replica_install_context")).toEqual([{ active: 0n }]);
  for (const frame of await phone.frames()) await pc.receive(frame);
  pc.reconcile();
  expect(pc.driver.db.prepare("SELECT offset FROM additional_reminders").pluck().get()).toBe(
    120000n
  );
  await phone.write(db => db.prepare("UPDATE notes SET remind_before=300000 WHERE id=?").run(id));
  expect(await phone.rows("SELECT offset FROM additional_reminders")).toEqual([]);
  expect(await phone.rows("SELECT active FROM replica_install_context")).toEqual([{ active: 0n }]);
});

it("Rust 持久端保留矛盾清单，重建规划器和增量转发后与桌面同样隔离", async () => {
  const pc = await peer(undefined, ":memory:", "dispute-pc", {
    initialize: db => db.exec("INSERT INTO notes(title,body) VALUES('original','original')"),
  });
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-dispute-")),
    connection = await native(directory),
    configuration = { ...namespace, actor: "dispute-mobile" },
    checkpoint = pc.checkpoint();
  let phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    policies,
    checkpoint
  );
  endpoints.push(phone);
  pc.write(db => db.exec("UPDATE notes SET title='changed'"));
  pc.write(db => db.exec("UPDATE notes SET body='changed'"));
  const first = pc.frames()[0];
  if (!first) throw new Error("发布事件缺失");
  pc.registerPublication({ id: "sealed", events: ["dispute-pc#1", "dispute-pc#2"] });
  pc.write(db => db.exec("INSERT INTO folders(title) VALUES('independent')"));
  for (const frame of pc.frames()) await phone.receive(frame);
  await phone.reconcile();
  expect(await phone.rows("SELECT title,body FROM notes")).toEqual([
    { title: "changed", body: "changed" },
  ]);
  const before = await phone.framesPage();
  const disputed = wrapReplicaPublicationFrame(
    first,
    canonicalJson({ id: "sealed", events: ["dispute-pc#1"] })
  );
  expect(await phone.receive(disputed)).toBe("known");
  await phone.reconcile();
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    policies
  );
  endpoints.push(phone);
  await phone.reconcile();
  expect(await phone.rows("SELECT title,body FROM notes")).toEqual([
    { title: "original", body: "original" },
  ]);
  expect(await phone.rows("SELECT title FROM folders")).toEqual([{ title: "independent" }]);
  const page = await phone.framesPage(before.cursor);
  expect(page.frames.some(frame => Buffer.from(frame).equals(Buffer.from(disputed)))).toBe(true);
  for (const frame of page.frames) await pc.receive(frame);
  pc.reconcile();
  expect(pc.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "original",
    body: "original",
  });
  expect(await phone.rows("SELECT detail FROM replica_applications ORDER BY event_id")).toEqual(
    pc.driver.db.prepare("SELECT detail FROM replica_applications ORDER BY event_id").all()
  );
  expect(await phone.rows("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
  expect(await phone.rows("PRAGMA foreign_key_check")).toEqual([]);
});

it("Rust 持久连接在发布缺片、规划器重建及反向发送时保持整组接纳", async () => {
  const pc = await peer(undefined, ":memory:", "publication-pc", {
    initialize: db => db.exec("INSERT INTO notes(title,body) VALUES('original','original')"),
  });
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-publication-")),
    connection = await native(directory);
  const configuration = { ...namespace, actor: "publication-mobile" };
  let phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    policies,
    pc.checkpoint()
  );
  endpoints.push(phone);
  pc.write(db => db.exec("UPDATE notes SET title='pc-final'"));
  pc.write(db => db.exec("UPDATE notes SET body='pc-final'"));
  pc.registerPublication({ id: "pc-ready", events: ["publication-pc#1", "publication-pc#2"] });
  const first = pc.frames()[0],
    last = pc.frames()[1];
  if (!first || !last) throw new Error("桌面片段缺失");
  expect(await phone.receive(first)).toBe("known");
  await phone.reconcile();
  expect(await phone.rows("SELECT title,body FROM notes")).toEqual([
    { title: "original", body: "original" },
  ]);
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    policies
  );
  endpoints.push(phone);
  expect((await phone.publications()).map(group => group.id)).toEqual(["pc-ready"]);
  expect(await phone.receive(last)).toBe("known");
  await phone.reconcile();
  expect(await phone.rows("SELECT title,body FROM notes")).toEqual([
    { title: "pc-final", body: "pc-final" },
  ]);
  await phone.write(db => db.exec("UPDATE notes SET title='mobile-final'"));
  await phone.write(db => db.exec("UPDATE notes SET body='mobile-final'"));
  await phone.registerPublication({
    id: "mobile-ready",
    events: ["publication-mobile#1", "publication-mobile#2"],
  });
  const frames = (await phone.frames()).filter(frame =>
    new TextDecoder().decode(frame).includes('"id":"mobile-ready"')
  );
  expect(frames.length).toBe(2);
  const a = frames[0],
    b = frames[1];
  if (!a || !b) throw new Error("手机片段缺失");
  expect(await pc.receive(a)).toBe("known");
  pc.reconcile();
  expect(pc.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "pc-final",
    body: "pc-final",
  });
  expect(await pc.receive(b)).toBe("known");
  pc.reconcile();
  expect(pc.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "mobile-final",
    body: "mobile-final",
  });
});

const processes: { child: ChildProcess; connection?: NativePeerConnection }[] = [],
  syncs: AutomaticReplicaSync[] = [],
  stores: ReplicaStore[] = [],
  relays: Awaited<ReturnType<typeof startLocalReplicaRelay>>[] = [];
const endpoints: NativeReplicaEndpoint[] = [];

it("声明式唯一关系在 Rust 持久端回滚重复本机写入，并对离线竞争得到相同裁决", async () => {
  const declaration = { ...policies, notes: { ...policies.notes, unique: [["folder_id"]] } },
    pc = await peer(undefined, ":memory:", "a", {
      policies: declaration,
      initialize: db => db.exec("INSERT INTO folders(id,title)VALUES(1,'unique-owner')"),
    });
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-unique-")),
    connection = await native(directory),
    configuration = { ...namespace, actor: "z" };
  let phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration,
    pc.checkpoint()
  );
  endpoints.push(phone);
  pc.write(db =>
    db.prepare("INSERT INTO notes(folder_id,title,body)VALUES(1,'pc claim','pc')").run()
  );
  await phone.write(db =>
    db.exec(
      "INSERT INTO notes(folder_id,title,body)SELECT id,'phone claim','phone' FROM folders WHERE title='unique-owner'"
    )
  );
  const before = (await phone.frames()).map(frame => Buffer.from(frame).toString("hex"));
  await expect(
    phone.write(db =>
      db.exec(
        "INSERT INTO notes(folder_id,title,body)SELECT id,'duplicate','not committed' FROM folders WHERE title='unique-owner'"
      )
    )
  ).rejects.toThrow("唯一约束");
  expect((await phone.frames()).map(frame => Buffer.from(frame).toString("hex"))).toEqual(before);
  for (const frame of pc.frames()) await phone.receive(frame);
  await phone.reconcile();
  for (const frame of await phone.frames()) await pc.receive(frame);
  pc.reconcile();
  const logical = async () =>
    (
      await phone.rows(
        "SELECT CAST(COALESCE(materialized,baseline) AS TEXT) AS payload FROM replica_rows ORDER BY row_key"
      )
    ).map(row => JSON.parse(String(row.payload)));
  expect(canonicalJson(await logical())).toBe(canonicalJson(pc.logicalRows()));
  expect(await phone.rows("SELECT title FROM notes")).toEqual(
    pc.driver.db.prepare("SELECT title FROM notes").all()
  );
  expect(pc.outcomes().filter(outcome => outcome.status === "conflict")).toHaveLength(1);
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration
  );
  endpoints.push(phone);
  await phone.reconcile();
  expect(canonicalJson(await logical())).toBe(canonicalJson(pc.logicalRows()));
  expect(await nativePeerRequest(connection, { command: "snapshot" })).toHaveProperty(
    "connectionGeneration",
    1
  );
});

it("Rust 持久端从 REAL 整数水位接收并在规划器重建后继续分配，不复用历史编号", async () => {
  const pc = await peer(undefined, ":memory:", "watermark-pc", {
    initialize: db => db.exec("INSERT INTO notes(title,body)VALUES('original','body')"),
  });
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-watermark-")),
    connection = await native(
      directory,
      "INSERT INTO sqlite_sequence(name,seq)VALUES('notes',5000.0),('folders',8000.0);"
    ),
    configuration = { ...namespace, actor: "watermark-native" };
  let phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    policies,
    pc.checkpoint()
  );
  endpoints.push(phone);
  const imported = await phone.rows("SELECT id,title FROM notes");
  expect(imported).toEqual([{ id: 5001n, title: "original" }]);
  await phone.write(db => db.prepare("INSERT INTO folders(title)VALUES('first')").run());
  expect(await phone.rows("SELECT id,title FROM folders")).toEqual([{ id: 8001n, title: "first" }]);
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    policies
  );
  endpoints.push(phone);
  await phone.write(db => db.prepare("INSERT INTO folders(title)VALUES('second')").run());
  expect(await phone.rows("SELECT id,title FROM folders ORDER BY id")).toEqual([
    { id: 8001n, title: "first" },
    { id: 8002n, title: "second" },
  ]);
  expect(await phone.rows("SELECT id,title FROM notes")).toEqual(imported);
  expect(await nativePeerRequest(connection, { command: "snapshot" })).toHaveProperty(
    "connectionGeneration",
    1
  );
});

afterEach(async () => {
  for (const sync of syncs.splice(0)) await sync.stop();
  for (const endpoint of endpoints.splice(0)) await endpoint.close();
  for (const relay of relays.splice(0)) await relay.close();
  for (const process of processes.splice(0)) {
    if (process.connection)
      await nativePeerRequest(process.connection, { command: "shutdown" }).catch(() => undefined);
    if (process.child.exitCode === null) process.child.kill();
  }
  for (const store of stores.splice(0)) store.close();
});

async function native(directory: string, extraSchema = "") {
  const schemaFile = join(directory, "schema.sql"),
    infoFile = join(directory, `native-${randomUUID()}.json`);
  writeFileSync(
    schemaFile,
    schema.replaceAll("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ") + metadata + extraSchema
  );
  const executable = resolve(
    "../../output/native-database-sync/rust-target/debug/tau-replica-mobile-peer.exe"
  );
  const child = spawn(executable, [join(directory, "main.db"), schemaFile, infoFile], {
    windowsHide: true,
    stdio: "ignore",
  });
  const owned = { child, connection: undefined as NativePeerConnection | undefined };
  processes.push(owned);
  let connection: NativePeerConnection | undefined;
  await vi.waitFor(
    () => {
      connection = JSON.parse(readFileSync(infoFile, "utf8")) as NativePeerConnection;
    },
    { timeout: 8000 }
  );
  if (!connection) throw new Error("原生进程未就绪");
  owned.connection = connection;
  return connection;
}

it("Rust 原生端耐久保存未就绪发件，规划器重建后自动封存并保护本机待处理修改", async () => {
  const extra =
    "CREATE TABLE IF NOT EXISTS preparation_ready(id INTEGER PRIMARY KEY,ready INTEGER NOT NULL); INSERT OR IGNORE INTO preparation_ready VALUES(1,0);";
  const declaration = { ...policies, preparation_ready: { scope: "local" as const } };
  const options: ReplicaStoreOptions = {
    publicationPolicy: db => ({
      scopes: (event, current) => referencedPublicationScopes(event, current, "notes"),
      ready: () =>
        Boolean(db.prepare("SELECT ready FROM preparation_ready WHERE id=1").pluck().get()),
    }),
  };
  const pc = await peer(undefined, ":memory:", "queue-pc", {
    initialize: db => {
      db.exec(extra);
      db.exec("INSERT INTO notes(title,body) VALUES('original','original')");
    },
    policies: declaration,
    storeOptions: options,
  });
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-publication-queue-")),
    connection = await native(directory, extra),
    configuration = { ...namespace, actor: "queue-mobile" };
  let phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration,
    pc.checkpoint(),
    {},
    options
  );
  endpoints.push(phone);
  await phone.write(db => db.exec("UPDATE notes SET body='phone-input'"));
  expect(await phone.frames()).toEqual([]);
  expect(await phone.rows("SELECT event_id FROM replica_publication_pending")).toEqual([
    { event_id: "queue-mobile#1" },
  ]);
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    configuration,
    declaration,
    undefined,
    {},
    options
  );
  endpoints.push(phone);
  expect((await phone.flushPublications()).waiting).toEqual(["queue-mobile#1"]);
  await phone.write(db => db.exec("UPDATE preparation_ready SET ready=1"));
  for (const frame of await phone.frames()) expect(await pc.receive(frame)).toBe("known");
  pc.reconcile();
  expect(pc.driver.db.prepare("SELECT body FROM notes").pluck().get()).toBe("phone-input");
  pc.write(db => db.exec("UPDATE notes SET title='pc-pending'"));
  await phone.write(db => db.exec("UPDATE notes SET body='late-phone-input'"));
  for (const frame of await phone.frames()) await pc.receive(frame);
  pc.reconcile();
  expect(pc.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "pc-pending",
    body: "phone-input",
  });
  expect(pc.outcomes()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ event: "queue-mobile#2", status: "waiting" }),
    ])
  );
  pc.write(db => db.exec("UPDATE preparation_ready SET ready=1"));
  pc.reconcile();
  expect(pc.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "pc-pending",
    body: "late-phone-input",
  });
});

it("真实电脑与 Rust 手机进程互相同步，同号对象独立且原生连接保持存活", async () => {
  const pc = await peer();
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-phone-")),
    connection = await native(directory);
  const phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    { ...namespace, actor: randomUUID() },
    policies,
    pc.checkpoint()
  );
  endpoints.push(phone);
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  const desktopSync = new AutomaticReplicaSync(
    pc,
    new LoopbackReplicaProvider(relay.url, relay.token),
    1,
    100
  );
  syncs.push(desktopSync);
  await desktopSync.start();
  const mobileSync = new AutomaticReplicaSync(
    phone,
    new LoopbackReplicaProvider(relay.url, relay.token),
    1,
    100
  );
  syncs.push(mobileSync);
  await mobileSync.start();
  pc.write(db => db.prepare("INSERT INTO notes(id,title,body) VALUES(42,'电脑','电脑正文')").run());
  await phone.write(db =>
    db.prepare("INSERT INTO notes(id,title,body) VALUES(42,'手机','手机正文')").run()
  );
  await vi.waitFor(
    async () => {
      expect(await phone.rows("SELECT title,body FROM notes ORDER BY title")).toEqual([
        { title: "手机", body: "手机正文" },
        { title: "电脑", body: "电脑正文" },
      ]);
      expect(pc.driver.db.prepare("SELECT title,body FROM notes ORDER BY title").all()).toEqual(
        await phone.rows("SELECT title,body FROM notes ORDER BY title")
      );
    },
    { timeout: 12000 }
  );
  await phone.write(db =>
    db.prepare("UPDATE notes SET done=1,completed_at=99 WHERE title='电脑'").run()
  );
  await vi.waitFor(
    () =>
      expect(
        pc.driver.db.prepare("SELECT done,completed_at FROM notes WHERE title='电脑'").get()
      ).toEqual({ done: 1n, completed_at: 99n }),
    { timeout: 12000 }
  );
  const snapshot = await nativePeerRequest(connection, { command: "snapshot" });
  expect(snapshot).toHaveProperty("connectionGeneration", 1);
  expect((await phone.frames()).length).toBeGreaterThan(1);
});

it("持续连接上的正常写入与空闲核验使用事务增量，不重复传输完整数据库映像", async () => {
  const pc = await peer();
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-cache-")),
    connection = await native(directory);
  const phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    { ...namespace, actor: randomUUID() },
    policies,
    pc.checkpoint()
  );
  endpoints.push(phone);
  const initial = phone.diagnostics.snapshots;
  for (let index = 0; index < 12; index++) {
    await phone.write(db =>
      db.prepare("INSERT INTO folders(title)VALUES(?)").run(`设备数据 ${index}`)
    );
    await phone.reconcile();
  }
  expect(phone.diagnostics.snapshots).toBe(initial);
  expect(phone.diagnostics.deltaBytes).toBeGreaterThan(0);
  expect(await phone.rows("SELECT count(*) AS count FROM folders")).toEqual([{ count: 12n }]);
  for (const frame of await phone.frames()) await pc.receive(frame);
  pc.reconcile();
  expect(pc.driver.db.prepare("SELECT count(*) FROM folders").pluck().get()).toBe(12n);
});

it("规划期间原生库发生独立提交时丢弃缓存并重算，失败候选不通知且业务只提交一次", async () => {
  const pc = await peer();
  stores.push(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-cache-race-")),
    connection = await native(directory);
  const phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: binding },
    { ...namespace, actor: randomUUID() },
    policies,
    pc.checkpoint()
  );
  endpoints.push(phone);
  const external = new Database(join(directory, "main.db"));
  let intervened = false,
    notices = 0;
  phone.onCommitted(() => notices++);
  try {
    await phone.write(db => {
      db.exec("INSERT INTO notes(title,body)VALUES('本机输入','只提交一次')");
      if (!intervened) {
        intervened = true;
        external.prepare("UPDATE replica_state SET revision=revision+1").run();
      }
    });
    expect(phone.diagnostics.staleCommits).toBeGreaterThan(0);
    expect(await phone.rows("SELECT title,body FROM notes")).toEqual([
      { title: "本机输入", body: "只提交一次" },
    ]);
    expect(notices).toBe(1);
    const settled = phone.diagnostics.snapshots;
    await phone.reconcile();
    expect(phone.diagnostics.snapshots).toBe(settled);
  } finally {
    external.close();
  }
});
