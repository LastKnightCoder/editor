import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = join(root, "output/replica-business");
const directory = join(output, "upgrades", randomUUID());
const sourceIndex = process.argv.indexOf("--source");
const source = resolve(
  sourceIndex < 0
    ? join(process.env.HOME || homedir(), ".editor/data.db")
    : process.argv[sourceIndex + 1]
);
assert(existsSync(source), "Source database does not exist");
mkdirSync(directory, { recursive: true });
const require = createRequire(join(root, "apps/desktop/package.json"));
const Database = require("better-sqlite3");
const { build } = require("esbuild");
if (!existsSync(join(output, "node_modules")))
  symlinkSync(
    join(root, "apps/desktop/node_modules"),
    join(output, "node_modules"),
    process.platform === "win32" ? "junction" : "dir"
  );
writeFileSync(join(output, "package.json"), '{"type":"module"}');
await build({
  entryPoints: [join(root, "apps/desktop/src-electron/main/modules/main-replication-keys.ts")],
  outfile: join(output, "keys.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["better-sqlite3"],
});
const { upgradeReplicationKeys } = await import(pathToFileURL(join(output, "keys.mjs")).href);
const readonly = new Database(source, { readonly: true, fileMustExist: true });
try {
  await readonly.backup(join(directory, "baseline.db"));
} finally {
  readonly.close();
}
const quote = name => '"' + name.replaceAll('"', '""') + '"';
const open = path => new Database(path, { fileMustExist: true }).defaultSafeIntegers();
const baseline = open(join(directory, "baseline.db"));
const catalog = baseline
  .prepare(
    "SELECT name,sql FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  )
  .all()
  .map(table => {
    const columns = baseline.prepare("PRAGMA table_info(" + quote(table.name) + ")").all();
    const rowid = /\bWITHOUT\s+ROWID\b/i.test(table.sql)
      ? undefined
      : ["rowid", "_rowid_", "oid"].find(
          alias => !columns.some(column => column.name.toLowerCase() === alias)
        );
    return { ...table, columns, rowid };
  });
function digests(database) {
  return catalog.map(table => {
    const hash = createHash("sha256");
    const projection = [
      ...(table.rowid ? [table.rowid] : []),
      ...table.columns.map(column => quote(column.name)),
    ].join(",");
    const order =
      table.rowid ||
      table.columns
        .filter(column => column.pk)
        .sort((a, b) => Number(a.pk - b.pk))
        .map(column => quote(column.name))
        .join(",");
    assert(order, "No stable row order for " + table.name);
    let count = 0;
    for (const row of database
      .prepare("SELECT " + projection + " FROM " + quote(table.name) + " ORDER BY " + order)
      .raw()
      .iterate()) {
      hash.update(
        JSON.stringify(
          row.map(value => {
            if (typeof value === "bigint") return ["integer", String(value)];
            if (Buffer.isBuffer(value)) return ["blob", value.toString("hex")];
            return [value === null ? "null" : typeof value, value];
          })
        ) + "\n"
      );
      count++;
    }
    return { table: table.name, count, sha256: hash.digest("hex") };
  });
}
const before = digests(baseline);
const foreignKeys = database =>
  database
    .pragma("foreign_key_check")
    .map(row =>
      JSON.stringify(row, (_, value) => (typeof value === "bigint" ? String(value) : value))
    )
    .sort();
const oldForeignKeys = foreignKeys(baseline);
baseline.close();
const schemaFile = join(root, "packages/db-schema/schema/main.sql");
const schema = readFileSync(schemaFile, "utf8");
copyFileSync(join(directory, "baseline.db"), join(directory, "desktop.db"));
const desktop = open(join(directory, "desktop.db"));
desktop.pragma("foreign_keys=OFF");
desktop.transaction(() => upgradeReplicationKeys(desktop, schema)).immediate();
assert.deepEqual(
  digests(desktop),
  before,
  "Desktop key migration changed existing records or rowids"
);
assert.deepEqual(
  foreignKeys(desktop),
  oldForeignKeys,
  "Desktop key migration changed foreign-key validity"
);
const shape = database =>
  database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all()
    .map(table => ({
      name: table.name,
      columns: database.prepare("PRAGMA table_info(" + quote(table.name) + ")").all(),
    }));
const expectedShape = shape(desktop);
const desktopChanges = desktop.prepare("SELECT total_changes()").pluck().get();
desktop.transaction(() => upgradeReplicationKeys(desktop, schema)).immediate();
assert.equal(
  desktop.prepare("SELECT total_changes()").pluck().get(),
  desktopChanges,
  "Desktop repeat upgrade wrote records"
);
assert.equal(desktop.pragma("quick_check", { simple: true }), "ok");
desktop.close();
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.error || result.status !== 0)
    throw result.error || new Error("Command failed: " + command);
}
if (!process.argv.includes("--skip-build"))
  run(process.execPath, [join(root, "scripts/spikes/build-replica-e2e-mobile.mjs")]);
const native = join(
  root,
  "output/native-database-sync/rust-target/debug/tau-replica-mobile-peer" +
    (process.platform === "win32" ? ".exe" : "")
);
copyFileSync(join(directory, "baseline.db"), join(directory, "mobile.db"));
for (let attempt = 0; attempt < 2; attempt++)
  run(native, ["--upgrade-keys", join(directory, "mobile.db"), schemaFile]);
const mobile = open(join(directory, "mobile.db"));
assert.deepEqual(digests(mobile), before, "Rust key migration changed existing records or rowids");
assert.deepEqual(
  foreignKeys(mobile),
  oldForeignKeys,
  "Rust key migration changed foreign-key validity"
);
assert.deepEqual(
  shape(mobile),
  expectedShape,
  "Desktop and Rust migrated different key declarations"
);
assert.equal(mobile.pragma("quick_check", { simple: true }), "ok");
mobile.close();
const summary = {
  passed: true,
  sourceReadOnly: true,
  tables: before.length,
  records: before.reduce((sum, table) => sum + table.count, 0),
  desktopAndRustMatch: true,
  valuesAndRowidsPreserved: true,
  existingForeignKeyErrors: oldForeignKeys.length,
  evidence: before,
};
writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, evidence: join(directory, "summary.json") }, null, 2));
