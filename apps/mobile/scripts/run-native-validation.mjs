import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeBuildEnv } from "../../../scripts/spikes/native-database-sync/build-env.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const args = process.argv.slice(2);
const run = spawnSync(
  "cargo",
  args.length
    ? args
    : [
        "test",
        "--manifest-path",
        "apps/mobile/src-tauri/Cargo.toml",
        "--lib",
        "history_resources::tests",
        "--",
        "--nocapture",
      ],
  {
    cwd: root,
    env: nativeBuildEnv(resolve(root, "apps/mobile/src-tauri/target")),
    stdio: "inherit",
    windowsHide: true,
  }
);
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
