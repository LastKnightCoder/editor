import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(resolve(root, "packages/plugins/package.json"));
const { build } = require("esbuild");

test("纯 SVG、UI 根入口和 model 的运行时代码不携带 ECharts", async () => {
  for (const [source, directory] of [
    [
      'export { Sparkline, MetricCard, GaugeChart, CalendarHeatmap } from "@tau/ui/charts"',
      "packages/ui",
    ],
    ['export { Button } from "@tau/ui"', "packages/ui"],
    ['export * from "@tau/database/model"', "packages/database"],
  ]) {
    const result = await build({
      stdin: { contents: source, resolveDir: resolve(root, directory) },
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      metafile: true,
    });
    const outputs = Object.values(result.metafile.outputs);
    assert.ok(
      outputs.some(output => Object.keys(output.inputs).length > 0),
      "实际扫描了非空打包闭包"
    );
    const retained = outputs
      .flatMap(output => Object.entries(output.inputs))
      .filter(([path, info]) => /(?:echarts|zrender)[/\\]/.test(path) && info.bytesInOutput > 0);
    assert.deepEqual(
      retained.map(([path]) => path),
      [],
      source
    );
  }
});

test("共享模块可在无 DOM 的宿主求值图表插件而不启动生命周期", async () => {
  assert.equal(typeof document, "undefined");
  const result = await build({
    stdin: {
      contents:
        'export { portableSharedPluginModules } from "@tau/plugins/portable-shared-modules"; export { evaluatePluginPackage } from "@tau/plugins/rendering";',
      resolveDir: resolve(root, "packages/plugins"),
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", result.outputFiles[0].text)(
    require,
    module,
    module.exports
  );
  const { evaluatePluginPackage, portableSharedPluginModules } = module.exports;
  const definition = evaluatePluginPackage(
    {
      manifest: {
        formatVersion: 3,
        id: "chart.guard",
        name: "chart",
        version: "1.0.0",
        apiVersion: 1,
        platform: "portable",
        profile: "web-v1",
        targets: { desktop: { minAppVersion: "0.0.0" } },
        format: "cjs",
        main: "main.js",
        integrity: { "main.js": "a".repeat(64) },
      },
      code: 'const charts = require("@tau/ui/charts"); module.exports.default = {id:"chart.guard",name:"chart",version:"1.0.0",apiVersion:1,create(){ throw new Error("不能启动生命周期") }, format:charts.defaultNumberFormat};',
    },
    portableSharedPluginModules
  );
  assert.equal(definition.format(12.345), "12.35");
});

test("分块构建中，只有使用画布的入口可达 ECharts 运行时", async () => {
  for (const [name, needsEngine] of [
    ["Sparkline", false],
    ["EChartsCanvas", true],
  ]) {
    const { metafile } = await build({
      stdin: {
        contents: `export { ${name} } from "@tau/ui/charts"`,
        resolveDir: resolve(root, "packages/ui"),
      },
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      splitting: true,
      metafile: true,
      outdir: "out",
    });
    const entry = Object.keys(metafile.outputs).find(
      path => metafile.outputs[path].entryPoint === "<stdin>"
    );
    assert.ok(entry);
    const reached = new Set();
    const visit = path => {
      if (reached.has(path)) return;
      reached.add(path);
      for (const dependency of metafile.outputs[path].imports) {
        if (!dependency.external) visit(dependency.path);
      }
    };
    visit(entry);
    const engine = [...reached].some(path =>
      Object.entries(metafile.outputs[path].inputs).some(
        ([source, input]) => /(?:echarts|zrender)[/\\]/.test(source) && input.bytesInOutput > 0
      )
    );
    assert.equal(engine, needsEngine, name);
  }
});
