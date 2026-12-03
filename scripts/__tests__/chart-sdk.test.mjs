import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, copyFile, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
test("发行 SDK 的 charts 子入口与公开类型在仓库外可解析", async t => {
  const directory = await mkdtemp(join(tmpdir(), "tau-chart-sdk-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, "sdk");
  execFileSync(process.execPath, ["scripts/plugins/package-sdk.mjs", output], {
    cwd: root,
    stdio: "pipe",
  });
  const manifest = JSON.parse(await readFile(join(root, "packages/ui/package.json"), "utf8"));
  const plugins = JSON.parse(await readFile(join(root, "packages/plugins/package.json"), "utf8"));
  const template = join(root, "plugins/tau-plugin-template");
  const tooling = JSON.parse(
    await readFile(join(template, "package.json"), "utf8")
  ).devDependencies;
  const target = join(directory, "node_modules/@tau/ui");
  await mkdir(target, { recursive: true });
  execFileSync("tar", [
    "-xzf",
    join(output, "xiongtao.xt-tau-ui-" + manifest.version + ".tgz"),
    "-C",
    target,
    "--strip-components=1",
  ]);
  const require = createRequire(join(directory, "consumer.cjs"));
  assert.doesNotThrow(() => require.resolve("@tau/ui/charts"));
  const published = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
  const declarations = await readFile(join(target, published.exports["./charts"].types), "utf8");
  assert.match(declarations, /BarChart/);
  const ts = createRequire(join(root, "packages/plugins/package.json"))("@typescript/typescript6");
  const resolved = ts.resolveModuleName(
    "@tau/ui/charts",
    join(directory, "consumer.ts"),
    { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext },
    ts.sys
  ).resolvedModule;
  assert.equal(
    resolved?.resolvedFileName,
    await realpath(join(target, published.exports["./charts"].types))
  );
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      private: true,
      dependencies: {
        esbuild: tooling.esbuild,
        "adm-zip": tooling["adm-zip"],
        "@tau/plugins":
          "file:" + join(output, "xiongtao.xt-tau-plugins-" + plugins.version + ".tgz"),
        "@tau/ui": "file:" + join(output, "xiongtao.xt-tau-ui-" + manifest.version + ".tgz"),
      },
    })
  );
  execFileSync("pnpm", ["install", "--prefer-offline", "--ignore-scripts"], {
    cwd: directory,
    stdio: "inherit",
  });
  await writeFile(
    join(directory, "consumer.ts"),
    `
import type { ComboChartProps, DonutChartProps, EChartsCanvasProps } from "@tau/ui/charts";
const chart: ComboChartProps<{ x: string; amount: number }> = { data: [], xKey: "x", barSeries: [{ key: "amount" }], lineSeries: [], rightValueFormatter: n => String(n) };
const click: NonNullable<DonutChartProps["onDatumClick"]> = event => { const values: number[] = event.datums.map(datum => datum.value); return values; };
const canvas: EChartsCanvasProps = { option: { series: [{ type: "bar", data: [1] }] } };
void [chart, click, canvas];
`
  );
  execFileSync(
    join(root, "node_modules/.bin/tsc"),
    [
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "false",
      "--module",
      "ESNext",
      "--moduleResolution",
      "Bundler",
      "--target",
      "ES2022",
      "consumer.ts",
    ],
    { cwd: directory, stdio: "pipe" }
  );
  const authorManifest = JSON.parse(await readFile(join(template, "manifest.json"), "utf8"));
  const { backend } = JSON.parse(
    await readFile(join(root, "plugins/tau-plugin-pi-extensions/manifest.json"), "utf8")
  );
  for (const withBackend of [false, true]) {
    const author = join(directory, withBackend ? "desktop" : "portable");
    await mkdir(join(author, "src"), { recursive: true });
    await copyFile(join(template, "build.mjs"), join(author, "build.mjs"));
    await copyFile(join(template, "README.md"), join(author, "README.md"));
    const manifest = withBackend
      ? { ...authorManifest, targets: { desktop: authorManifest.targets.desktop }, backend }
      : authorManifest;
    await writeFile(join(author, "manifest.json"), JSON.stringify(manifest));
    await writeFile(
      join(author, "src/index.tsx"),
      'import { Sparkline } from "@tau/ui/charts"; export default { Sparkline };'
    );
    if (withBackend) await writeFile(join(author, "src/backend.ts"), "export default {};");
    execFileSync(process.execPath, ["build.mjs"], { cwd: author, stdio: "pipe" });
    const zip = createRequire(join(directory, "package.json"))("adm-zip");
    const archive = new zip(join(author, "dist", manifest.id + "-" + manifest.version + ".zip"));
    assert.match(
      archive.readAsText(manifest.id + "/main.js"),
      /require\(["']@tau\/ui\/charts["']\)/
    );
  }
});
