import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalRows, NativeReplica, profile } from "./replica.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const output = join(root, "output/native-database-sync");
const require = createRequire(join(root, "apps/desktop/package.json"));
const runtime = process.versions.electron ? "electron" : "node";
const Database = require("better-sqlite3");
const { cppdb } = require(
  join(dirname(require.resolve("better-sqlite3/package.json")), "lib/util.js")
);
const binding = join(output, `better-sqlite3-${runtime}/build/Release/better_sqlite3.node`);
const open = () => new NativeReplica(Database, cppdb, binding);
const packet = name => {
  const payload = readFileSync(join(output, name));
  return { id: name, payload, hash: createHash("sha256").update(payload).digest("hex"), profile };
};
const send = (replica, name) => {
  const batch = packet(name);
  replica.receive(batch);
  assert.equal(replica.apply(replica.prepare(batch.id)).status, "applied");
};
const observations = [];
const sort = rows => rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
for (const source of ["node", "electron"]) {
  const replica = open();
  try {
    const filename = `${source}-typed.changeset`;
    const rustRows = JSON.parse(
      readFileSync(join(output, `mobile-inspects-${source}.json`), "utf8")
    );
    assert.deepEqual(canonicalRows(replica.inspect(packet(filename).payload)), sort(rustRows));
    send(replica, filename);
    send(replica, `mobile-updates-${source}.changeset`);
    const row = replica.db.prepare("SELECT integer_value,text_value FROM typed WHERE id=1").get();
    assert.equal(row.integer_value, 9223372036854775806n);
    assert.equal(row.text_value, null);
    assert.equal(replica.db.prepare("SELECT count(*) FROM _b0_outbox").pluck().get(), 0n);
    observations.push({ name: `${source}-mobile-${runtime}-typed-roundtrip`, outcome: "verified" });
  } finally {
    replica.close();
  }
}
const replica = open();
try {
  send(replica, "mobile-initial.changeset");
  assert.equal(replica.db.prepare("SELECT count(*) FROM fact_event").pluck().get(), 1n);
  send(replica, "mobile-delete.changeset");
  assert.equal(replica.db.prepare("SELECT count(*) FROM parent").pluck().get(), 0n);
  assert.equal(replica.db.prepare("SELECT count FROM totals").pluck().get(), 0n);
  assert.deepEqual(replica.db.pragma("foreign_key_check"), []);
  observations.push({ name: `mobile-${runtime}-cascade-roundtrip`, outcome: "verified" });
} finally {
  replica.close();
}
writeFileSync(
  join(output, `cross-${runtime}.json`),
  JSON.stringify({ runtime, runId: process.env.TAU_NATIVE_RUN_ID, observations }, null, 2)
);
console.log(`${runtime}: ${observations.length} real native cross-runtime probes verified`);
