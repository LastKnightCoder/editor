import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeBuildEnv } from "./native-database-sync/build-env.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = join(root, "output/native-database-sync");
const cargo = join(output, "mobile");
mkdirSync(cargo, { recursive: true });
const productManifest = readFileSync(join(root, "apps/mobile/src-tauri/Cargo.toml"), "utf8");
const rusqlite = productManifest.match(/^rusqlite = .+$/m)?.[0];
if (!rusqlite?.includes('"session"'))
  throw new Error("Product rusqlite must declare the required session feature");
const productLock = readFileSync(join(root, "apps/mobile/src-tauri/Cargo.lock"), "utf8");
const vecVersion = productLock.match(/name = "sqlite-vec"\r?\nversion = "([^"]+)"/)?.[1];
if (!vecVersion) throw new Error("Product sqlite-vec lock entry missing");
const source = join(root, "scripts/spikes/native-database-sync/mobile.rs").replaceAll("\\", "/");
writeFileSync(
  join(cargo, "Cargo.toml"),
  `[package]\nname="tau-native-database-sync-probe"\nversion="0.0.0"\nedition="2021"\npublish=false\n[[bin]]\nname="tau-native-database-sync-probe"\npath="${source}"\n[dependencies]\n${rusqlite}\nserde={version="1",features=["derive"]}\nserde_json="1"\nsqlite-vec="=${vecVersion}"\n`
);
cpSync(join(root, "apps/mobile/src-tauri/Cargo.lock"), join(cargo, "Cargo.lock"));
const log = join(output, "build-mobile.log"),
  fd = openSync(log, "w");
const env = nativeBuildEnv(join(output, "rust-target"));
console.log(`Building rusqlite with product features; log: ${log}`);
let result;
try {
  result = spawnSync("cargo", ["build", "--manifest-path", join(cargo, "Cargo.toml")], {
    cwd: root,
    env,
    stdio: ["ignore", fd, fd],
  });
} finally {
  closeSync(fd);
}
if (result.error || result.status !== 0) {
  console.error(readFileSync(log, "utf8").split(/\r?\n/).slice(-75).join("\n"));
  throw result.error ?? new Error(`Mobile native probe build failed: ${result.status}`);
}
console.log(
  join(
    env.CARGO_TARGET_DIR,
    "debug",
    `tau-native-database-sync-probe${process.platform === "win32" ? ".exe" : ""}`
  )
);
