import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { prependEnvPath } from "../run-pnpm.mjs";

test("pnpm 不在 PATH 时仍通过继承的入口启动，并保留参数和工作目录", t => {
  // 官网发布验证曾因 Windows 不能直接执行 pnpm.cmd 而在构建前失败。
  const directory = mkdtempSync(join(tmpdir(), "tau-pnpm-中文 & "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const entry = join(directory, "pnpm entry.cjs");
  writeFileSync(
    entry,
    "process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));"
  );
  const args = ["exec", "含空格的参数", "a&b", '带"引号', "$HOME"];
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "path")
  );
  env.PATH = "";
  env.npm_execpath = entry;

  const output = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import { runPnpm } from ${JSON.stringify(new URL("../run-pnpm.mjs", import.meta.url).href)};
       process.stdout.write(runPnpm(${JSON.stringify(args)}, { encoding: "utf8" }));`,
    ],
    { cwd: directory, env, encoding: "utf8" }
  );

  assert.deepEqual(JSON.parse(output), { args, cwd: directory });
});

test("prependEnvPath updates the existing Windows Path key", () => {
  const env = { Path: "C:\\tools", npm_execpath: "pnpm.mjs" };

  prependEnvPath(env, ["C:\\java\\bin", "C:\\android\\platform-tools"]);

  assert.deepEqual(
    Object.keys(env).filter(key => key.toLowerCase() === "path"),
    ["Path"]
  );
  assert.equal(
    env.Path,
    ["C:\\java\\bin", "C:\\android\\platform-tools", "C:\\tools"].join(delimiter)
  );
});

test("prependEnvPath creates PATH when no path key exists", () => {
  const env = {};

  prependEnvPath(env, ["/opt/java/bin"]);

  assert.equal(env.PATH, "/opt/java/bin");
});
