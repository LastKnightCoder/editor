import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.TAU_PERF_BENCH !== "1") {
  console.log("设置 TAU_PERF_BENCH=1 后运行此脚本，启用独立渲染进程字数统计基准。");
  process.exit(0);
}
const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const output = path.join(root, "output/content-metrics-performance");
await mkdir(output, { recursive: true });
const temporary = await mkdtemp(path.join(output, ".runtime-"));
const entry = path.resolve(root, "../../packages/db-schema/content-metrics.ts");
const baseline = process.argv.find(value => value.startsWith("--baseline="))?.slice(11) ?? "HEAD";
const revision = execFileSync("git", ["rev-parse", baseline], {
  cwd: root,
  encoding: "utf8",
}).trim();
try {
  for (const variant of ["before", "after"]) {
    await build({
      ...(variant === "before"
        ? {
            stdin: {
              contents: execFileSync(
                "git",
                ["show", `${revision}:packages/db-schema/content-metrics.ts`],
                { cwd: root, encoding: "utf8" }
              ),
              resolveDir: path.dirname(entry),
              sourcefile: entry,
              loader: "ts",
            },
          }
        : {
            stdin: {
              contents: `export * from ${JSON.stringify(entry)};
                export { createNodeDocument, readNodeDocument, NodeTree } from "@tau/collaboration";
                export { prepareContentContract } from "@tau/db-schema/content-contracts";`,
              resolveDir: root,
              loader: "ts",
            },
          }),
      outfile: path.join(temporary, `${variant}.js`),
      bundle: true,
      platform: "browser",
      format: "iife",
      globalName: variant === "before" ? "BaselineMetrics" : "CurrentMetrics",
    });
  }
  await writeFile(
    path.join(temporary, "main.cjs"),
    `
    const { app, BrowserWindow } = require('electron');
    const { readFile, writeFile } = require('node:fs/promises');
    const path = require('node:path');
    app.setPath('userData', path.join(__dirname, 'profile'));
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
      const html = path.join(__dirname, 'index.html');
      await writeFile(html, '<!doctype html><meta charset="utf-8"><title>Content benchmark</title>');
      await win.loadFile(html);
      const wc = win.webContents;
      wc.debugger.attach('1.3');
      for (const variant of ['before', 'after'])
        await wc.executeJavaScript(await readFile(path.join(__dirname, variant + '.js'), 'utf8') + ';void 0');
      const results = [], projections = [];
      for (const rate of [1, 2, 4]) {
        await wc.debugger.sendCommand('Emulation.setCPUThrottlingRate', { rate });
        for (const blocks of [100, 1000, 3000]) {
          results.push(await wc.executeJavaScript('(' + (${runScene.toString()}).toString() + ')(' + blocks + ',' + rate + ')'));
          console.log(JSON.stringify(results.at(-1)));
        }
        projections.push(await wc.executeJavaScript('(' + (${runProjection.toString()}).toString() + ')(' + rate + ')'));
        console.log(JSON.stringify(projections.at(-1)));
      }
      const report = { baseline: ${JSON.stringify(revision)}, electron: process.versions.electron, results, projections };
      await writeFile(${JSON.stringify(path.join(output, "comparison.json"))}, JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
      app.exit(0);
    }).catch(error => { console.error(error); app.exit(1); });
  `
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require("electron"), [path.join(temporary, "main.cjs")], {
    env,
    stdio: "inherit",
  });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", code => (code === 0 ? resolve() : reject(new Error(`基准退出：${code}`))));
  });
} finally {
  await rm(temporary, { recursive: true, force: true });
}

function runScene(blocks, rate) {
  const content = Array.from({ length: blocks }, (_, index) => ({
    type: "paragraph",
    children: [{ text: `第${index}段 ` + "合成材料用于复现正文输入与保存。".repeat(30) }],
  }));
  const before = BaselineMetrics.createContentMetrics();
  const after = CurrentMetrics.createContentMetrics();
  const edited = structuredClone(content);
  edited[0].children[0].text += "x";
  const expected = [before.count(content), before.count(edited)];
  const results = [];
  for (const [variant, metrics] of [
    ["before", before],
    ["after", after],
    ["after", after],
    ["before", before],
  ]) {
    let snapshot = structuredClone(content);
    const started = performance.now();
    const count = metrics.count(snapshot);
    const coldMs = performance.now() - started;
    if (count !== expected[0]) throw new Error("初始计数不一致");
    const timings = [];
    for (let index = 0; index < 24; index++) {
      // 正文投影会重建节点，基准不能依赖对象引用保持不变。
      snapshot = structuredClone(content);
      if (index % 2) snapshot[0].children[0].text += "x";
      const started = performance.now();
      const count = metrics.count(snapshot);
      timings.push(performance.now() - started);
      if (count !== expected[index % 2]) throw new Error("编辑后计数不一致");
    }
    timings.sort((a, b) => a - b);
    results.push({
      variant,
      coldMs,
      p50: timings[12],
      p95: timings[22],
      max: timings.at(-1),
    });
  }
  return {
    rate,
    blocks,
    chars: content.reduce((sum, node) => sum + node.children[0].text.length, 0),
    results,
  };
}

async function runProjection(rate) {
  const { prepareContentContract, createNodeDocument, readNodeDocument, NodeTree } = CurrentMetrics;
  const contract = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const doc = await createNodeDocument(
    { documentId: "benchmark", baselineId: "benchmark", epoch: 0 },
    {
      title: "",
      bannerBg: "",
      bannerPosition: "center",
      content: Array.from({ length: 1000 }, (_, index) => ({
        type: "paragraph",
        collabId: `paragraph-${index}`,
        tauContract: contract.id,
        children: [{ text: `第${index}段 ` + "合成材料用于复现正文输入与保存。".repeat(30) }],
      })),
    },
    { [contract.id]: contract.contract }
  );
  try {
    const editor = new NodeTree(doc);
    const projection = new NodeTree(doc);
    const results = [];
    for (const variant of ["before", "after", "after", "before"]) {
      readNodeDocument(doc, variant === "after" ? projection : undefined);
      const timings = [];
      for (let index = 0; index < 24; index++) {
        const original = editor.nodeSnapshot("paragraph-0").children[0].text;
        editor.insertText("paragraph-0", 0, "改", null);
        const started = performance.now();
        const snapshot = readNodeDocument(doc, variant === "after" ? projection : undefined);
        timings.push(performance.now() - started);
        if (snapshot.content[0].children[0].text !== "改" + original)
          throw new Error("投影未跟随编辑更新");
        editor.deleteText("paragraph-0", 0, 1, null);
        if (readNodeDocument(doc, projection).content[0].children[0].text !== original)
          throw new Error("删除后投影不一致");
      }
      timings.sort((a, b) => a - b);
      results.push({ variant, p50: timings[12], p95: timings[22], max: timings.at(-1) });
    }
    return { rate, blocks: 1000, results };
  } finally {
    doc.destroy();
  }
}
