import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sources = join(root, "apps/desktop/native/sqlite-replication");
export const readSqliteReplicationSources = () =>
  ["native-port-napi.cpp", "native-port.hpp.inc"].map(name =>
    Buffer.from(readFileSync(join(sources, name), "utf8").replace(/\r\n/g, "\n"))
  );

function change(directory, name, from, to) {
  const file = join(directory, name);
  const value = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  if (value.split(from).length !== 2) throw new Error(`Native source anchor drifted: ${name}`);
  writeFileSync(file, value.replace(from, to));
}

export function stageSqliteReplicationSource(directory) {
  const inputs = readSqliteReplicationSources();
  const cpp = readFileSync(join(directory, "src/objects/database.cpp"), "utf8");
  if (cpp.includes("TauInitialize();")) {
    verifySqliteReplicationSource(directory);
    return;
  }
  writeFileSync(join(directory, "src/tau-session.cpp"), inputs[0]);
  change(
    directory,
    "src/better_sqlite3.cpp",
    "#include <napi.h>",
    "#include <napi.h>\n#include <uv.h>"
  );
  change(directory, "src/objects/database.hpp", "\n};", `\n${inputs[1]}\n};`);
  change(
    directory,
    "src/objects/database.cpp",
    "\taddon->dbs.insert(this);",
    "\taddon->dbs.insert(this);\n\tTauInitialize();"
  );
  change(
    directory,
    "src/objects/database.cpp",
    "\t\topen = false;",
    "\t\topen = false;\n\t\tTauClose();"
  );
  change(
    directory,
    "src/objects/database.cpp",
    '\t\tPrototypeMethod<Database, &Database::JS_prepare>("prepare", addon),',
    '\t\tPrototypeMethod<Database, &Database::JS_prepare>("prepare", addon),\n\t\tPrototypeMethod<Database, &Database::JS_tauSync>("tauSync", addon),'
  );
  change(
    directory,
    "src/objects/statement.cpp",
    "\t\talive = false;\n\t\tsqlite3_finalize(handle);",
    "\t\talive = false;\n\t\tdb->TauForgetStatement(handle);\n\t\tsqlite3_finalize(handle);"
  );
  change(
    directory,
    "src/objects/statement.cpp",
    "\tif (sqlite3_prepare_v3(",
    "\tdb->TauBeginPrepare();\n\tif (sqlite3_prepare_v3("
  );
  change(
    directory,
    "src/objects/statement.cpp",
    "\tthis->db = db;",
    "\tdb->TauRememberStatement(handle);\n\tthis->db = db;"
  );
  change(
    directory,
    "src/util/query-macros.cpp",
    "\tMUTATE_CHECK();",
    "\tdb->TauRecordRead(handle);                                         \\\n\tMUTATE_CHECK();"
  );
  change(
    directory,
    "src/better_sqlite3.cpp",
    '#include "objects/database.cpp"',
    '#include "objects/database.cpp"\n#include "tau-session.cpp"'
  );
  change(directory, "binding.gyp", "'force_build%': 0", "'force_build%': 1");
  change(
    directory,
    "binding.gyp",
    "'NAPI_VERSION=10'",
    "'SQLITE_ENABLE_SESSION', 'SQLITE_ENABLE_PREUPDATE_HOOK', 'NAPI_VERSION=10'"
  );
  change(
    directory,
    "deps/sqlite3.gyp",
    "'type': 'static_library',",
    "'type': 'static_library',\n      'defines': ['SQLITE_ENABLE_SESSION', 'SQLITE_ENABLE_PREUPDATE_HOOK'],"
  );
}

export function verifySqliteReplicationSource(directory) {
  const inputs = readSqliteReplicationSources();
  const installed = Buffer.from(
    readFileSync(join(directory, "src/tau-session.cpp"), "utf8").replace(/\r\n/g, "\n")
  );
  const header = readFileSync(join(directory, "src/objects/database.hpp"), "utf8").replace(
    /\r\n/g,
    "\n"
  );
  const entry = readFileSync(join(directory, "src/better_sqlite3.cpp"), "utf8");
  if (
    !inputs.every(input => input.length > 0) ||
    !installed.equals(inputs[0]) ||
    !header.includes(inputs[1].toString().trim()) ||
    !entry.includes("#include <uv.h>")
  )
    throw new Error(
      "Installed SQLite replication source differs from the authoritative source; regenerate its patch"
    );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2])
    throw new Error("Usage: node scripts/sqlite-replication-source.mjs <pnpm-patch-directory>");
  stageSqliteReplicationSource(resolve(process.argv[2]));
}
