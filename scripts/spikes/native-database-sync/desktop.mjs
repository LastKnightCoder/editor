import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NativeReplica, canonicalRows, factTables, profile } from "./replica.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(join(root, "apps/desktop/package.json"));
const Database = require("better-sqlite3");
const { cppdb } = require(
  join(dirname(require.resolve("better-sqlite3/package.json")), "lib/util.js")
);
const runtime = process.versions.electron ? "electron" : "node";
const output = join(root, "output/native-database-sync");
const binding = join(output, `better-sqlite3-${runtime}/build/Release/better_sqlite3.node`);
const open = (filename, initialize) =>
  new NativeReplica(Database, cppdb, binding, filename, initialize);
const insert = (replica, id = 1, title = "来源待办") =>
  replica.db.prepare("INSERT INTO parent VALUES(?,?,?)").run(id, title, 0);
const count = (replica, table) =>
  replica.db.prepare(`SELECT count(*) FROM "${table}"`).pluck().get();
const send = (target, batch) => {
  target.receive(batch);
  return target.apply(target.prepare(batch.id));
};
const observations = [];
const owned = [];
const memory = () => {
  const value = open();
  owned.push(value);
  return value;
};
const pair = () => [memory(), memory()];
mkdirSync(output, { recursive: true });

if (process.argv[2] === "--crash") {
  const [, , , kind, filename, stage, file] = process.argv;
  const replica = open(filename, false);
  const fault = point => {
    if (point === stage) process.exit(kind === "write" ? 73 : 74);
  };
  if (kind === "write") replica.write(() => insert(replica), "crash-local", fault);
  else {
    const batch = JSON.parse(readFileSync(file, "utf8"));
    batch.payload = Buffer.from(batch.payload, "base64");
    replica.receive(batch);
    replica.apply(replica.prepare(batch.id), fault);
  }
  throw new Error("Crash point was not reached");
}

function probe(name, body, outcome = "verified") {
  try {
    const detail = body();
    const observedOutcome = detail?.blocksAdmission ? "admission-gap" : outcome;
    observations.push({ name, outcome: observedOutcome, detail });
    console.log(`${observedOutcome}: ${name}`);
  } finally {
    for (const replica of owned.splice(0)) if (replica.db.open) replica.close();
  }
}

probe("same-handle-capture-durable-pending", () => {
  const [source, target] = pair();
  const handle = target.db[cppdb];
  const { batch } = source.write(() => {
    insert(source);
    source.db.prepare("INSERT INTO child VALUES(?,?,?)").run(10, 1, "关联正文");
  });
  assert.equal(count(source, "_b0_outbox"), 1n);
  assert.equal(source.inspect(batch.payload).filter(row => row.indirect).length, 1);
  assert.equal(send(target, batch).status, "applied");
  assert.equal(count(target, "parent"), 1n);
  assert.equal(count(target, "child"), 1n);
  assert.equal(target.db[cppdb], handle);
  assert.equal(target.db.open, true);
  return {
    sqlite: target.db.prepare("SELECT sqlite_version()").pluck().get(),
    tables: source.inspect(batch.payload).map(row => row.table),
  };
});

probe("rollback-savepoint-and-pending-atomicity", () => {
  const source = memory();
  assert.throws(
    () =>
      source.write(() => {
        insert(source);
        throw new Error("business failure");
      }),
    /business failure/
  );
  assert.equal(count(source, "parent"), 0n);
  assert.equal(count(source, "_b0_outbox"), 0n);
  assert.equal(source.notices.length, 0);
  const { batch } = source.write(() => {
    insert(source);
    assert.throws(
      () =>
        source.write(() => {
          insert(source, 2, "回滚的子事务");
          throw new Error("savepoint");
        }),
      /savepoint/
    );
    source.db.prepare("INSERT INTO child VALUES(?,?,?)").run(10, 1, "外层保留");
  });
  assert.equal(
    source.inspect(batch.payload).some(row => row.table === "parent" && row.newValues[0] === 2n),
    false
  );
  assert.equal(count(source, "parent"), 1n);
  for (const stage of ["afterRows", "beforeCommit"]) {
    assert.throws(
      () =>
        source.write(
          () => insert(source, 3, "故障"),
          randomUUID(),
          point => {
            if (point === stage) throw new Error("injected");
          }
        ),
      /injected/
    );
    assert.equal(count(source, "parent"), 1n);
    assert.equal(count(source, "_b0_outbox"), 1n);
  }
  assert.equal(source.notices.length, 1);
});

probe("deferred-commit-failure-rolls-back-pending", () => {
  const source = memory();
  assert.throws(
    () => source.write(() => source.db.prepare("INSERT INTO cycle VALUES(1,999)").run()),
    /FOREIGN KEY/
  );
  assert.equal(count(source, "cycle"), 0n);
  assert.equal(count(source, "_b0_outbox"), 0n);
  assert.equal(source.notices.length, 0);
});

probe("typed-values-composite-keys-and-missing-versus-null", () => {
  const [source, target] = pair();
  const text = "中文\u0000🙂e\u0301";
  const number = 9223372036854775806n;
  const { batch } = source.write(() => {
    source.db
      .prepare("INSERT INTO typed VALUES(?,?,?,?,?,?)")
      .run(1, number, 1.25, text, Buffer.from([0, 255, 17]), null);
    source.db
      .prepare("INSERT INTO typed VALUES(?,?,?,?,?,?)")
      .run(2, null, null, "", Buffer.alloc(0), null);
    source.db.prepare("INSERT INTO composite VALUES(?,?,?)").run("复合键", number, Buffer.alloc(0));
  });
  assert.equal(send(target, batch).status, "applied");
  assert.deepEqual(
    target.db.prepare("SELECT * FROM typed ORDER BY id").all(),
    source.db.prepare("SELECT * FROM typed ORDER BY id").all()
  );
  assert.deepEqual(
    target.db.prepare("SELECT * FROM composite").all(),
    source.db.prepare("SELECT * FROM composite").all()
  );
  const update = source.write(() =>
    source.db.prepare("UPDATE typed SET text_value=NULL WHERE id=1").run()
  ).batch;
  const change = source.inspect(update.payload)[0];
  assert.equal(change.newValues[1], undefined);
  assert.equal(change.newValues[3], null);
  assert.equal(send(target, update).status, "applied");
  assert.equal(
    target.db.prepare("SELECT integer_value FROM typed WHERE id=1").pluck().get(),
    number
  );
  writeFileSync(join(output, `${runtime}-typed.changeset`), batch.payload);
  writeFileSync(
    join(output, `${runtime}-typed.json`),
    JSON.stringify(canonicalRows(source.inspect(batch.payload)), null, 2)
  );
  return { crossPlatformFixture: `${runtime}-typed.changeset` };
});

probe("trigger-facts-and-projections-happen-once", () => {
  const [source, target] = pair();
  const batch = source.write(() => insert(source)).batch;
  const triggersBefore = target.db
    .prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name")
    .all();
  assert.equal(send(target, batch).status, "applied");
  assert.equal(send(target, batch).status, "duplicate");
  assert.equal(count(target, "fact_event"), 1n);
  assert.equal(target.db.prepare("SELECT count FROM totals").pluck().get(), 1n);
  assert.equal(count(target, "_b0_outbox"), 0n);
  assert.equal(target.notices.length, 1);
  assert.deepEqual(
    target.db
      .prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name")
      .all(),
    triggersBefore
  );
});

probe("guard-triggers-survive-remote-apply", () => {
  const [source, target] = pair();
  // A deliberately invalid sender bypasses its guard; the receiver must still enforce its own guard.
  source.db.exec("DROP TRIGGER parent_guard");
  const batch = source.write(() => insert(source, 1, "forbidden")).batch;
  assert.equal(send(target, batch).status, "conflict");
  assert.equal(count(target, "parent"), 0n);
  assert.equal(count(target, "fact_event"), 0n);
  assert.equal(count(target, "_b0_receipts"), 0n);
  assert.equal(count(target, "_b0_inbox"), 1n);
  assert.equal(target.notices.length, 0);
  assert.equal(
    target.db
      .prepare("SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name='parent_guard'")
      .pluck()
      .get(),
    1n
  );
});

probe("unexpected-fact-side-effects-abort-whole-apply", () => {
  const [source, target] = pair();
  target.db.exec(
    "CREATE TRIGGER bad_extra AFTER INSERT ON parent BEGIN INSERT INTO fact_event VALUES(999,NEW.id,'unexpected'); END"
  );
  const batch = source.write(() => insert(source)).batch;
  target.receive(batch);
  assert.throws(() => target.apply(target.prepare(batch.id)), /unplanned fact/);
  assert.equal(count(target, "parent"), 0n);
  assert.equal(count(target, "fact_event"), 0n);
  assert.equal(target.db.prepare("SELECT count FROM totals").pluck().get(), 0n);
  assert.equal(count(target, "_b0_receipts"), 0n);
});

probe("cascade-replay-checks-foreign-keys-without-double-delete", () => {
  const [source, target] = pair();
  const initial = source.write(() => {
    insert(source);
    source.db.prepare("INSERT INTO child VALUES(10,1,'child')").run();
  }).batch;
  assert.equal(send(target, initial).status, "applied");
  const deletion = source.write(() =>
    source.db.prepare("DELETE FROM parent WHERE id=1").run()
  ).batch;
  assert.equal(send(target, deletion).status, "applied");
  for (const table of ["parent", "child", "fact_event"]) assert.equal(count(target, table), 0n);
  assert.equal(target.db.prepare("SELECT count FROM totals").pluck().get(), 0n);
  assert.equal(target.db.pragma("foreign_keys", { simple: true }), 1n);
  assert.deepEqual(target.db.pragma("foreign_key_check"), []);
  writeFileSync(join(output, `${runtime}-initial.changeset`), initial.payload);
  writeFileSync(join(output, `${runtime}-delete.changeset`), deletion.payload);
});

probe("cyclic-foreign-keys", () => {
  const [source, target] = pair();
  const initial = source.write(() => {
    source.db.exec(
      "INSERT INTO cycle VALUES(1,2),(2,1); INSERT INTO swapping VALUES(1,'a'),(2,'b')"
    );
  }).batch;
  assert.equal(send(target, initial).status, "applied");
  assert.deepEqual(target.db.pragma("foreign_key_check"), []);
  writeFileSync(join(output, `${runtime}-cycle-swap-initial.changeset`), initial.payload);
});

probe("unique-value-swap", () => {
  const [source, target] = pair();
  assert.equal(
    send(
      target,
      source.write(() => source.db.exec("INSERT INTO swapping VALUES(1,'a'),(2,'b')")).batch
    ).status,
    "applied"
  );
  const swap = source.write(() =>
    source.db.exec(
      "UPDATE swapping SET token='temporary' WHERE id=1; UPDATE swapping SET token='a' WHERE id=2; UPDATE swapping SET token='b' WHERE id=1"
    )
  ).batch;
  assert.deepEqual(source.db.prepare("SELECT * FROM swapping ORDER BY id").all(), [
    { id: 1n, token: "b" },
    { id: 2n, token: "a" },
  ]);
  const outcome = send(target, swap);
  const applied = outcome.status === "applied";
  assert.ok(applied || outcome.status === "conflict");
  assert.deepEqual(target.db.prepare("SELECT * FROM swapping ORDER BY id").all(), [
    { id: 1n, token: applied ? "b" : "a" },
    { id: 2n, token: applied ? "a" : "b" },
  ]);
  assert.equal(
    target.db.prepare("SELECT count(*) FROM _b0_receipts WHERE id=?").pluck().get(swap.id),
    applied ? 1n : 0n
  );
  assert.equal(
    target.db.prepare("SELECT state FROM _b0_inbox WHERE id=?").pluck().get(swap.id),
    applied ? "applied" : "conflict"
  );
  writeFileSync(join(output, `${runtime}-swap.changeset`), swap.payload);
  return { native: outcome.native, blocksAdmission: !applied };
});

probe("stale-plan-and-conflict-retain-input-without-receipt", () => {
  const [source, target] = pair();
  const initial = source.write(() => insert(source)).batch;
  target.receive(initial);
  const stale = target.prepare(initial.id);
  target.write(() => target.db.prepare("INSERT INTO composite VALUES('local',1,NULL)").run());
  assert.equal(target.apply(stale).status, "stale");
  assert.equal(target.apply(target.prepare(initial.id)).status, "applied");
  const remote = source.write(() =>
    source.db.prepare("UPDATE parent SET title='remote' WHERE id=1").run()
  ).batch;
  target.write(() => target.db.prepare("UPDATE parent SET title='local' WHERE id=1").run());
  const before = target.notices.length;
  assert.equal(send(target, remote).status, "conflict");
  assert.equal(target.db.prepare("SELECT title FROM parent WHERE id=1").pluck().get(), "local");
  assert.equal(
    target.db.prepare("SELECT count(*) FROM _b0_receipts WHERE id=?").pluck().get(remote.id),
    0n
  );
  assert.equal(target.notices.length, before);
  assert.equal(
    target.db.prepare("SELECT state FROM _b0_inbox WHERE id=?").pluck().get(remote.id),
    "conflict"
  );
});

probe("unique-swap-preserves-trigger-facts-and-references", () => {
  const [source, target] = pair();
  const initial = source.write(() => {
    insert(source, 1, "a");
    insert(source, 2, "b");
    source.db.exec("INSERT INTO child VALUES(10,1,'stable reference')");
  }).batch;
  assert.equal(send(target, initial).status, "applied");
  const update = source.write(() =>
    source.db.exec(
      "UPDATE parent SET title='temporary' WHERE id=1;UPDATE parent SET title='a' WHERE id=2;UPDATE parent SET title='b' WHERE id=1"
    )
  ).batch;
  assert.equal(send(target, update).status, "applied");
  assert.equal(count(target, "fact_event"), 2n);
  assert.equal(count(target, "child"), 1n);
  assert.equal(target.db.prepare("SELECT parent_id FROM child WHERE id=10").pluck().get(), 1n);
  assert.equal(target.db.prepare("SELECT count FROM totals").pluck().get(), 2n);
  assert.deepEqual(target.db.pragma("foreign_key_check"), []);
});

probe("receive-failure-rolls-back-rows-and-receipt-together", () => {
  for (const stage of ["afterRows", "beforeCommit"]) {
    const [source, target] = pair();
    const batch = source.write(() => insert(source)).batch;
    target.receive(batch);
    assert.throws(
      () =>
        target.apply(target.prepare(batch.id), point => {
          if (point === stage) throw new Error("receive fault");
        }),
      /receive fault/
    );
    assert.equal(count(target, "parent"), 0n);
    assert.equal(count(target, "_b0_receipts"), 0n);
    assert.equal(count(target, "_b0_inbox"), 1n);
    assert.equal(target.notices.length, 0);
    assert.equal(target.apply(target.prepare(batch.id)).status, "applied");
  }
});

probe("query-dependencies-include-cached-statements-and-views", () => {
  const source = memory();
  source.write(() => {
    insert(source);
    source.db.exec("INSERT INTO child VALUES(10,1,'child')");
  });
  const cached = source.db.prepare("SELECT * FROM parent_children WHERE id=?");
  const result = source.query(() => cached.all(1));
  for (const table of ["main.parent", "main.child"])
    assert.ok(result.dependencies.includes(table), `Missing dependency: ${table}`);
  assert.equal(result.value.length, 1);
  assert.throws(
    () =>
      source.query(() => {
        throw new Error("query failed");
      }),
    /query failed/
  );
  const repeated = source.query(() => [...cached.iterate(1)]);
  for (const table of ["main.parent", "main.child"])
    assert.ok(repeated.dependencies.includes(table));
  assert.equal(repeated.value.length, 1);
});

probe("schema-gates-and-corrupt-bytes-fail-closed", () => {
  const [source, target] = pair();
  const batch = source.write(() => insert(source)).batch;
  const incompatible = { ...batch, id: randomUUID(), profile: "future-profile" };
  assert.equal(send(target, incompatible).status, "versionRequired");
  assert.equal(count(target, "parent"), 0n);
  assert.equal(count(target, "_b0_inbox"), 1n);
  const damaged = batch.payload.subarray(0, Math.floor(batch.payload.length / 2));
  assert.throws(() => target.inspect(damaged));
  const typed = source.write(() =>
    source.db.prepare("INSERT INTO typed(id) VALUES(1)").run()
  ).batch;
  target.db.exec("DROP TABLE typed");
  target.receive(typed);
  assert.throws(() => target.apply(target.prepare(typed.id)), /shape mismatch/);
  assert.equal(count(target, "_b0_receipts"), 0n);
});

probe("fts-vector-functions-and-real-tau-schema-still-work", () => {
  const replica = memory();
  replica.db.exec(
    "CREATE VIRTUAL TABLE fts USING fts5(body); INSERT INTO fts VALUES('native session compatibility')"
  );
  assert.equal(
    replica.db.prepare("SELECT count(*) FROM fts WHERE fts MATCH 'compatibility'").pluck().get(),
    1n
  );
  const vec = require("sqlite-vec");
  vec.load(replica.db);
  assert.equal(replica.db.prepare("SELECT vec_distance_L2('[3,4]','[0,0]')").pluck().get(), 5);
  const tau = new Database(":memory:", { nativeBinding: binding });
  try {
    tau.exec(readFileSync(join(root, "packages/db-schema/schema/main.sql"), "utf8"));
    assert.deepEqual(tau.pragma("foreign_key_check"), []);
    assert.ok(
      tau
        .prepare(
          "SELECT count(*) FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        )
        .pluck()
        .get() > 0
    );
  } finally {
    tau.close();
  }
  return { vec: replica.db.prepare("SELECT vec_version()").pluck().get() };
});

probe("installed-product-driver-loads-without-spike-binding", () => {
  const product = new Database(":memory:");
  try {
    product.exec("CREATE TABLE test(id INTEGER PRIMARY KEY NOT NULL,value TEXT)");
    product.transaction(() =>
      product.prepare("INSERT INTO test VALUES(?,?)").run(1, "installed")
    )();
    assert.equal(product.prepare("SELECT value FROM test").pluck().get(), "installed");
    return {
      sqlite: product.prepare("SELECT sqlite_version()").pluck().get(),
      driver: require("better-sqlite3/package.json").version,
    };
  } finally {
    product.close();
  }
});

probe("real-process-crashes-preserve-atomicity-and-retry", () => {
  const source = memory();
  const batch = source.write(() => insert(source)).batch;
  const packet = join(output, `${runtime}-crash-packet.json`);
  writeFileSync(packet, JSON.stringify({ ...batch, payload: batch.payload.toString("base64") }));
  const codes = [];
  for (const kind of ["write", "receive"])
    for (const stage of ["afterRows", "beforeCommit"]) {
      const filename = join(output, `${runtime}-${kind}-${stage}-${randomUUID()}.db`);
      open(filename).close();
      const result = spawnSync(
        process.execPath,
        [fileURLToPath(import.meta.url), "--crash", kind, filename, stage, packet],
        { encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } }
      );
      assert.equal(
        result.status,
        kind === "write" ? 73 : 74,
        result.stderr || String(result.error)
      );
      codes.push(result.status);
      const recovered = open(filename, false);
      try {
        assert.equal(count(recovered, "parent"), 0n);
        assert.equal(count(recovered, "_b0_outbox"), 0n);
        assert.equal(count(recovered, "_b0_receipts"), 0n);
        if (kind === "receive") {
          assert.equal(count(recovered, "_b0_inbox"), 1n);
          assert.equal(recovered.apply(recovered.prepare(batch.id)).status, "applied");
          assert.equal(count(recovered, "parent"), 1n);
        }
        assert.deepEqual(recovered.db.pragma("integrity_check"), [{ integrity_check: "ok" }]);
      } finally {
        recovered.close();
      }
    }
  return { exitCodes: codes };
});

const report = {
  runtime,
  runId: process.env.TAU_NATIVE_RUN_ID,
  versions: process.versions,
  profile,
  factTables,
  observations,
  passed: observations.length,
  admitted: observations.every(item => item.outcome === "verified"),
  productFactoryIntegrated: false,
};
writeFileSync(join(output, `${runtime}-results.json`), JSON.stringify(report, null, 2));
console.log(
  JSON.stringify({ runtime, passed: observations.length, evidence: `${runtime}-results.json` })
);
