import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { prepareLegacyOperations } from "../../main/modules/database-replication/operation-preparation";
import {
  operationRecoveryReplica,
  closeOperationRecoveryReplicas,
  copyRecoveryFacts,
} from "./operation-recovery-fixture";
import type { ReplicaStore } from "@tau/database-replication/store";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { canonicalJson, readReplicaPublicationFrame } from "@tau/db-schema/replication";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import { binding } from "./fixture";
import { subjectTable } from "./operation-subject-fixture";

afterEach(closeOperationRecoveryReplicas);
function artifact() {
  const db = new Database(":memory:");
  db.exec(MAIN_SQL);
  db.exec("DROP TRIGGER trg_operation_subject");
  db.prepare(
    "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,42,'custom_subject',?)"
  ).run("a".repeat(70000));
  prepareLegacyOperations(db);
  return db;
}
function insert(
  db: Database.Database,
  table: string,
  row: Record<string, null | number | bigint | string | Buffer>
) {
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO ${table}(${names.join(",")})VALUES(${names.map(() => "?").join(",")})`
  ).run(...names.map(name => row[name]));
}
function fill(store: ReplicaStore, source: Database.Database, table: string, where = "") {
  store.write(db => {
    for (const row of source.prepare(`SELECT * FROM ${table} ${where}`).all() as Record<
      string,
      null | number | bigint | string | Buffer
    >[])
      insert(db, table, row);
  });
}

it("声明分块材料的来源写入拒绝校验失败的完整包，整笔业务与发件回滚", async () => {
  const source = artifact(),
    peer = await operationRecoveryReplica("pc");
  try {
    source.exec("UPDATE recovery_record_parts SET data=zeroblob(length(data)) WHERE part_index=1");
    expect(() =>
      peer.store.write(db => {
        db.exec("INSERT INTO custom_subject(title)VALUES('must roll back')");
        copyRecoveryFacts(source, db);
      })
    ).toThrow(/分块|chunked/);
    expect(peer.store.frames()).toHaveLength(0);
    expect(peer.store.driver.db.prepare("SELECT * FROM custom_subject").all()).toEqual([]);
  } finally {
    source.close();
  }
});

it("分多笔事务准备一个包时自动耐久等待，组齐才发布，接收缺片不暴露材料", async () => {
  const source = artifact(),
    left = await operationRecoveryReplica("pc"),
    right = await operationRecoveryReplica("target", left.store.checkpoint());
  try {
    fill(left.store, source, "recovery_records");
    expect(left.store.frames()).toHaveLength(0);
    expect(
      left.store.driver.db.prepare("SELECT count(*) FROM replica_publication_pending").pluck().get()
    ).toBe(1n);
    fill(left.store, source, "recovery_record_parts", "WHERE part_index=0");
    expect(left.store.frames()).toHaveLength(0);
    left.store.write(db => {
      for (const row of source
        .prepare("SELECT * FROM recovery_record_parts WHERE part_index>0")
        .all() as Record<string, null | number | bigint | string | Buffer>[])
        insert(db, "recovery_record_parts", row);
      for (const row of source.prepare("SELECT * FROM operation_recovery").all() as Record<
        string,
        null | number | bigint | string | Buffer
      >[])
        insert(db, "operation_recovery", row);
    });
    const frames = left.store.frames();
    expect(frames).toHaveLength(3);
    for (const frame of frames.slice(0, 2)) await right.store.receive(frame);
    right.store.reconcile();
    expect(
      right.store.driver.db.prepare("SELECT count(*) FROM recovery_records").pluck().get()
    ).toBe(0n);
    expect(right.store.outcomes().every(outcome => outcome.status === "waiting")).toBe(true);
    await right.store.receive(frames[2]);
    right.store.reconcile();
    expect(right.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
    const id = source.prepare("SELECT id FROM recovery_records").pluck().get() as string;
    new RecoveryRowStore(right.store.driver.db, "read", new Set(["operation"])).verify(id);
  } finally {
    source.close();
  }
});

it.each(["chunked-blob-hash", "chunked-blob-format"] as const)(
  "远端封存组的 %s 保全隔离，整组业务不泄漏而独立事务继续",
  async reason => {
    const material = artifact(),
      source = await operationRecoveryReplica("pc"),
      target = await operationRecoveryReplica("target", source.store.checkpoint());
    try {
      source.store.write(db => {
        copyRecoveryFacts(material, db);
        db.exec("INSERT INTO custom_subject(title)VALUES('belongs to rejected group')");
      });
      source.store.write(db => db.exec("INSERT INTO custom_subject(title)VALUES('independent')"));
      const frame = readReplicaPublicationFrame(
        source.store.frames()[0],
        source.store.profile,
        source.store.limits
      );
      if (!frame) throw new Error("分块发布清单缺失");
      const mutations = frame.event.mutations.map(mutation => {
        if (mutation.kind === "delete") return mutation;
        if (reason === "chunked-blob-format" && mutation.row.table === "recovery_records")
          return {
            ...mutation,
            fields: {
              ...mutation.fields,
              component_id: {
                kind: "values" as const,
                values: [{ kind: "text" as const, value: "not-the-encoded-component" }],
              },
            },
          };
        if (reason === "chunked-blob-hash" && mutation.row.table === "recovery_record_parts") {
          const index = mutation.fields.part_index,
            value = mutation.fields.data;
          if (
            index?.kind !== "values" ||
            index.values[0]?.kind !== "integer" ||
            index.values[0].value !== "1"
          )
            return mutation;
          if (value?.kind !== "values" || value.values[0]?.kind !== "blob")
            throw new Error("分片内容缺失");
          const original = value.values[0].value;
          return {
            ...mutation,
            fields: {
              ...mutation.fields,
              data: {
                ...value,
                values: [
                  {
                    kind: "blob" as const,
                    value: (original.startsWith("00") ? "01" : "00") + original.slice(2),
                  },
                ],
              },
            },
          };
        }
        return mutation;
      });
      await target.store.receive(
        new TextEncoder().encode(
          canonicalJson({
            kind: "publication",
            protocol: 2,
            group: frame.group,
            event: { ...frame.event, mutations },
          })
        )
      );
      target.store.reconcile();
      expect(
        target.store.outcomes().find(outcome => outcome.event === frame.event.id)
      ).toMatchObject({ status: "conflict", reason });
      for (const table of [
        "recovery_records",
        "recovery_record_parts",
        "operation_recovery",
        "custom_subject",
      ])
        expect(target.store.driver.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(
          0n
        );
      await target.store.receive(source.store.frames()[1]);
      target.store.reconcile();
      expect(
        target.store.driver.db.prepare("SELECT title FROM custom_subject").pluck().all()
      ).toEqual(["independent"]);
      expect(
        target.store.driver.db.prepare("SELECT count(*) FROM replica_events").pluck().get()
      ).toBe(2n);
    } finally {
      material.close();
    }
  }
);

it("坏初始检查点不能安装原件，分页暂存保留输入且不提交半份资料", async () => {
  const source = await operationRecoveryReplica("pc", undefined, db => {
      const material = artifact();
      try {
        copyRecoveryFacts(material, db);
      } finally {
        material.close();
      }
    }),
    checkpoint = source.store.checkpoint();
  const rows = checkpoint.rows.map(row => {
    if (row.ref.table !== "recovery_record_parts") return row;
    const index = row.fields.part_index.value,
      value = row.fields.data.value;
    if (
      index.kind !== "values" ||
      index.values[0]?.kind !== "integer" ||
      index.values[0].value !== "1"
    )
      return row;
    if (value.kind !== "values" || value.values[0]?.kind !== "blob")
      throw new Error("检查点分片缺失");
    const bytes = value.values[0].value;
    return {
      ...row,
      fields: {
        ...row.fields,
        data: {
          ...row.fields.data,
          value: {
            ...value,
            values: [
              {
                kind: "blob" as const,
                value: (bytes.startsWith("00") ? "01" : "00") + bytes.slice(2),
              },
            ],
          },
        },
      },
    };
  });
  const directory = mkdtempSync(join(tmpdir(), "tau-chunked-bootstrap-")),
    filename = join(directory, "invalid.db");
  await expect(
    operationRecoveryReplica("target", { ...checkpoint, rows }, undefined, filename)
  ).rejects.toThrow(/分块|chunked/);
  const db = new Database(filename);
  try {
    expect(db.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(0);
    expect(db.prepare("SELECT count(*) FROM replica_state").pluck().get()).toBe(0);
  } finally {
    db.close();
  }
  const paged = join(directory, "paged.db");
  await expect(
    operationRecoveryReplica(
      "paged",
      {
        header: { ...checkpoint, rows: [] },
        rowCount: rows.length,
        pages: (async function* () {
          yield rows.slice(0, 2);
          yield rows.slice(2);
        })(),
      },
      undefined,
      paged
    )
  ).rejects.toThrow(/分块|chunked/);
  const staged = new Database(paged);
  try {
    expect(staged.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(0);
    expect(staged.prepare("SELECT count(*) FROM replica_state").pluck().get()).toBe(0);
    expect(
      staged.prepare("SELECT count(*) FROM replica_rows WHERE baseline IS NOT NULL").pluck().get()
    ).toBe(rows.length);
    expect(
      staged.prepare("SELECT count(*) FROM replica_inbox WHERE status='received'").pluck().get()
    ).toBe(1);
  } finally {
    staged.close();
  }
});

it("本机未完成原件在重开和迟到独立输入引发的重算后仍等待，完成后沿原事件发布", async () => {
  const material = artifact(),
    directory = mkdtempSync(join(tmpdir(), "tau-chunked-pending-")),
    filename = join(directory, "main.db");
  let source = await operationRecoveryReplica("pc", undefined, undefined, filename);
  const target = await operationRecoveryReplica("earlier", source.store.checkpoint());
  try {
    fill(source.store, material, "recovery_records");
    source.store.close();
    source = await operationRecoveryReplica("pc", undefined, undefined, filename);
    expect(source.store.frames()).toHaveLength(0);
    target.store.write(db =>
      db.exec("INSERT INTO custom_subject(title)VALUES('independent earlier input')")
    );
    for (const frame of target.store.frames()) await source.store.receive(frame);
    source.store.reconcile();
    expect(source.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
    expect(
      source.store.driver.db
        .prepare("SELECT count(*) FROM replica_publication_pending")
        .pluck()
        .get()
    ).toBe(1n);
    source.store.write(db => {
      for (const table of ["recovery_record_parts", "operation_recovery"])
        for (const row of material.prepare(`SELECT * FROM ${table}`).all() as Record<
          string,
          null | number | bigint | string | Buffer
        >[])
          insert(db, table, row);
    });
    for (const frame of source.store.frames()) await target.store.receive(frame);
    target.store.reconcile();
    expect(
      target.store.driver.db.prepare("SELECT count(*) FROM operation_recovery").pluck().get()
    ).toBe(1n);
    expect(target.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
    expect(canonicalJson(target.store.logicalRows())).toBe(
      canonicalJson(source.store.logicalRows())
    );
  } finally {
    material.close();
  }
});

it("自动分块策略保留宿主准备门禁，重开不能遗漏旧的自定义范围策略", async () => {
  const material = artifact(),
    directory = mkdtempSync(join(tmpdir(), "tau-chunked-composition-")),
    filename = join(directory, "main.db");
  let ready = false;
  const options = {
    publicationPolicy: () => ({ scopes: () => ["host-preparation"], ready: () => ready }),
  };
  let source = await operationRecoveryReplica("pc", undefined, undefined, filename, options);
  try {
    source.store.write(db => copyRecoveryFacts(material, db));
    expect(source.store.frames()).toHaveLength(0);
    source.store.close();
    await expect(operationRecoveryReplica("pc", undefined, undefined, filename)).rejects.toThrow(
      "发布策略"
    );
    source = await operationRecoveryReplica("pc", undefined, undefined, filename, options);
    expect(source.store.frames()).toHaveLength(0);
    ready = true;
    source.store.flushPublications();
    expect(source.store.frames()).toHaveLength(1);
  } finally {
    material.close();
  }
});

it("Rust 原生来源的分片准备只在原件齐全后发布，坏完整写入不提交且连接保持", async () => {
  const material = artifact(),
    source = await operationRecoveryReplica("pc"),
    directory = mkdtempSync(join(tmpdir(), "tau-chunked-native-source-")),
    nativePeer = await openRustReplicaPeer(directory, MAIN_SQL + ";" + subjectTable);
  let phone: NativeReplicaEndpoint | undefined;
  try {
    phone = await NativeReplicaEndpoint.open(
      nativePeer.connection,
      { nativeBinding: binding },
      { source: "recovery-activity", epoch: "epoch", actor: "phone" },
      source.policies,
      source.store.checkpoint(),
      standardReplicaCodecs,
      { projector: operationCountProjection }
    );
    await phone.write(db => {
      for (const row of material.prepare("SELECT * FROM recovery_records").all() as Record<
        string,
        null | number | bigint | string | Buffer
      >[])
        insert(db, "recovery_records", row);
    });
    expect(await phone.frames()).toHaveLength(0);
    await phone.write(db => {
      for (const table of ["recovery_record_parts", "operation_recovery"])
        for (const row of material.prepare(`SELECT * FROM ${table}`).all() as Record<
          string,
          null | number | bigint | string | Buffer
        >[])
          insert(db, table, row);
    });
    const frames = await phone.frames();
    expect(frames).toHaveLength(2);
    for (const frame of [...frames].reverse()) {
      await source.store.receive(frame);
      source.store.reconcile();
    }
    expect(
      source.store.driver.db.prepare("SELECT count(*) FROM operation_recovery").pluck().get()
    ).toBe(1n);
    const bad = artifact();
    try {
      bad.exec("UPDATE recovery_record_parts SET data=zeroblob(length(data)) WHERE part_index=1");
      await expect(phone.write(db => copyRecoveryFacts(bad, db))).rejects.toThrow(/分块|chunked/);
    } finally {
      bad.close();
    }
    expect(await phone.frames()).toEqual(frames);
    expect(await phone.rows("SELECT count(*) AS count FROM operation_recovery")).toEqual([
      { count: 1n },
    ]);
    expect(await nativePeerRequest(nativePeer.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    material.close();
    await phone?.close();
    await nativePeer.close();
  }
}, 30000);
