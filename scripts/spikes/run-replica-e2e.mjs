import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
  output = join(root, "output/replica-e2e"),
  runId = randomUUID(),
  run = join(output, "runs", runId);
const workerFile = join(run, "worker.mjs"),
  kernelFile = join(run, "kernel.mjs");
mkdirSync(run, { recursive: true });
const require = createRequire(join(root, "apps/desktop/package.json"));
const stressArgument = process.argv.indexOf("--stress-rounds"),
  stressRounds = stressArgument < 0 ? 0 : Number(process.argv[stressArgument + 1]);
assert(Number.isSafeInteger(stressRounds) && stressRounds >= 0, "Invalid stress rounds");
if (stressRounds)
  assert.equal(
    process.env.TAU_REPLICA_BENCH,
    "1",
    "Set TAU_REPLICA_BENCH=1 for multi-process stress"
  );
const { build } = require("esbuild");
const withoutEventWindow = process.argv.includes("--without-event-window");
if (!existsSync(join(output, "node_modules")))
  symlinkSync(
    join(root, "apps/desktop/node_modules"),
    join(output, "node_modules"),
    process.platform === "win32" ? "junction" : "dir"
  );
writeFileSync(join(output, "package.json"), '{"type":"module"}');
for (const script of process.argv.includes("--skip-build")
  ? []
  : ["../ensure-desktop-sqlite.mjs", "build-replica-e2e-mobile.mjs"]) {
  const result = spawnSync(process.execPath, [join(root, "scripts/spikes", script)], {
    stdio: "inherit",
  });
  if (result.error || result.status !== 0)
    throw result.error ?? new Error(`Build failed: ${script}`);
}
await build({
  entryPoints: [join(root, "scripts/spikes/replica-e2e/worker.ts")],
  outfile: workerFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  alias: {
    "@tau/database-replication": join(root, "packages/database-replication/src"),
    "@tau/db-schema": join(root, "packages/db-schema"),
    "@tau/collaboration": join(root, "packages/collaboration"),
  },
  external: ["better-sqlite3", "ws"],
  plugins: [
    {
      name: "raw-sql",
      setup(build) {
        build.onResolve({ filter: /\.sql\?raw$/ }, args => ({
          path: args.path.startsWith("@")
            ? require.resolve(args.path.slice(0, -4))
            : resolve(args.resolveDir, args.path.slice(0, -4)),
          namespace: "raw-sql",
        }));
        build.onLoad({ filter: /.*/, namespace: "raw-sql" }, args => ({
          contents: `export default ${JSON.stringify(readFileSync(args.path, "utf8"))}`,
          loader: "js",
        }));
      },
    },
  ],
});

const schema = `CREATE TABLE IF NOT EXISTS folders(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT,folder_id INTEGER REFERENCES folders(id),title TEXT NOT NULL UNIQUE,body TEXT NOT NULL,visits INTEGER NOT NULL DEFAULT 0,tags TEXT NOT NULL DEFAULT '[]',priority INTEGER NOT NULL DEFAULT 0,done INTEGER NOT NULL DEFAULT 0 CHECK(done IN(0,1)),completed_at INTEGER,CHECK((done=0 AND completed_at IS NULL)OR(done=1 AND completed_at IS NOT NULL)));
CREATE TABLE IF NOT EXISTS feature_records(id INTEGER PRIMARY KEY AUTOINCREMENT,payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS opaque(id INTEGER PRIMARY KEY AUTOINCREMENT,bits BLOB,wide INTEGER,real_value REAL,nullable TEXT);
CREATE TABLE IF NOT EXISTS reference_records(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS slot_documents(id INTEGER PRIMARY KEY AUTOINCREMENT,note_id INTEGER NOT NULL REFERENCES notes(id),slot TEXT NOT NULL,state BLOB NOT NULL,UNIQUE(note_id,slot));`;
const configuration = { source: randomUUID(), epoch: randomUUID() },
  policies = {
    notes: {
      atomicGroups: [["done", "completed_at"]],
      codecs: { body: "yjs-text@2", visits: "counter@1", tags: "set@1" },
    },
    reference_records: {
      codecs: { payload: "record-list@1" },
      jsonReferences: {
        payload: [
          {
            path: ["*", "target_id"],
            targetTable: "notes",
            discriminator: "kind",
            variants: { note: "notes", folder: "folders" },
          },
        ],
      },
    },
    slot_documents: {
      identity: "keyed",
      identityKey: ["note_id", "slot"],
      codecs: { state: "node-document@1" },
    },
  };
// Generate the shared genesis once; every device receives the same stable identities.
await build({
  stdin: {
    contents: `export {standardReplicaCodecs} from ${JSON.stringify(join(root, "packages/collaboration/replication.ts"))};export {createKeyedNodeDocument,NodeTree,readNodeDocument,validateNodeDocument} from ${JSON.stringify(join(root, "packages/collaboration/src/index.ts"))};export {prepareContentContract} from ${JSON.stringify(join(root, "packages/db-schema/content-contracts.ts"))};export * as Y from 'yjs';export {ReplicaDriver} from ${JSON.stringify(join(root, "apps/desktop/src-electron/main/modules/database-replication/driver.ts"))};export {ReplicaStore} from ${JSON.stringify(join(root, "packages/database-replication/src/store.ts"))};`,
    resolveDir: join(root, "apps/desktop"),
    sourcefile: "replica-kernel.ts",
  },
  outfile: kernelFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  alias: {
    "@tau/database-replication": join(root, "packages/database-replication/src"),
    "@tau/db-schema": join(root, "packages/db-schema"),
    "@tau/collaboration": join(root, "packages/collaboration"),
  },
  external: ["better-sqlite3"],
  plugins: [
    {
      name: "sql",
      setup(build) {
        build.onResolve({ filter: /\.sql\?raw$/ }, args => ({
          path: require.resolve(args.path.slice(0, -4)),
          namespace: "sql",
        }));
        build.onLoad({ filter: /.*/, namespace: "sql" }, args => ({
          contents: `export default ${JSON.stringify(readFileSync(args.path, "utf8"))}`,
          loader: "js",
        }));
      },
    },
  ],
});
const { ReplicaDriver, ReplicaStore, standardReplicaCodecs } = await import(
  pathToFileURL(kernelFile)
);
const nativeBinding = join(
    dirname(require.resolve("better-sqlite3/package.json")),
    "build/Release/better_sqlite3.node"
  ),
  driver = new ReplicaDriver({ nativeBinding });
driver.db.exec(schema);
const seed = await ReplicaStore.open(
    driver,
    { ...configuration, actor: randomUUID() },
    policies,
    undefined,
    undefined,
    standardReplicaCodecs
  ),
  checkpoint = seed.checkpoint();
seed.close();
const actors = [],
  all = [],
  observations = [],
  stressSamples = [];
const note = (name, detail) => {
  observations.push({ name, outcome: "verified", detail });
  console.log(`verified: ${name}`);
};
async function actor(name, role, relay, directoryOverride) {
  const directory = directoryOverride ?? join(run, name);
  mkdirSync(directory, { recursive: true });
  const config = {
    role,
    directory,
    schema,
    nativeBinding,
    nativeExecutable: join(
      root,
      "output/native-database-sync/rust-target/debug/tau-replica-mobile-peer.exe"
    ),
    configuration: { ...configuration, actor: randomUUID() },
    checkpoint,
    policies,
    relay,
    ...(withoutEventWindow ? { eventWindow: false } : {}),
  };
  const file = join(directory, "private-config.json");
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  const child = spawn(process.execPath, [workerFile, file], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  const pending = new Map();
  let readyResolve, readyReject;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  let fatalError;
  const fail = error => {
    fatalError ??= error;
    readyReject(error);
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
  };
  const processInfo = {
    name,
    role,
    child,
    config,
    request(command, extra = {}) {
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        if (fatalError && command !== "stop") {
          reject(fatalError);
          return;
        }
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${name}: ${command} timed out`));
        }, 30000);
        pending.set(id, { resolve, reject, timer });
        child.send({ id, command, ...extra }, error => {
          if (error) fail(error);
        });
      });
    },
  };
  child.stdout.on("data", chunk => {
    try {
      appendFileSync(join(directory, "worker.log"), chunk);
      process.stderr.write(`[${name}] ${chunk.toString()}`);
    } catch (error) {
      fail(error);
    }
  });
  child.on("message", message => {
    try {
      if (
        !message ||
        typeof message !== "object" ||
        !["ready", "response", "committed"].includes(message.type)
      )
        throw new Error(`${name}: invalid control message`);
      if (message.type === "ready") readyResolve();
      else if (message.type === "response") {
        const item = pending.get(message.id);
        if (item) {
          clearTimeout(item.timer);
          pending.delete(message.id);
          if (message.ok) item.resolve(message.value);
          else item.reject(new Error(message.error));
        }
      }
    } catch (error) {
      fail(error);
    }
  });
  child.on("exit", code => {
    fail(new Error(`${name} exited: ${code}`));
  });
  child.on("error", fail);
  all.push(processInfo);
  await ready;
  return processInfo;
}
async function converged(peers) {
  for (let attempt = 0; attempt < 200; attempt++) {
    await Promise.all(peers.map(peer => peer.request("flush")));
    const states = await Promise.all(peers.map(peer => peer.request("state")));
    if (new Set(states.map(state => state.digest)).size === 1) {
      assert.ok(
        states.every(state => state.pageGeneration === 1 && state.mainConnectionGeneration === 1)
      );
      return states;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("Devices did not converge");
}
const text = value => ({ kind: "text", value }),
  integer = value => ({ kind: "integer", value: String(value) });
try {
  let relay = await actor("relay", "relay");
  const relayInfo = JSON.parse(
    readFileSync(join(relay.config.directory, "relay-private.json"), "utf8")
  );
  await assert.rejects(
    actor("failed-startup-phone", "phone", { url: "http://192.0.2.1", token: "fixture-only" })
  );
  assert.notEqual(all.at(-1)?.child.exitCode, 0);
  note("startup-failure-reports-nonzero-exit", {});
  const detached = await actor("disconnected-phone", "phone", relayInfo);
  const detachedState = await detached.request("state");
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Disconnected worker did not stop")), 8000);
    detached.child.once("exit", code => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  detached.child.disconnect();
  assert.equal(await exited, 0);
  const deadline = performance.now() + 8000;
  for (;;) {
    try {
      process.kill(detachedState.nativePid, 0);
    } catch (error) {
      if (error.code === "ESRCH") break;
      throw error;
    }
    assert(performance.now() < deadline, "Disconnected worker left its native child running");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  note("controller-disconnect-stops-worker-and-native-child", {});
  for (const [name, role] of [
    ["pc-a", "pc"],
    ["pc-b", "pc"],
    ["phone-a", "phone"],
    ["phone-b", "phone"],
  ])
    actors.push(await actor(name, role, relayInfo));
  for (const peer of actors)
    assert.deepEqual(await peer.request("emit-diagnostics"), { acknowledged: true });
  note("process-diagnostics-isolated-from-control-channel", { devices: actors.length });
  for (const peer of actors) await peer.request("pause");
  for (const peer of actors)
    await peer.request("write", {
      statements: [
        { sql: "INSERT INTO folders(id,title)VALUES(42,?)", parameters: [text(peer.name)] },
        {
          sql: "INSERT INTO notes(id,folder_id,title,body)VALUES(42,42,?,?)",
          parameters: [text(peer.name), text(peer.name + " 正文")],
        },
      ],
    });
  for (const peer of actors) await peer.request("resume");
  let states = await converged(actors);
  assert.ok(
    states.every(state => state.rows.filter(row => !row.deleted).length === actors.length * 2)
  );
  for (const peer of actors) {
    const result = await peer.request("query", {
      sql: "SELECT n.title,f.title AS folder FROM notes n JOIN folders f ON f.id=n.folder_id ORDER BY n.title",
    });
    assert.deepEqual(
      result.map(row => [row.title.value, row.folder.value]),
      actors.map(actor => [actor.name, actor.name]).sort((a, b) => a[0].localeCompare(b[0]))
    );
  }
  note("multi-pc-multi-rust-phone-offline-inserts", {
    devices: actors.map(actor => actor.role),
    sameLocalId: 42,
    logicalRows: states[0].rows.length,
  });
  await actors[0].request("write", {
    statements: [
      { sql: "UPDATE notes SET body=? WHERE title='pc-a'", parameters: [text("共同底稿")] },
    ],
  });
  await converged(actors);
  const beforePids = states.map(state => state.nativePid ?? null);
  for (const peer of actors) await peer.request("pause");
  for (const [index, peer] of actors.entries()) {
    const statements = [];
    if (peer.name === "pc-a")
      statements.push({
        sql: "UPDATE notes SET body=? WHERE title='pc-a'",
        parameters: [text("左共同底稿")],
      });
    if (peer.name === "phone-a")
      statements.push({
        sql: "UPDATE notes SET body=? WHERE title='pc-a'",
        parameters: [text("共同底稿右")],
      });
    statements.push(
      {
        sql: "UPDATE notes SET visits=visits+1,tags=json_insert(tags,'$[#]',?) WHERE title='pc-a'",
        parameters: [text(peer.name)],
      },
      {
        sql: "UPDATE notes SET done=1,completed_at=? WHERE title=?",
        parameters: [integer(index + 10), text(peer.name)],
      }
    );
    await peer.request("write", { statements });
  }
  for (const peer of actors) await peer.request("resume");
  states = await converged(actors);
  assert.deepEqual(
    states.map(state => state.nativePid ?? null),
    beforePids
  );
  note("concurrent-fields-and-native-connections-retained", {
    eventCounts: states.map(state => state.frames),
  });
  for (const peer of actors) {
    const rows = await peer.request("query", {
      sql: "SELECT body,visits,tags FROM notes WHERE title='pc-a'",
    });
    assert.equal(rows[0].body.value, "左共同底稿右");
    assert.equal(rows[0].visits.value, String(actors.length));
    assert.deepEqual(JSON.parse(rows[0].tags.value).sort(), actors.map(peer => peer.name).sort());
  }
  note("crdt-text-counter-set-convergence", {
    text: "左共同底稿右",
    increments: actors.length,
    tags: actors.length,
  });
  const late = await actor("phone-c", "phone", relayInfo);
  actors.push(late);
  await converged(actors);
  note("late-phone-backfill", { devices: actors.length });
  const phone = actors.find(actor => actor.name === "phone-a");
  await phone.request("pause");
  await assert.rejects(
    phone.request("write", {
      statements: [
        { sql: "INSERT INTO notes(title,body)VALUES('中断输入','未确认')", parameters: [] },
      ],
      crashBeforeCommit: true,
    })
  );
  await phone.request("restart-native");
  await phone.request("write", {
    statements: [
      { sql: "INSERT INTO notes(title,body)VALUES('中断输入','重试已保存')", parameters: [] },
    ],
  });
  await converged(actors);
  for (const peer of actors) {
    const result = await peer.request("query", {
      sql: "SELECT title,body FROM notes WHERE title='中断输入'",
    });
    assert.deepEqual(result, [{ title: text("中断输入"), body: text("重试已保存") }]);
  }
  note("rust-process-crash-rolls-back-then-retries-once", { devices: actors.length });
  await actors[0].request("write", {
    statements: [
      { sql: "INSERT INTO feature_records(payload)VALUES(?)", parameters: [text("新增业务状态")] },
      { sql: "UPDATE notes SET priority=9 WHERE title='pc-a'", parameters: [] },
    ],
  });
  await converged(actors);
  for (const peer of actors) {
    assert.deepEqual(await peer.request("query", { sql: "SELECT payload FROM feature_records" }), [
      { payload: text("新增业务状态") },
    ]);
    assert.deepEqual(
      await peer.request("query", { sql: "SELECT priority FROM notes WHERE title='pc-a'" }),
      [{ priority: integer(9) }]
    );
  }
  note("automatic-new-table-and-column-with-unchanged-provider", {
    newTable: "feature_records",
    newColumn: "priority",
  });
  for (const peer of actors) await peer.request("pause");
  for (const peer of actors)
    await peer.request("write", {
      statements: [
        {
          sql: "INSERT INTO reference_records(title,payload)VALUES(?,json_array(json_object('id','note','kind','note','target_id',(SELECT id FROM notes WHERE title='pc-a'),'count',42),json_object('id','folder','kind','folder','target_id',(SELECT id FROM folders WHERE title='pc-a'))))",
          parameters: [text(peer.name)],
        },
      ],
    });
  for (const peer of actors) await peer.request("resume");
  await converged(actors);
  for (const peer of actors) {
    const links = await peer.request("query", {
      sql: "SELECT r.title,n.title AS target,json_extract(r.payload,'$[0].count') AS retained FROM reference_records r JOIN notes n ON n.id=json_extract(r.payload,'$[0].target_id') ORDER BY r.title",
    });
    assert.deepEqual(
      links.map(row => [row.title.value, row.target.value, row.retained.value]),
      actors.map(actor => [actor.name, "pc-a", "42"]).sort((a, b) => a[0].localeCompare(b[0]))
    );
    const groups = await peer.request("query", {
      sql: "SELECT r.title,f.title AS target FROM reference_records r JOIN folders f ON f.id=json_extract(r.payload,'$[1].target_id') ORDER BY r.title",
    });
    assert.deepEqual(
      groups.map(row => [row.title.value, row.target.value]),
      actors.map(actor => [actor.name, "pc-a"]).sort((a, b) => a[0].localeCompare(b[0]))
    );
  }
  note("typed-json-references-cross-native-addresses", {
    devices: actors.length,
    polymorphic: true,
    nonReferenceNumbersPreserved: true,
  });
  const {
    createKeyedNodeDocument,
    NodeTree,
    readNodeDocument,
    validateNodeDocument,
    prepareContentContract,
    Y,
  } = await import(pathToFileURL(kernelFile).href);
  states = await converged(actors);
  const owner = states[0].rows.find(
    row => row.ref.table === "notes" && row.fields.title?.value.values?.[0]?.value === "pc-a"
  )?.ref;
  assert(owner, "Missing portable owner identity");
  const paragraph = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  for (const peer of actors) await peer.request("pause");
  for (const [name, input] of [
    ["pc-a", "电脑描述"],
    ["phone-a", "手机描述"],
  ]) {
    const doc = await createKeyedNodeDocument(owner, "description", paragraph.id, {
        [paragraph.id]: paragraph.contract,
      }),
      tree = new NodeTree(doc);
    try {
      tree.insertText(String(tree.read()[0]?.collabId), 0, input, null);
      const creator = actors.find(peer => peer.name === name);
      assert(creator);
      await creator.request("write", {
        statements: [
          {
            sql: "INSERT INTO slot_documents(note_id,slot,state)SELECT id,'description',? FROM notes WHERE title='pc-a'",
            parameters: [
              { kind: "blob", value: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("hex") },
            ],
          },
        ],
      });
    } finally {
      tree.dispose();
      doc.destroy();
    }
  }
  for (const peer of actors) await peer.request("resume");
  await converged(actors);
  for (const peer of actors) {
    const rows = await peer.request("query", { sql: "SELECT state FROM slot_documents" });
    assert.equal(rows.length, 1);
    const doc = new Y.Doc({ gc: false });
    try {
      Y.applyUpdate(doc, Buffer.from(rows[0].state.value, "hex"));
      await validateNodeDocument(doc);
      const content = readNodeDocument(doc);
      assert.equal(content.content.length, 1);
      assert(JSON.stringify(content.content).includes("电脑描述"));
      assert(JSON.stringify(content.content).includes("手机描述"));
    } finally {
      doc.destroy();
    }
  }
  note("pc-phone-offline-owned-slot-node-document-convergence", {
    devices: actors.length,
    sharedParagraph: true,
    inputsPreserved: true,
  });
  await phone.request("write", {
    statements: [
      {
        sql: "INSERT INTO opaque(id,bits,wide,real_value)VALUES(9223372036854775806,x'00ff',9223372036854775806,1.25)",
        parameters: [],
      },
    ],
  });
  await converged(actors);
  for (const peer of actors) {
    const [row] = await peer.request("query", {
      sql: "SELECT bits,wide,real_value,nullable FROM opaque",
    });
    assert.deepEqual(row, {
      bits: { kind: "blob", value: "00ff" },
      wide: integer("9223372036854775806"),
      real_value: { kind: "real", value: 1.25 },
      nullable: { kind: "null" },
    });
  }
  note("native-wide-integers-blob-real-null", { wide: "9223372036854775806" });
  await late.request("pause");
  await actors
    .find(actor => actor.name === "pc-b")
    .request("write", {
      statements: [
        { sql: "DELETE FROM notes WHERE title='pc-b'", parameters: [] },
        { sql: "DELETE FROM folders WHERE title='pc-b'", parameters: [] },
      ],
    });
  await late.request("write", {
    statements: [
      { sql: "UPDATE notes SET body='迟到的离线编辑' WHERE title='pc-b'", parameters: [] },
    ],
  });
  await late.request("resume");
  await converged(actors);
  for (const peer of actors)
    assert.deepEqual(
      await peer.request("query", { sql: "SELECT title FROM notes WHERE title='pc-b'" }),
      []
    );
  note("offline-delete-tombstone-prevents-resurrection", {});
  const relayDirectory = relay.config.directory;
  for (const peer of actors) await peer.request("pause");
  await relay.request("stop");
  relay = await actor("relay-restarted", "relay", undefined, relayDirectory);
  const restarted = JSON.parse(readFileSync(join(relayDirectory, "relay-private.json"), "utf8"));
  for (const peer of actors) await peer.request("set-relay", { relay: restarted });
  await converged(actors);
  note("independent-relay-process-restart-and-backfill", { devices: actors.length });
  if (stressRounds) {
    const samples = stressSamples,
      expected = new Set();
    const before = (
      await actors[0].request("query", { sql: "SELECT visits FROM notes WHERE title='pc-a'" })
    )[0].visits.value;
    for (let round = 0; round < stressRounds; round++) {
      const start = performance.now();
      for (const peer of actors) await peer.request("pause");
      await Promise.all(
        actors.map((peer, index) => {
          const key = `stress:${round}:${peer.name}`;
          expected.add(key);
          return peer.request("write", {
            statements: [
              { sql: "UPDATE notes SET visits=visits+1 WHERE title='pc-a'", parameters: [] },
              { sql: "INSERT INTO feature_records(payload)VALUES(?)", parameters: [text(key)] },
              {
                sql: "UPDATE reference_records SET payload=json_set(payload,'$[0].count',?) WHERE title=?",
                parameters: [integer(round + index), text(peer.name)],
              },
            ],
          });
        })
      );
      if (round > 0 && round % 10 === 0)
        await actors.find(peer => peer.role === "phone").request("restart-native");
      for (const peer of [...actors].reverse()) await peer.request("resume");
      states = await converged(actors);
      samples.push(performance.now() - start);
      if ((round + 1) % 10 === 0)
        console.log(`stress verified: ${round + 1}/${stressRounds} rounds`);
    }
    for (const peer of actors) {
      const visits = (
        await peer.request("query", { sql: "SELECT visits FROM notes WHERE title='pc-a'" })
      )[0].visits.value;
      assert.equal(BigInt(visits), BigInt(before) + BigInt(stressRounds * actors.length));
      const actual = await peer.request("query", {
        sql: "SELECT payload FROM feature_records WHERE payload LIKE 'stress:%'",
      });
      assert.deepEqual(new Set(actual.map(row => row.payload.value)), expected);
      assert.equal(actual.length, expected.size);
    }
    assert(
      states.every(state =>
        withoutEventWindow
          ? state.replayDiagnostics?.windowCommits === 0
          : state.replayDiagnostics?.windowCommits > 0
      ),
      "Replay diagnostics must match the selected bounded-window control"
    );
    note("multi-process-repeated-offline-restarts-stress", {
      rounds: stressRounds,
      devices: actors.length,
      transactions: stressRounds * actors.length,
      statements: stressRounds * actors.length * 3,
      batchMilliseconds: samples,
      replayDiagnostics: states.map((state, index) => ({
        device: actors[index].name,
        ...state.replayDiagnostics,
      })),
      nativeDiagnostics: states.map((state, index) => ({
        device: actors[index].name,
        ...state.nativeDiagnostics,
      })),
    });
  }
  const relayState = await relay.request("state");
  states = await converged(actors);
  const eventObjects = relayState.objects.filter(object => object.name.includes("/events/"));
  assert.equal(eventObjects.length, new Set(states.flatMap(state => state.frameIds)).size);
  note("server-stores-immutable-event-union-without-echo", {
    eventObjects: eventObjects.length,
    maximumObjectBytes: Math.max(...eventObjects.map(object => object.bytes)),
  });
  writeFileSync(
    join(run, "summary.json"),
    JSON.stringify(
      {
        runId,
        devices: actors.length,
        observations,
        runtime: {
          node: process.version,
          eventWindow: withoutEventWindow ? "disabled" : "bounded",
          workerSha256: createHash("sha256").update(readFileSync(workerFile)).digest("hex"),
          kernelSha256: createHash("sha256").update(readFileSync(kernelFile)).digest("hex"),
          nativeBindingSha256: createHash("sha256")
            .update(readFileSync(nativeBinding))
            .digest("hex"),
        },
        passed: true,
        allIndependentProcesses: true,
        realRustStorage: true,
        userLibrariesTouched: false,
      },
      null,
      2
    )
  );
  console.log(`Evidence: ${join(run, "summary.json")}`);
} catch (error) {
  writeFileSync(
    join(run, "failure.json"),
    JSON.stringify(
      {
        runId,
        passed: false,
        stressRounds,
        completedStressRounds: stressSamples.length,
        observations,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  throw error;
} finally {
  for (const peer of all.reverse()) {
    if (peer.child.exitCode === null) await peer.request("stop").catch(() => undefined);
    if (peer.child.exitCode === null) peer.child.kill();
  }
}
