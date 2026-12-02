import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { delimiter, join } from "node:path";

export function nativeBuildEnv(targetDirectory) {
  const env = { ...process.env, CARGO_TARGET_DIR: targetDirectory };
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === "path") ?? "PATH";
  const prepend = directory => {
    env[pathKey] = `${directory}${delimiter}${env[pathKey] ?? ""}`;
  };
  if (process.platform === "win32") {
    const sdk =
      env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT ?? join(env.LOCALAPPDATA ?? "", "Android/Sdk");
    const installedNdks = existsSync(join(sdk, "ndk"))
      ? readdirSync(join(sdk, "ndk"))
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
          .map(name => join(sdk, "ndk", name))
      : [];
    const ndk = [env.ANDROID_NDK_HOME, env.ANDROID_NDK_ROOT, ...installedNdks].find(
      directory =>
        directory &&
        existsSync(join(directory, "toolchains/llvm/prebuilt/windows-x86_64/bin/libclang.dll"))
    );
    if (!env.LIBCLANG_PATH && ndk)
      env.LIBCLANG_PATH = join(ndk, "toolchains/llvm/prebuilt/windows-x86_64/bin");
    const vswhere = join(
      env["ProgramFiles(x86)"] ?? "",
      "Microsoft Visual Studio/Installer/vswhere.exe"
    );
    if (existsSync(vswhere)) {
      const installation = execFileSync(
        vswhere,
        ["-latest", "-products", "*", "-property", "installationPath"],
        { encoding: "utf8" }
      ).trim();
      const cmake = join(installation, "Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin");
      if (existsSync(join(cmake, "cmake.exe"))) prepend(cmake);
    }
  }
  // libclang itself loads sibling DLLs on Windows, so LIBCLANG_PATH alone is insufficient.
  if (env.LIBCLANG_PATH) prepend(env.LIBCLANG_PATH);
  return env;
}
