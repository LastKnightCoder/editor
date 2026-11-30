import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

const desktop = path.resolve(import.meta.dirname, "..");
const repository = path.resolve(desktop, "../..");
const output = path.join(desktop, "output/library-storage/mixed-native-peer");
await fs.mkdir(output, { recursive: true });
await fs.writeFile(
  path.join(output, "Cargo.toml"),
  `[package]
name = "tau-mobile-sync-peer"
version = "0.0.0"
edition = "2021"
[workspace]
[[bin]]
name = "tau-mobile-sync-peer"
path = ${JSON.stringify(path.join(desktop, "scripts/library-storage/mobile-peer.rs").replaceAll("\\", "/"))}
[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sha2 = "0.10"
tokio = { version = "1", features = ["rt", "macros", "time", "sync"] }
`
);
const env = { ...process.env, TAU_REPOSITORY_ROOT: repository.replaceAll("\\", "/") };
async function run(command, args, extra = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: desktop,
      env: { ...env, ...extra },
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", code =>
      code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`))
    );
  });
}
await run("cargo", [
  "build",
  "--offline",
  "--quiet",
  "--manifest-path",
  path.join(output, "Cargo.toml"),
]);
const binary = path.join(
  output,
  "target/debug/tau-mobile-sync-peer" + (process.platform === "win32" ? ".exe" : "")
);
await run(
  process.execPath,
  [
    path.join(repository, "node_modules/vitest/vitest.mjs"),
    "run",
    "src-electron/main/services/library-storage/__tests__/mixed-peers.stress.test.ts",
    "--maxWorkers",
    "1",
    "--no-file-parallelism",
    "--silent=passed-only",
    "--testTimeout",
    "300000",
  ],
  { TAU_MIXED_PEER_BINARY: binary }
);
