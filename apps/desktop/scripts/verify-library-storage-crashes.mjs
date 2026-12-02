import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";

const desktop = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(desktop, "package.json"));
const requireNode = createRequire(path.join(desktop, "../collaboration-server/package.json"));
const { build } = require("esbuild");
const sqlite = requireNode.resolve("better-sqlite3");
const output = path.join(desktop, "output/library-storage");
await fs.mkdir(output, { recursive: true });
const directory = await fs.mkdtemp(path.join(output, "crash-verification-"));
const runner = path.join(directory, "runner.cjs");
await build({
  entryPoints: [path.join(desktop, "scripts/library-storage/crash-runner.ts")],
  outfile: runner,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  tsconfig: path.join(desktop, "tsconfig.json"),
  plugins: [
    {
      name: "verification-runtime",
      setup(build) {
        build.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: sqlite, external: true }));
        build.onResolve({ filter: /\?raw$/ }, args => ({
          path: args.path.startsWith("@tau/")
            ? require.resolve(args.path.slice(0, -4))
            : path.resolve(args.resolveDir, args.path.slice(0, -4)),
          namespace: "raw",
        }));
        build.onLoad({ filter: /.*/, namespace: "raw" }, async args => ({
          contents: await fs.readFile(args.path, "utf8"),
          loader: "text",
        }));
      },
    },
  ],
  logLevel: "warning",
});
const bootstrap = path.join(directory, "bootstrap.cjs");
await fs.writeFile(
  bootstrap,
  `require(${JSON.stringify(runner)}).run(...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});`
);

async function run(mode, root, phase, expected = 0) {
  const log = path.join(root, `${mode}.log`);
  await fs.mkdir(root, { recursive: true });
  const child = spawn(process.execPath, [bootstrap, mode, root, ...(phase ? [phase] : [])], {
    cwd: desktop,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", chunk => {
      output += chunk;
    });
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", code => resolve(code));
  });
  await fs.writeFile(log, output);
  assert.equal(code, expected, `${mode}/${phase}: ${output.slice(-3000)}`);
}

const results = [];
for (const phase of [
  "copying",
  "copied",
  "adapting",
  "ready",
  "published-before-journal",
  "published",
  "registry-before-journal",
  "committed",
  "cleaning",
]) {
  const root = path.join(directory, phase);
  await run("prepare", root);
  await run("crash", root, phase, 79);
  await run("recover", root, phase);
  const result = JSON.parse(await fs.readFile(path.join(root, "result.json"), "utf8"));
  results.push(result);
  console.log(`[library-storage] ${phase}: 中断后恢复通过`);
}
const report = path.join(directory, "report.json");
await fs.writeFile(report, JSON.stringify({ scenarios: results.length, results }, null, 2));
console.log(JSON.stringify({ scenarios: results.length, report }));
