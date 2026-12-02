import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { canonicalJson } from "@tau/db-schema/replication";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import { prepareLegacyOperations } from "../../main/modules/database-replication/operation-preparation";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { subjectTable } from "./operation-subject-fixture";
import { binding, exchange } from "./fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import OperationTable from "../../main/modules/tables/operation";

import {
  operationRecoveryReplica as replica,
  closeOperationRecoveryReplicas,
} from "./operation-recovery-fixture";
afterEach(closeOperationRecoveryReplicas);

it("准备后的原始活动包随检查点进入 Rust，后续正常增量原位接收且不重复生成活动", async () => {
  const at = new Date(2026, 1, 1, 12).getTime();
  const source = await replica("pc", undefined, db => {
    db.exec(
      "DROP TRIGGER trg_operation_subject;INSERT INTO schema_meta(key,value,updated_at)VALUES('operation_subject_source','source',1)"
    );
    db.prepare(
      "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,42,CAST(x'61FF00' AS TEXT),'update'),(?,42,'custom_subject',?)"
    ).run(at, at, "a".repeat(90000));
    expect(prepareLegacyOperations(db)).toMatchObject({ prepared: 0, recovered: 2, issues: [] });
    db.exec(MAIN_SQL);
  });
  const directory = mkdtempSync(join(tmpdir(), "tau-recovery-publication-native-")),
    process = await openRustReplicaPeer(directory, MAIN_SQL + ";" + subjectTable);
  let phone: NativeReplicaEndpoint | undefined;
  try {
    phone = await NativeReplicaEndpoint.open(
      process.connection,
      { nativeBinding: binding },
      { source: "recovery-activity", epoch: "epoch", actor: "phone" },
      source.policies,
      source.store.checkpoint(),
      standardReplicaCodecs,
      { projector: operationCountProjection }
    );
    expect(await phone.rows("SELECT count(*) AS count FROM operation")).toEqual([{ count: 0n }]);
    expect(await phone.rows("SELECT count(*) AS count FROM operation_recovery")).toEqual([
      { count: 2n },
    ]);
    const packetIds = source.store.driver.db
      .prepare("SELECT id FROM recovery_records ORDER BY id")
      .pluck()
      .all() as string[];
    for (const id of packetIds) {
      const remote = await phone.rows(
        `SELECT data FROM recovery_record_parts WHERE record_id='${id}' ORDER BY part_index`
      );
      expect(Buffer.concat(remote.map(row => Buffer.from(row.data as Uint8Array)))).toEqual(
        Buffer.concat(
          [
            ...new RecoveryRowStore(source.store.driver.db, "source", new Set(["operation"])).parts(
              id
            ),
          ].map(bytes => Buffer.from(bytes))
        )
      );
    }
    const frames = await phone.frames();
    expect(await phone.write(db => OperationTable.getOperationDailyCounts(db, 2026))).toEqual([
      { time: "2026-02-01", count: 2 },
    ]);
    expect(await phone.frames()).toEqual(frames);
    source.store.write(db =>
      db.exec("INSERT INTO custom_subject(id,title)VALUES(42,'new target')")
    );
    source.store.write(db =>
      db
        .prepare(
          "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,42,'custom_subject','update')"
        )
        .run(at)
    );
    for (const frame of source.store.frames()) await phone.receive(frame);
    await phone.reconcile();
    expect(await phone.write(db => OperationTable.getOperationDailyCounts(db, 2026))).toEqual([
      { time: "2026-02-01", count: 3 },
    ]);
    expect(await phone.rows("SELECT count(*) AS count FROM operation")).toEqual([{ count: 1n }]);
    expect(await nativePeerRequest(process.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    await phone?.close();
    await process.close();
  }
});

it("通用增量整笔承载恢复原件及活动索引，应用后失败不暴露半份材料，重试与重复只接纳一次", async () => {
  const artifact = new Database(":memory:");
  artifact.exec(MAIN_SQL);
  artifact.exec("DROP TRIGGER trg_operation_subject");
  const at = new Date(2026, 1, 1, 12).getTime();
  artifact
    .prepare(
      "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,42,'custom_subject',?)"
    )
    .run(at, "b".repeat(90000));
  prepareLegacyOperations(artifact);
  const source = await replica("pc"),
    target = await replica("target", source.store.checkpoint());
  try {
    OperationTable.getOperationDailyCounts(target.store.driver.db, 2026);
    source.store.write(db => {
      for (const table of ["recovery_records", "recovery_record_parts", "operation_recovery"]) {
        const rows = artifact.prepare(`SELECT * FROM ${table}`).all() as Record<
          string,
          null | number | bigint | string | Buffer
        >[];
        for (const row of rows) {
          const columns = Object.keys(row);
          db.prepare(
            `INSERT INTO ${table}(${columns.join(",")})VALUES(${columns.map(() => "?").join(",")})`
          ).run(...columns.map(column => row[column]));
        }
      }
    });
    const apply = target.store.driver.apply.bind(target.store.driver),
      before = canonicalJson(target.store.logicalRows()),
      notices: unknown[] = [];
    target.store.onCommitted(change => notices.push(change));
    for (const frame of source.store.frames()) await target.store.receive(frame);
    target.store.driver.apply = bytes => {
      apply(bytes);
      throw new Error("recovery-apply-failure");
    };
    expect(() => target.store.reconcile()).toThrow("recovery-apply-failure");
    expect(canonicalJson(target.store.logicalRows())).toBe(before);
    expect(notices).toEqual([]);
    for (const table of ["recovery_records", "recovery_record_parts", "operation_recovery"])
      expect(target.store.driver.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(
        0n
      );
    target.store.driver.apply = apply;
    await exchange(source.store, target.store);
    await exchange(source.store, target.store, true);
    const id = artifact.prepare("SELECT id FROM recovery_records").pluck().get() as string;
    expect(
      new RecoveryRowStore(target.store.driver.db, "read", new Set(["operation"])).read(id)
        .values[4]
    ).toEqual({ type: "text", bytes: new Uint8Array(Buffer.from("b".repeat(90000))) });
    expect(OperationTable.getOperationDailyCounts(target.store.driver.db, 2026)).toEqual([
      { time: "2026-02-01", count: 1 },
    ]);
    expect(canonicalJson(source.store.logicalRows())).toBe(
      canonicalJson(target.store.logicalRows())
    );
    expect(notices).toHaveLength(1);
  } finally {
    artifact.close();
  }
});

it("两端独立发布同一恢复原件时只保留一份不可变活动，不因编码时钟不同产生冲突", async () => {
  const artifact = new Database(":memory:");
  artifact.exec(MAIN_SQL);
  artifact.exec(
    "DROP TRIGGER trg_operation_subject;INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,42,CAST(x'61FF' AS TEXT),'update')"
  );
  prepareLegacyOperations(artifact);
  const left = await replica("left"),
    right = await replica("right", left.store.checkpoint());
  try {
    for (const peer of [left, right])
      peer.store.write(db => {
        for (const table of ["recovery_records", "recovery_record_parts", "operation_recovery"]) {
          const rows = artifact.prepare(`SELECT * FROM ${table}`).all() as Record<
            string,
            null | number | bigint | string | Buffer
          >[];
          for (const row of rows) {
            const names = Object.keys(row);
            db.prepare(
              `INSERT INTO ${table}(${names.join(",")})VALUES(${names.map(() => "?").join(",")})`
            ).run(...names.map(name => row[name]));
          }
        }
      });
    await exchange(left.store, right.store);
    await exchange(right.store, left.store);
    for (const peer of [left, right]) {
      expect(peer.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
      expect(
        peer.store.driver.db.prepare("SELECT count(*) FROM operation_recovery").pluck().get()
      ).toBe(1n);
    }
    expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  } finally {
    artifact.close();
  }
});
