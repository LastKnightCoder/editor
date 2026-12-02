import { spawnSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  openSync,
  closeSync,
  existsSync,
  copyFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeBuildEnv } from "./native-database-sync/build-env.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
  output = join(root, "output/replica-e2e"),
  cargo = join(output, "mobile");
mkdirSync(cargo, { recursive: true });
const product = readFileSync(join(root, "apps/mobile/src-tauri/Cargo.toml"), "utf8");
const dependencies = ["rusqlite", "base64", "uuid", "regex", "sha2", "flate2"]
  .map(name => {
    const line = product.match(new RegExp(`^${name} = .+$`, "m"))?.[0];
    if (!line) throw new Error(`Missing product dependency: ${name}`);
    return line;
  })
  .join("\n");
writeFileSync(
  join(cargo, "Cargo.toml"),
  `[package]\nname="tau-replica-mobile-peer"\nversion="0.0.0"\nedition="2021"\npublish=false\n[[bin]]\nname="tau-replica-mobile-peer"\npath="${join(root, "scripts/spikes/replica-e2e/mobile-peer.rs").replaceAll("\\", "/")}"\n[dependencies]\n${dependencies}\nserde={version="1",features=["derive"]}\nserde_json="1"\n`
);
if (!existsSync(join(cargo, "product-lock.sha"))) {
  copyFileSync(join(root, "apps/mobile/src-tauri/Cargo.lock"), join(cargo, "Cargo.lock"));
  writeFileSync(join(cargo, "product-lock.sha"), "product-lock");
}
const env = nativeBuildEnv(join(root, "output/native-database-sync/rust-target")),
  log = join(output, "build-mobile.log"),
  fd = openSync(log, "w");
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
  console.error(readFileSync(log, "utf8").split(/\r?\n/).slice(-65).join("\n"));
  throw result.error ?? new Error("Native peer build failed");
}
console.log("Rust peer compiled with product dependencies");
