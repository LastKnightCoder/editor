import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.TAU_CHART_BENCHMARK !== "1")
  throw new Error("用 TAU_CHART_BENCHMARK=1 显式运行大数据边界验证");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(resolve(root, "packages/plugins/package.json"));
const { build } = require("esbuild");
const result = await build({
  entryPoints: [resolve(root, "packages/database/src/views/ChartView/aggregate.ts")],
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
const values = Array.from({ length: 200_000 }, (_, i) => i + 1);
assert.equal(module.exports.aggregateValues(values, "min", values.length), 1);
assert.equal(module.exports.aggregateValues(values, "max", values.length), 200_000);
console.log("图表大数据边界通过：极值计算不依赖函数参数数量上限");

const surfaces = await build({
  stdin: {
    contents: `
      import { createElement } from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { Sparkline, RadarChart } from "@tau/ui/charts";
      export function verify(values) {
        const trend = renderToStaticMarkup(createElement(Sparkline, {data: values}));
        if (!trend.includes("<path")) throw new Error("趋势图未绘制");
        const radar = renderToStaticMarkup(createElement(RadarChart, {
          indicators: [{name:"x"},{name:"y"},{name:"z"}],
          series: values.map(value => ({key:String(value),label:String(value),values:[value,1,2]}))
        }));
        if (!radar.includes('role="img"')) throw new Error("雷达图未绘制");
      }
    `,
    resolveDir: resolve(root, "packages/ui"),
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const rendered = { exports: {} };
new Function("require", "module", "exports", surfaces.outputFiles[0].text)(
  require,
  rendered,
  rendered.exports
);
rendered.exports.verify(values);
console.log("Sparkline 和 RadarChart 通过大数组渲染边界验证");
