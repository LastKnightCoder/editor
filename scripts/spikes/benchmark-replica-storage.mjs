import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

assert.equal(
  process.env.TAU_REPLICA_BENCH,
  "1",
  "Set TAU_REPLICA_BENCH=1 to run the storage benchmark"
);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = join(root, "output/replica-business");
const require = createRequire(join(root, "apps/desktop/package.json"));
const argument = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const source = resolve(
  argument(
    "--source",
    join(JSON.parse(readFileSync(join(output, "latest-audit.json"))).directory, "data.db")
  )
);
const storage = argument("--storage", "disk");
const writes = Number(argument("--writes", "3"));
const batch = Number(argument("--batch", "1"));
assert(["disk", "memory"].includes(storage), "Storage must be disk or memory");
assert(Number.isSafeInteger(writes) && writes > 0 && Number.isSafeInteger(batch) && batch > 0);
const filename = join(output, "storage-benchmark-kernel.mjs");
if (!process.argv.includes("--worker")) {
  const { build } = require("esbuild");
  mkdirSync(output, { recursive: true });
  if (!existsSync(join(output, "node_modules")))
    symlinkSync(
      join(root, "apps/desktop/node_modules"),
      join(output, "node_modules"),
      process.platform === "win32" ? "junction" : "dir"
    );
  await build({
    stdin: {
      contents:
        "export {ReplicaStore} from " +
        JSON.stringify(join(root, "packages/database-replication/src/store.ts")) +
        ";export {ReplicaDriver} from " +
        JSON.stringify(
          join(root, "apps/desktop/src-electron/main/modules/database-replication/driver.ts")
        ) +
        ";",
      resolveDir: root,
      sourcefile: "storage-benchmark-kernel.ts",
    },
    outfile: filename,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["better-sqlite3"],
    alias: {
      "@tau/database-replication": join(root, "packages/database-replication/src"),
      "@tau/db-schema": join(root, "packages/db-schema"),
    },
    plugins: [
      {
        name: "raw-sql",
        setup(build) {
          build.onResolve({ filter: /\.sql\?raw$/ }, args => ({
            path: require.resolve(args.path.slice(0, -4)),
            namespace: "raw-sql",
          }));
          build.onLoad({ filter: /.*/, namespace: "raw-sql" }, args => ({
            contents: "export default " + JSON.stringify(readFileSync(args.path, "utf8")),
            loader: "js",
          }));
        },
      },
    ],
  });
  const directory = join(output, "benchmarks", randomUUID());
  mkdirSync(directory, { recursive: true });
  const sizes = argument("--rows", "100,1000").split(",").map(Number);
  assert(sizes.every(size => Number.isSafeInteger(size) && size > 0));
  const cases = [];
  for (const size of sizes) {
    const report = join(directory, size + ".json");
    const result = spawnSync(
      process.execPath,
      [
        "--max-old-space-size=4096",
        fileURLToPath(import.meta.url),
        "--worker",
        "--source",
        source,
        "--storage",
        storage,
        "--writes",
        String(writes),
        "--batch",
        String(batch),
        "--rows",
        String(size),
        "--report",
        report,
      ],
      {
        cwd: root,
        env: process.env,
        stdio: "inherit",
        timeout: Number(argument("--timeout", "120000")),
      }
    );
    if (result.error || result.status !== 0) {
      cases.push({
        rows: size,
        passed: false,
        error: result.error?.message || "Worker exit " + result.status,
      });
      continue;
    }
    cases.push(JSON.parse(readFileSync(report)));
  }
  writeFileSync(
    join(directory, "summary.json"),
    JSON.stringify(
      { scope: "storage-only-real-operation-samples", sourceReadOnly: true, cases },
      null,
      2
    )
  );
  console.log("Benchmark evidence: " + join(directory, "summary.json"));
  if (cases.some(item => !item.passed)) process.exitCode = 1;
} else {
  const { ReplicaStore, ReplicaDriver } = await import(pathToFileURL(filename).href);
  const Database = require("better-sqlite3");
  const input = new Database(source, { readonly: true, fileMustExist: true }).defaultSafeIntegers();
  const size = Number(argument("--rows"));
  const schema = input
    .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='operation'")
    .pluck()
    .get();
  const raw = input.prepare("SELECT * FROM operation ORDER BY id LIMIT ?").raw().all(size);
  input.close();
  assert.equal(raw.length, size, "Requested sample exceeds source row count");
  const nativeBinding = join(
    dirname(require.resolve("better-sqlite3/package.json")),
    "build/Release/better_sqlite3.node"
  );
  const options = {
    nativeBinding,
    configure: db => {
      if (db.name && db.name !== ":memory:") db.pragma("journal_mode=WAL");
      db.pragma("synchronous=FULL");
    },
  };
  const sourceDriver = new ReplicaDriver(
    options,
    storage === "disk" ? join(dirname(argument("--report")), size + "-source.db") : ":memory:"
  );
  sourceDriver.db.exec(schema);
  const insert = sourceDriver.db.prepare("INSERT INTO operation VALUES(?,?,?,?,?)");
  sourceDriver.db.transaction(() => {
    for (const row of raw) insert.run(...row);
  })();
  const namespace = { source: randomUUID(), epoch: randomUUID() };
  let started = performance.now();
  const left = await ReplicaStore.open(sourceDriver, { ...namespace, actor: "left" });
  const bootstrapMs = performance.now() - started;
  const targetDriver = new ReplicaDriver(
    options,
    storage === "disk" ? join(dirname(argument("--report")), size + "-target.db") : ":memory:"
  );
  targetDriver.db.exec(schema);
  const joining = performance.now();
  const right = await ReplicaStore.open(
    targetDriver,
    { ...namespace, actor: "right" },
    {},
    left.checkpointSource()
  );
  const joinMs = performance.now() - joining;
  const digest = store => {
    const hash = createHash("sha256");
    for (const page of store.logicalRowPages())
      for (const row of page) hash.update(JSON.stringify(row) + "\n");
    return hash.digest("hex");
  };
  const localMs = [],
    receiveMs = [],
    idleMs = [];
  try {
    let sent = 0;
    for (let index = 0; index < writes; index++) {
      started = performance.now();
      left.write(db =>
        db
          .prepare(
            "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action) VALUES(1,1,'card','benchmark')"
          )
          .run()
      );
      localMs.push(performance.now() - started);
      if ((index + 1) % batch !== 0 && index + 1 !== writes) continue;
      started = performance.now();
      const frames = left.frames();
      for (const frame of frames.slice(sent)) await right.receive(frame);
      sent = frames.length;
      right.reconcile();
      receiveMs.push(performance.now() - started);
      if (index + 1 === writes) assert.equal(digest(right), digest(left), "Replica rows diverged");
    }
    for (let index = 0; index < 3; index++) {
      started = performance.now();
      right.reconcile();
      idleMs.push(performance.now() - started);
    }
    const result = {
      rows: size,
      passed: true,
      storage,
      writes,
      batch,
      bootstrapMs,
      joinMs,
      localMs,
      receiveMs,
      idleMs,
      memory: process.memoryUsage(),
      runtime: process.version,
      platform: process.platform,
      sqliteVersion: sourceDriver.db.prepare("SELECT sqlite_version()").pluck().get(),
      journalMode: sourceDriver.db.pragma("journal_mode", { simple: true }),
      synchronous: Number(sourceDriver.db.pragma("synchronous", { simple: true })),
    };
    writeFileSync(argument("--report"), JSON.stringify(result, null, 2));
    const summary = values => {
      const sorted = [...values].sort((a, b) => a - b);
      return {
        minimum: sorted[0],
        median: sorted[Math.floor(sorted.length / 2)],
        p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
        maximum: sorted.at(-1),
      };
    };
    console.log(
      JSON.stringify({
        rows: size,
        storage,
        writes,
        batch,
        bootstrapMs,
        joinMs,
        localMs: summary(localMs),
        receiveMs: summary(receiveMs),
        idleMs: summary(idleMs),
      })
    );
  } finally {
    left.close();
    right.close();
  }
}
