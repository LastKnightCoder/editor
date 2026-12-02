// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import * as Y from "yjs";
import { WhiteboardModel } from "@tau/collaboration";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { whiteboardPageReplicationPolicy } from "@tau/db-schema/schema/main/10_core.replication";
import type { ReplicaCheckpoint, TablePolicy } from "@tau/db-schema/replication";
import { ContentIdentityTable } from "../../main/modules/tables/content-identity";
import { WhiteboardDocumentRepository } from "../../main/modules/whiteboard-documents/repository";
import { upgradeWhiteboardPageKeys } from "../../main/modules/main-whiteboard-pages";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { namespace, exchange } from "./fixture";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0).reverse()) dispose();
});
function directory() {
  const path = mkdtempSync(join(tmpdir(), "tau-page-slots-"));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function db(path = ":memory:") {
  const value = new Database(path);
  value.exec(schema);
  cleanups.push(() => {
    if (value.open) value.close();
  });
  return value;
}
function fixture(database: Database.Database) {
  ContentIdentityTable.establishBaseline(database);
  const doc = new Y.Doc({ gc: false }),
    model = new WhiteboardModel(doc);
  model.submit(
    [
      { type: "create_page", title: "首张" },
      { type: "create_page", title: "第二张" },
    ],
    "source"
  );
  const repository = new WhiteboardDocumentRepository(database, "library"),
    value = repository.create("document", model, "board");
  model.dispose();
  doc.destroy();
  return value;
}
function legacy(database: Database.Database) {
  fixture(database);
  database.exec(
    "INSERT INTO white_board_contents(id,create_time,update_time,name,data,ref_count)VALUES(900,2,3,'未转换旧页','{}',0);DROP INDEX idx_whiteboard_page_key;ALTER TABLE white_board_contents DROP COLUMN page_key;"
  );
}
const material = (database: Database.Database) =>
  database
    .prepare(
      "SELECT rowid,id,create_time,update_time,hex(CAST(name AS BLOB)),hex(CAST(data AS BLOB)),ref_count,hex(CAST(img_url AS BLOB)) FROM white_board_contents ORDER BY id"
    )
    .raw()
    .all();
it("白板页槽位升级保留旧地址与所有材料，失败回滚且非文档旧页不猜身份", () => {
  const database = db();
  legacy(database);
  const before = material(database),
    aliases = database
      .prepare("SELECT * FROM entity_identities ORDER BY entity_kind,entity_id")
      .all();
  expect(() =>
    database.transaction(() => {
      upgradeWhiteboardPageKeys(database);
      throw new Error("interrupted");
    })()
  ).toThrow("interrupted");
  expect(
    database
      .prepare("PRAGMA table_info(white_board_contents)")
      .all()
      .some(
        column =>
          typeof column === "object" &&
          column !== null &&
          Reflect.get(column, "name") === "page_key"
      )
  ).toBe(false);
  expect(material(database)).toEqual(before);
  database.transaction(() => upgradeWhiteboardPageKeys(database))();
  expect(material(database)).toEqual(before);
  expect(
    database.prepare("SELECT * FROM entity_identities ORDER BY entity_kind,entity_id").all()
  ).toEqual(aliases);
  expect(
    database
      .prepare(
        "SELECT COUNT(*) FROM whiteboard_document_pages p JOIN white_board_contents c ON c.id=p.content_id WHERE c.page_key=json_array(p.document_id,p.page_id)"
      )
      .pluck()
      .get()
  ).toBe(2);
  expect(
    database.prepare("SELECT page_key FROM white_board_contents WHERE id=900").pluck().get()
  ).toBe(null);
  const changes = database.prepare("SELECT total_changes()").pluck().get();
  database.transaction(() => upgradeWhiteboardPageKeys(database))();
  expect(database.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});
it("错位的页生命周期或已有槽位明确拒绝，来源材料保留", () => {
  const database = db();
  fixture(database);
  database.exec("UPDATE white_board_contents SET page_key='different' WHERE id=1");
  expect(() => database.transaction(() => upgradeWhiteboardPageKeys(database))()).toThrow(
    "稳定槽位"
  );
  expect(
    database.prepare("SELECT page_key FROM white_board_contents WHERE id=1").pluck().get()
  ).toBe("different");
  database.exec(
    "UPDATE white_board_contents SET page_key=NULL,create_time=create_time+1 WHERE id=1"
  );
  expect(() => database.transaction(() => upgradeWhiteboardPageKeys(database))()).toThrow(
    "稳定槽位"
  );
});
it.runIf(process.env.TAU_REPLICA_MOBILE_PEER === "1")("Rust 开库页槽位与桌面逐行一致", () => {
  const path = directory(),
    file = join(path, "main.db"),
    database = db(file);
  legacy(database);
  const original = material(database);
  database.close();
  const schemaFile = join(path, "schema.sql");
  writeFileSync(schemaFile, schema);
  const result = spawnSync(
    resolve("../../output/native-database-sync/rust-target/debug/tau-replica-mobile-peer.exe"),
    ["--upgrade-keys", file, schemaFile],
    { encoding: "utf8", windowsHide: true }
  );
  expect(result.status, result.stderr).toBe(0);
  const upgraded = new Database(file);
  cleanups.push(() => upgraded.close());
  expect(material(upgraded)).toEqual(original);
  expect(
    upgraded
      .prepare(
        "SELECT count(*) FROM whiteboard_document_pages p JOIN white_board_contents c ON c.id=p.content_id WHERE c.page_key=json_array(p.document_id,p.page_id)"
      )
      .pluck()
      .get()
  ).toBe(2);
  expect(upgraded.pragma("foreign_key_check")).toEqual([]);
});

async function peer(actor: string, checkpoint?: ReplicaCheckpoint) {
  const database = db();
  const policies: Record<string, TablePolicy> = Object.fromEntries(
    readReplicationCatalog(database).map(table => [table.name, { scope: "local" }])
  );
  policies.white_board_contents = whiteboardPageReplicationPolicy;
  const store = await ReplicaStore.open(
    new ReplicaDriver({}, database),
    { ...namespace, actor },
    policies,
    checkpoint
  );
  cleanups.push(() => {
    if (store.driver.db.open) store.close();
  });
  return store;
}
it("同一页槽位并发建立只形成一个目标，不同页面的同号本机地址保持分离", async () => {
  const seed = await peer("seed"),
    a = await peer("a", seed.checkpoint()),
    b = await peer("b", seed.checkpoint());
  for (const [index, store] of [a, b].entries())
    store.write(database =>
      database
        .prepare(
          "INSERT INTO white_board_contents(id,create_time,update_time,name,page_key)VALUES(?,1,1,'current',json_array('document','common')),(?,1,1,'unique',json_array('document',?))"
        )
        .run(index + 1, index + 3, `unique-${index}`)
    );
  await exchange(a, b, true);
  await exchange(b, a, true);
  for (const store of [a, b]) {
    expect(
      store.driver.db
        .prepare("SELECT page_key FROM white_board_contents ORDER BY page_key")
        .pluck()
        .all()
    ).toEqual(['["document","common"]', '["document","unique-0"]', '["document","unique-1"]']);
    expect(store.backlog()).toEqual({
      waiting: false,
      conflict: false,
      invalid: false,
      incompatible: false,
    });
  }
  expect(a.logicalRows()).toEqual(b.logicalRows());
});

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "真实备份的页身份升级保留全部旧页和别名原字节",
  async () => {
    const file = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!file) throw new Error("只读来源缺失");
    const digest = async () => {
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(file)) hash.update(bytes);
      return hash.digest("hex");
    };
    const beforeHash = await digest(),
      source = new Database(file, { readonly: true, fileMustExist: true }),
      path = resolve("../../output/replica-business/whiteboard-pages-actual", randomUUID());
    mkdirSync(path, { recursive: true });
    try {
      await source.backup(join(path, "main.db"));
    } finally {
      source.close();
    }
    const database = new Database(join(path, "main.db"));
    cleanups.push(() => database.close());
    const before = material(database),
      aliases = database
        .prepare("SELECT * FROM entity_identities ORDER BY entity_kind,entity_id")
        .all();
    database.transaction(() => upgradeWhiteboardPageKeys(database))();
    expect(material(database)).toEqual(before);
    expect(
      database.prepare("SELECT * FROM entity_identities ORDER BY entity_kind,entity_id").all()
    ).toEqual(aliases);
    expect(database.pragma("foreign_key_check")).toEqual([]);
    expect(await digest()).toBe(beforeHash);
    const mapped = Number(
      database
        .prepare(
          "SELECT COUNT(*) FROM whiteboard_document_pages p JOIN white_board_contents c ON c.id=p.content_id WHERE c.page_key=json_array(p.document_id,p.page_id)"
        )
        .pluck()
        .get()
    );
    expect(mapped).toBeGreaterThan(0);
    writeFileSync(
      join(path, "summary.json"),
      JSON.stringify(
        {
          status: "passed",
          oldPages: before.length,
          mappedPages: mapped,
          allOriginalRowsAndAliasesPreserved: true,
          sourceUnchanged: true,
          fullObjectiveComplete: false,
        },
        null,
        2
      )
    );
  }
);
