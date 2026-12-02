import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  readSqliteReplicationSources,
  verifySqliteReplicationSource,
} from "./sqlite-replication-source.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "apps/desktop/package.json"));
const directory = dirname(require.resolve("better-sqlite3/package.json"));
verifySqliteReplicationSource(directory);
const inputs = readSqliteReplicationSources();
const fingerprint = createHash("sha256")
  .update(inputs[0])
  .update(inputs[1])
  .update(readFileSync(join(directory, "binding.gyp")))
  .update(readFileSync(join(directory, "deps/sqlite3.gyp")))
  .digest("hex");
const signature = JSON.stringify({
  fingerprint,
  platform: process.platform,
  arch: process.arch,
  napi: 10,
});
const marker = join(directory, "build/tau-replication.json");
const code = [
  "const assert=require('node:assert/strict'),path=require('node:path');",
  "const directory=" + JSON.stringify(directory) + ";",
  "const Database=require(directory),{cppdb}=require(path.join(directory,'lib/util.js'));",
  "const db=new Database(':memory:');db.defaultSafeIntegers();",
  "db.exec('CREATE TABLE probe(id INTEGER PRIMARY KEY,value BLOB,wide INTEGER)');",
  "const native=db[cppdb];native.tauSync('start',['probe']);",
  "let returned=false;const pending=setTimeout(()=>{db.close();throw new Error('Commit observer did not wake')},3000);",
  "globalThis.tauCommitProbe=()=>{assert.equal(returned,true);assert.equal(db.inTransaction,false);clearTimeout(pending);db.close();delete globalThis.tauCommitProbe;};",
  "native.tauSync('watchCommit',globalThis.tauCommitProbe);",
  "db.transaction(()=>db.prepare('INSERT INTO probe VALUES(1,?,?)').run(Buffer.from([0,255]),9223372036854775806n))();",
  "const bytes=native.tauSync('take'),rows=native.tauSync('inspect',bytes);native.tauSync('stop');",
  "assert.equal(rows.length,1);assert.deepEqual(rows[0].newValues[1],Buffer.from([0,255]));assert.equal(rows[0].newValues[2],9223372036854775806n);",
  "const restored=new Database(':memory:');restored.exec('CREATE TABLE probe(id INTEGER PRIMARY KEY,value BLOB,wide INTEGER);CREATE TABLE effects(id INTEGER);CREATE TRIGGER source_effect AFTER INSERT ON probe BEGIN INSERT INTO effects VALUES(NEW.id);END');",
  "const raw=restored[cppdb];restored.transaction(()=>assert.equal(raw.tauSync('applyCaptured',bytes).status,0))();assert.equal(restored.prepare('SELECT count(*) FROM effects').pluck().get(),0);",
  "restored.exec(\"INSERT INTO probe VALUES(2,x'01',3)\");assert.equal(restored.prepare('SELECT count(*) FROM effects').pluck().get(),1);restored.close();",
  "returned=true;",
].join("\n");
const probe = (executable = process.execPath, env = process.env) =>
  spawnSync(executable, ["-e", code], { cwd: root, env, encoding: "utf8" });
if (
  !process.argv.includes("--force") &&
  existsSync(marker) &&
  readFileSync(marker, "utf8") === signature &&
  probe().status === 0
) {
  console.log("[desktop-sqlite] Node-API replication binding verified");
} else {
  const output = join(root, "output/desktop-sqlite");
  mkdirSync(output, { recursive: true });
  const log = join(output, "build.log"),
    fd = openSync(log, "w");
  const loadRebuild = createRequire(require.resolve("@electron/rebuild"));
  const gyp = loadRebuild.resolve("node-gyp/bin/node-gyp.js");
  const args = [gyp, "rebuild", "--release", "--force_build=1"];
  if (process.platform === "win32") args.push("--msvs_version=2022");
  console.log("[desktop-sqlite] Building the pinned Node-API replication binding");
  let result;
  try {
    result = spawnSync(process.execPath, args, {
      cwd: directory,
      env: {
        ...process.env,
        ...(process.env.TAU_PYTHON ? { npm_config_python: process.env.TAU_PYTHON } : {}),
      },
      stdio: ["ignore", fd, fd],
    });
  } finally {
    closeSync(fd);
  }
  if (result.error || result.status !== 0) {
    console.error(readFileSync(log, "utf8").split(/\r?\n/).slice(-60).join("\n"));
    throw result.error || new Error("Desktop SQLite native build failed; see " + log);
  }
  const verified = probe();
  if (verified.status !== 0)
    throw new Error("Built SQLite replication port failed verification: " + verified.stderr);
  writeFileSync(marker, signature);
  console.log("[desktop-sqlite] Capture, BLOB and signed 64-bit integer verification passed");
}
if (process.argv.includes("--electron")) {
  const result = probe(require("electron"), { ...process.env, ELECTRON_RUN_AS_NODE: "1" });
  if (result.status !== 0)
    throw new Error(
      "Electron failed the default SQLite replication verification: " + result.stderr
    );
  console.log("[desktop-sqlite] The same default Node-API binding passed Electron verification");
}
