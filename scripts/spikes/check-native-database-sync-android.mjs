import { spawnSync } from "node:child_process";
import { existsSync, openSync, closeSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeBuildEnv } from "./native-database-sync/build-env.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = join(root, "output/native-database-sync");
const env = nativeBuildEnv(join(output, "rust-android-target"));
const ndk =
  env.ANDROID_NDK_HOME ??
  env.ANDROID_NDK_ROOT ??
  (env.LIBCLANG_PATH ? resolve(env.LIBCLANG_PATH, "../../../../..") : undefined);
if (!ndk || !existsSync(join(ndk, "source.properties")))
  throw new Error("Set ANDROID_NDK_HOME to an installed Android NDK");
const host =
  process.platform === "win32"
    ? "windows-x86_64"
    : process.platform === "darwin"
      ? "darwin-x86_64"
      : "linux-x86_64";
const toolchain = join(ndk, "toolchains/llvm/prebuilt", host);
const suffix = process.platform === "win32" ? ".exe" : "";
env.CC_aarch64_linux_android = join(toolchain, `bin/clang${suffix}`);
env.AR_aarch64_linux_android = join(toolchain, `bin/llvm-ar${suffix}`);
env.CFLAGS_aarch64_linux_android = "--target=aarch64-linux-android24";
env.BINDGEN_EXTRA_CLANG_ARGS_aarch64_linux_android = `--target=aarch64-linux-android24 --sysroot=${join(toolchain, "sysroot").replaceAll("\\", "/")}`;
const log = join(output, "android-native-check.log"),
  fd = openSync(log, "w");
let result;
try {
  result = spawnSync(
    "cargo",
    [
      "check",
      "--manifest-path",
      join(output, "mobile/Cargo.toml"),
      "--target",
      "aarch64-linux-android",
      "--locked",
    ],
    { cwd: root, env, stdio: ["ignore", fd, fd] }
  );
} finally {
  closeSync(fd);
}
writeFileSync(
  join(output, "android-native-check.json"),
  JSON.stringify(
    {
      target: "aarch64-linux-android",
      compiled: !result.error && result.status === 0,
      deviceExecuted: false,
      status: result.status,
    },
    null,
    2
  )
);
console.log(readFileSync(log, "utf8").split(/\r?\n/).slice(-55).join("\n"));
if (result.error) throw result.error;
process.exitCode = result.status;
