import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import {
  compileReplicationProfile,
  canonicalJson,
  type TablePolicy,
} from "@tau/db-schema/replication";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { peer, policies, exchange } from "./fixture";
import type { ReplicaStore } from "@tau/database-replication/store";
const sql =
  "CREATE TABLE IF NOT EXISTS binary_packages(id INTEGER PRIMARY KEY AUTOINCREMENT,checksum TEXT NOT NULL,total_bytes INTEGER NOT NULL,chunk_count INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS binary_chunks(package_id INTEGER NOT NULL REFERENCES binary_packages(id),seq INTEGER NOT NULL,payload BLOB NOT NULL,PRIMARY KEY(package_id,seq))";
const declared: Record<string, TablePolicy> = {
  ...policies,
  binary_packages: {
    appendOnly: true,
    chunkedBlob: {
      partsTable: "binary_chunks",
      owner: "package_id",
      index: "seq",
      data: "payload",
      hash: "checksum",
      byteLength: "total_bytes",
      partCount: "chunk_count",
      chunkBytes: 4,
    },
  },
  binary_chunks: { appendOnly: true },
};
const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});

it("新增二进制业务只声明存储关系即可等待和校验，整数拥有者跨设备重映射", async () => {
  const left = await peer(undefined, ":memory:", "left", {
    initialize: db => db.exec(sql),
    policies: declared,
  });
  stores.push(left);
  const right = await peer(left.checkpoint(), ":memory:", "right", {
    initialize: db => db.exec(sql),
    policies: declared,
  });
  stores.push(right);
  const unrelated = Buffer.from([9, 9, 9, 9]),
    data = Buffer.from([0, 255, 1, 2, 3, 4, 5, 6, 7]),
    hash = createHash("sha256").update(data).digest("hex");
  right.write(db => {
    db.prepare("INSERT INTO binary_packages VALUES(42,?,?,1)").run(
      createHash("sha256").update(unrelated).digest("hex"),
      unrelated.length
    );
    db.prepare("INSERT INTO binary_chunks VALUES(42,0,?)").run(unrelated);
  });
  left.write(db =>
    db.prepare("INSERT INTO binary_packages VALUES(42,?,?,3)").run(hash, data.length)
  );
  expect(left.frames()).toHaveLength(0);
  left.write(db => db.prepare("INSERT INTO binary_chunks VALUES(42,0,?)").run(data.subarray(0, 4)));
  expect(left.frames()).toHaveLength(0);
  left.write(db => {
    db.prepare("INSERT INTO binary_chunks VALUES(42,1,?)").run(data.subarray(4, 8));
    db.prepare("INSERT INTO binary_chunks VALUES(42,2,?)").run(data.subarray(8));
  });
  await exchange(left, right, true);
  await exchange(right, left, true);
  for (const store of [left, right]) {
    const id = store.driver.db
      .prepare("SELECT id FROM binary_packages WHERE checksum=?")
      .pluck()
      .get(hash);
    if (id === undefined) throw new Error("已验证二进制材料缺失");
    expect(
      Buffer.concat(
        store.driver.db
          .prepare("SELECT payload FROM binary_chunks WHERE package_id=? ORDER BY seq")
          .pluck()
          .all(id) as Buffer[]
      )
    ).toEqual(data);
    expect(store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
  }
  expect(
    right.driver.db.prepare("SELECT id FROM binary_packages WHERE checksum=?").pluck().get(hash)
  ).not.toBe(42n);
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
});

it("分片关系和格式进入指纹，不安全的拥有者、字段和可修改材料拒绝编译", async () => {
  const db = new Database(":memory:");
  db.exec(sql);
  const digest = async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  try {
    const blob = declared.binary_packages.chunkedBlob;
    if (!blob) throw new Error("夹具分片声明缺失");
    const catalog = readReplicationCatalog(db),
      base = { binary_packages: declared.binary_packages, binary_chunks: declared.binary_chunks },
      profile = await compileReplicationProfile(catalog, base, digest);
    const changed = await compileReplicationProfile(
      catalog,
      {
        ...base,
        binary_packages: { ...base.binary_packages, chunkedBlob: { ...blob, chunkBytes: 8 } },
      },
      digest
    );
    expect(changed.hash).not.toBe(profile.hash);
    for (const override of [
      { partsTable: "missing" },
      { owner: "seq" },
      { hash: "total_bytes" },
      { chunkBytes: 0 },
    ])
      await expect(
        compileReplicationProfile(
          catalog,
          {
            ...base,
            binary_packages: { ...base.binary_packages, chunkedBlob: { ...blob, ...override } },
          },
          digest
        )
      ).rejects.toThrow(/分块/);
    await expect(
      compileReplicationProfile(catalog, { ...base, binary_chunks: { appendOnly: false } }, digest)
    ).rejects.toThrow(/分块/);
  } finally {
    db.close();
  }
});
