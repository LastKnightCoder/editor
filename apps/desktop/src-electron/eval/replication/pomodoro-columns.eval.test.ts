import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { prepareLegacyPomodoroColumns } from "../../main/modules/database-replication/prepare-pomodoro-columns";
import { quoteIdentifier } from "@tau/database-replication/catalog";
import { restoreRetiredPomodoroRows } from "./pomodoro-columns-fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { nativePeerRequest } from "../../main/modules/database-replication/native-endpoint";
import type { PomodoroColumnPreparation } from "../../main/modules/database-replication/prepare-pomodoro-columns";

const databases: Database.Database[] = [],
  directories: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function open(filename = ":memory:", encoding = "UTF-8") {
  const db = new Database(filename);
  databases.push(db);
  db.pragma(`encoding='${encoding}'`);
  db.exec(MAIN_SQL);
  return db;
}
function legacy(db: Database.Database, count = 20) {
  db.exec(`ALTER TABLE pomodoro_presets ADD COLUMN rounds INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE pomodoro_presets ADD COLUMN break_min INTEGER NOT NULL DEFAULT 5;
    ALTER TABLE pomodoro_presets ADD COLUMN long_break_min INTEGER NOT NULL DEFAULT 15;
    ALTER TABLE pomodoro_presets ADD COLUMN auto_advance INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE pomodoro_sessions ADD COLUMN cycle_id INTEGER;
    ALTER TABLE pomodoro_sessions ADD COLUMN cycle_round INTEGER;`);
  const preset = db.prepare(
      "INSERT INTO pomodoro_presets(id,name,mode,create_time,update_time,rounds)VALUES(?,?,'countdown',1,2,?)"
    ),
    session = db.prepare(
      "INSERT INTO pomodoro_sessions(id,preset_id,start_time,status,create_time,update_time,cycle_id,cycle_round)VALUES(?,?,3,'completed',4,5,?,?)"
    );
  db.transaction(() => {
    for (let index = 0; index < count; index++) {
      preset.run(index + 1, `preset-${index}`, index + 2);
      session.run(index + 1, index + 1, 9223372036854775807n - BigInt(index), index);
    }
  })();
  db.exec("UPDATE pomodoro_presets SET break_min=CAST(x'61ff0062' AS TEXT) WHERE id=1");
}
function rows(db: Database.Database, table: string) {
  const columns = (
    db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as { name: string }[]
  ).map(column => column.name);
  return db
    .prepare(
      `SELECT ${columns.flatMap(column => [`typeof(${quoteIdentifier(column)})`, `hex(CAST(${quoteIdentifier(column)} AS BLOB))`]).join(",")} FROM ${quoteIdentifier(table)} ORDER BY id`
    )
    .raw()
    .all();
}
function restore(db: Database.Database) {
  const restored = restoreRetiredPomodoroRows(db, "source");
  databases.push(restored);
  return restored;
}
function finish(db: Database.Database, limit = 4) {
  let pages = 0;
  while (prepareLegacyPomodoroColumns(db, { source: "source", limit }).hasMore)
    if (++pages > 2000) throw new Error("退役列准备没有结束");
}

it.each(["UTF-8", "UTF-16le", "UTF-16be"])(
  "%s 分页保全原始类型与历史地址后退出退役列，原行可完整恢复且未知列保留",
  encoding => {
    const db = open(":memory:", encoding);
    legacy(db);
    db.exec(
      "ALTER TABLE pomodoro_sessions ADD COLUMN custom_history BLOB; UPDATE pomodoro_sessions SET custom_history=x'ff00' WHERE id=1"
    );
    const original = Object.fromEntries(
      ["pomodoro_presets", "pomodoro_sessions"].map(table => [table, rows(db, table)])
    );
    finish(db);
    const restored = restore(db);
    for (const table of Object.keys(original))
      expect(rows(restored, table)).toEqual(original[table]);
    expect(
      (db.prepare("PRAGMA table_info(pomodoro_presets)").all() as { name: string }[]).map(
        column => column.name
      )
    ).not.toContain("rounds");
    expect(
      db.prepare("SELECT hex(custom_history) AS bytes FROM pomodoro_sessions WHERE id=1").get()
    ).toEqual({ bytes: "FF00" });
    expect(prepareLegacyPomodoroColumns(db, { source: "source" })).toMatchObject({
      archived: [],
      removed: [],
      hasMore: false,
    });
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
  }
);

it("原件分片或最终结构调整失败时保留原列与进度，修复后可原处重试", () => {
  const db = open();
  legacy(db, 9);
  const original = rows(db, "pomodoro_presets");
  db.exec(
    "CREATE TRIGGER fail_retired_archive BEFORE INSERT ON recovery_record_parts BEGIN SELECT RAISE(ABORT,'retired-part-failure');END"
  );
  expect(() => prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 })).toThrow(
    "retired-part-failure"
  );
  expect(rows(db, "pomodoro_presets")).toEqual(original);
  expect(db.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(0);
  db.exec(
    "DROP TRIGGER fail_retired_archive; CREATE INDEX legacy_rounds_index ON pomodoro_presets(rounds)"
  );
  prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 });
  prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 });
  expect(() => prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 })).toThrow();
  expect(rows(db, "pomodoro_presets")).toEqual(original);
  expect(db.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(8);
  db.exec("DROP INDEX legacy_rounds_index");
  finish(db);
  expect(rows(restore(db), "pomodoro_presets")).toEqual(original);
});

it("已有复制日志时拒绝退役列准备，事实行与原始字段保持原样", () => {
  const db = open();
  legacy(db, 3);
  const before = rows(db, "pomodoro_presets");
  db.exec(
    "INSERT INTO replica_state VALUES('main','source','epoch','profile','actor',0,0,0,x'00',x'00')"
  );
  expect(() => prepareLegacyPomodoroColumns(db, { source: "source" })).toThrow("显式迁移");
  expect(rows(db, "pomodoro_presets")).toEqual(before);
  expect(db.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(0);
});

it("非退役字段的持续修改保留最新事实，不使旧字段准备反复重扫", () => {
  const db = open();
  legacy(db, 12);
  prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 });
  let done = false,
    latest = "";
  for (let index = 0; index < 20; index++) {
    latest = `current-${index}`;
    db.prepare("UPDATE pomodoro_presets SET name=? WHERE id=1").run(latest);
    const result = prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 });
    expect(result.reset).toBe(false);
    if (!result.hasMore) {
      done = true;
      break;
    }
  }
  expect(done).toBe(true);
  expect(db.prepare("SELECT name FROM pomodoro_presets WHERE id=1").pluck().get()).toBe(latest);
  expect(restore(db).prepare("SELECT rounds FROM pomodoro_presets WHERE id=1").pluck().get()).toBe(
    2
  );
});

it("重开后的真实写入使旧分页失效，回滚不推进水位且其他来源不能接管准备", () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-retired-columns-"));
  directories.push(directory);
  const filename = join(directory, "main.db");
  let db = open(filename);
  legacy(db);
  prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 });
  db.close();
  db = open(filename);
  expect(() => prepareLegacyPomodoroColumns(db, { source: "other" })).toThrow("来源或结构");
  expect(() =>
    db.transaction(() => {
      db.exec("UPDATE pomodoro_presets SET rounds=40 WHERE id=1");
      throw new Error("rollback-source");
    })()
  ).toThrow("rollback-source");
  expect(prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 }).reset).toBe(false);
  const writer = new Database(filename);
  databases.push(writer);
  writer.exec("UPDATE pomodoro_presets SET rounds=99,name='changed' WHERE id=1");
  expect(prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 }).reset).toBe(true);
  finish(db);
  const restored = restore(db);
  expect(restored.prepare("SELECT rounds,name FROM pomodoro_presets WHERE id=1").get()).toEqual({
    rounds: 99,
    name: "changed",
  });
  expect(db.prepare("SELECT name FROM pomodoro_presets WHERE id=1").pluck().get()).toBe("changed");
});

it.each(["UTF-8", "UTF-16le", "UTF-16be"])(
  "%s Rust 持久端的分页、代次、分片回滚和重开与桌面保全原字节一致",
  async encoding => {
    const directory = mkdtempSync(join(tmpdir(), "tau-retired-columns-native-"));
    directories.push(directory);
    const db = open(":memory:", encoding),
      nativeFile = join(directory, "main.db");
    legacy(db);
    db.exec("INSERT INTO schema_meta(key,value,updated_at)VALUES('local_generation','old',0)");
    await db.backup(nativeFile);
    const writer = new Database(nativeFile);
    databases.push(writer);
    let native = await openRustReplicaPeer(directory, MAIN_SQL);
    const page = async (generation = "old") =>
      (await nativePeerRequest(native.connection, {
        command: "preparePomodoroColumns",
        source: "source",
        limit: 4,
        expectedGeneration: generation,
      })) as PomodoroColumnPreparation;
    try {
      const first = prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 });
      expect(await page()).toEqual(first);
      await native.close();
      native = await openRustReplicaPeer(directory, MAIN_SQL);
      for (const connection of [db, writer])
        connection.exec(
          "CREATE TRIGGER fail_retired_parts BEFORE INSERT ON recovery_record_parts BEGIN SELECT RAISE(ABORT,'retired-native-part-failure');END"
        );
      expect(() => prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 })).toThrow(
        "retired-native-part-failure"
      );
      await expect(page()).rejects.toThrow("retired-native-part-failure");
      for (const connection of [db, writer]) {
        expect(connection.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(4);
        connection.exec(
          "DROP TRIGGER fail_retired_parts; UPDATE pomodoro_presets SET rounds=99,name='changed' WHERE id=1"
        );
      }
      writer.exec("UPDATE schema_meta SET value='new' WHERE key='local_generation'");
      await expect(page()).rejects.toThrow("DATABASE_REPLACED");
      expect(writer.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(4);
      const reset = prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 });
      expect(reset.reset).toBe(true);
      expect(await page("new")).toEqual(reset);
      for (let index = 0; index < 100; index++) {
        const desktop = prepareLegacyPomodoroColumns(db, { source: "source", limit: 4 });
        expect(await page("new")).toEqual(desktop);
        if (!desktop.hasMore) break;
        if (index === 99) throw new Error("原生退役列准备没有结束");
      }
      const packet =
        "SELECT id,source_id,component_id,reason_code,table_name,byte_length,part_count FROM recovery_records ORDER BY id";
      expect(writer.prepare(packet).all()).toEqual(db.prepare(packet).all());
      expect(
        writer
          .prepare(
            "SELECT record_id,part_index,hex(data) AS data FROM recovery_record_parts ORDER BY record_id,part_index"
          )
          .all()
      ).toEqual(
        db
          .prepare(
            "SELECT record_id,part_index,hex(data) AS data FROM recovery_record_parts ORDER BY record_id,part_index"
          )
          .all()
      );
      for (const connection of [db, writer]) {
        const restored = restore(connection);
        expect(
          restored.prepare("SELECT rounds,name FROM pomodoro_presets WHERE id=1").get()
        ).toEqual({ rounds: 99, name: "changed" });
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
      }
    } finally {
      await native.close();
    }
  }
);

it.runIf(process.env.TAU_RETIRED_POMODORO_STRESS === "1")(
  "持续写入、分片故障和最终删列故障交错时，两端原件与重开进度保持一致并在静止后完成",
  async () => {
    const directory = resolve(
        "../../output/replica-business/pomodoro-columns-pressure",
        randomUUID()
      ),
      nativeDirectory = join(directory, "native"),
      desktopFile = join(directory, "desktop.db");
    mkdirSync(nativeDirectory, { recursive: true });
    let db = open(desktopFile);
    legacy(db, 128);
    await db.backup(join(nativeDirectory, "main.db"));
    const writer = new Database(join(nativeDirectory, "main.db"));
    databases.push(writer);
    let native = await openRustReplicaPeer(nativeDirectory, MAIN_SQL),
      sourceRollbacks = 0,
      partFailures = 0,
      reopens = 0,
      resets = 0,
      pages = 0;
    const page = async () =>
      (await nativePeerRequest(native.connection, {
        command: "preparePomodoroColumns",
        source: "source",
        limit: 8,
      })) as PomodoroColumnPreparation;
    try {
      expect(await page()).toEqual(
        prepareLegacyPomodoroColumns(db, { source: "source", limit: 8 })
      );
      for (let index = 0; index < 32; index++) {
        for (const connection of [db, writer]) {
          connection
            .prepare("UPDATE pomodoro_presets SET rounds=?,name=? WHERE id=1")
            .run(1000 + index, `changed-${index}`);
          if (index % 4 === 0) {
            expect(() =>
              connection.transaction(() => {
                connection.exec("UPDATE pomodoro_presets SET name='not-committed' WHERE id=2");
                throw new Error("retired-source-rollback");
              })()
            ).toThrow("retired-source-rollback");
          }
        }
        if (index % 4 === 0) sourceRollbacks++;
        if (index % 4 === 1) {
          for (const connection of [db, writer])
            connection.exec(
              "CREATE TRIGGER retired_part_fault BEFORE INSERT ON recovery_record_parts BEGIN SELECT RAISE(ABORT,'retired-pressure-part');END"
            );
          const counts = [db, writer].map(connection =>
            connection.prepare("SELECT count(*) FROM recovery_records").pluck().get()
          );
          expect(() => prepareLegacyPomodoroColumns(db, { source: "source", limit: 8 })).toThrow(
            "retired-pressure-part"
          );
          await expect(page()).rejects.toThrow("retired-pressure-part");
          expect(
            [db, writer].map(connection =>
              connection.prepare("SELECT count(*) FROM recovery_records").pluck().get()
            )
          ).toEqual(counts);
          for (const connection of [db, writer]) connection.exec("DROP TRIGGER retired_part_fault");
          partFailures++;
        }
        const desktop = prepareLegacyPomodoroColumns(db, { source: "source", limit: 8 });
        expect(await page()).toEqual(desktop);
        expect(desktop.hasMore).toBe(true);
        expect(desktop.reset).toBe(true);
        resets++;
        pages++;
        if (index % 8 === 7) {
          db.close();
          db = open(desktopFile);
          await native.close();
          native = await openRustReplicaPeer(nativeDirectory, MAIN_SQL);
          reopens++;
        }
      }
      for (const connection of [db, writer])
        connection.exec("CREATE INDEX retired_column_guard ON pomodoro_presets(rounds)");
      let finalFailure = false,
        latestLiveWrite = 0;
      for (let index = 0; index < 2000; index++) {
        latestLiveWrite = index;
        for (const connection of [db, writer]) {
          connection
            .prepare("UPDATE pomodoro_presets SET name=? WHERE id=2")
            .run(`active-${index}`);
          connection.prepare("UPDATE pomodoro_sessions SET focus_ms=? WHERE id=1").run(100 + index);
        }
        let desktop: PomodoroColumnPreparation;
        try {
          desktop = prepareLegacyPomodoroColumns(db, { source: "source", limit: 8 });
        } catch (error) {
          expect(String(error)).toContain("rounds");
          expect(finalFailure).toBe(false);
          await expect(page()).rejects.toThrow("rounds");
          expect(rows(db, "pomodoro_presets")).toEqual(rows(writer, "pomodoro_presets"));
          for (const connection of [db, writer]) connection.exec("DROP INDEX retired_column_guard");
          finalFailure = true;
          continue;
        }
        expect(await page()).toEqual(desktop);
        expect(desktop.reset).toBe(false);
        pages++;
        if (!desktop.hasMore) break;
        if (index === 1999) throw new Error("静止后的退役列准备没有完成");
      }
      expect(finalFailure).toBe(true);
      const packetSql =
        "SELECT r.id,r.component_id,p.part_index,hex(p.data) AS data FROM recovery_records r JOIN recovery_record_parts p ON p.record_id=r.id ORDER BY r.id,p.part_index";
      expect(writer.prepare(packetSql).all()).toEqual(db.prepare(packetSql).all());
      for (const connection of [db, writer]) {
        expect(connection.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(288);
        const restored = restore(connection);
        expect(
          restored.prepare("SELECT rounds,name FROM pomodoro_presets WHERE id=1").get()
        ).toEqual({ rounds: 1031, name: "changed-31" });
        expect(restored.prepare("SELECT name FROM pomodoro_presets WHERE id=2").pluck().get()).toBe(
          "preset-1"
        );
        expect(
          connection.prepare("SELECT name FROM pomodoro_presets WHERE id=2").pluck().get()
        ).toBe(`active-${latestLiveWrite}`);
        expect(
          connection.prepare("SELECT focus_ms FROM pomodoro_sessions WHERE id=1").pluck().get()
        ).toBe(100 + latestLiveWrite);
        expect(
          connection
            .prepare("SELECT count(*) FROM schema_meta WHERE key LIKE 'replica_retired_columns:%'")
            .pluck()
            .get()
        ).toBe(0);
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      const summary = {
        directory,
        records: 256,
        preservedVersions: 288,
        sourceWrites: 32,
        ordinaryWritesDuringPreparation: 2 * (latestLiveWrite + 1),
        sourceRollbacks,
        partFailures,
        finalDdlFailures: 1,
        reopens,
        resets,
        pages,
        desktopNativePacketBytesEqual: true,
        finalRowsRestorable: true,
        scope:
          "Explicit preparation before replication; continuous writes retain the source columns until a consistent scan completes.",
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/pomodoro-columns-pressure-latest.json"),
        JSON.stringify(summary, null, 2)
      );
    } finally {
      await native.close();
    }
  },
  180000
);
