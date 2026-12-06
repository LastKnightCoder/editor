import { build } from "esbuild";
import { createRequire } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.TAU_PERF_BENCH !== "1") {
  console.log("设置 TAU_PERF_BENCH=1 后运行本脚本，比较 HEAD 与工作区的逐段接纳性能。");
  process.exit(0);
}

const desktop = fileURLToPath(new URL("..", import.meta.url));
const root = path.resolve(desktop, "../..");
const baseline = process.argv.find(arg => arg.startsWith("--baseline="))?.slice(11) ?? "HEAD";
const revision = execFileSync("git", ["rev-parse", "--verify", `${baseline}^{commit}`], {
  cwd: root,
  encoding: "utf8",
}).trim();
const rounds = Number(process.argv.find(arg => arg.startsWith("--rounds="))?.slice(9) ?? 3);
if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 10) throw new Error("轮数需为 1–10");
const output = path.join(desktop, "output/agent-typing-performance");
await mkdir(output, { recursive: true });
const temporary = await mkdtemp(path.join(output, ".runtime-"));
const sqlite = createRequire(path.join(root, "apps/collaboration-server/package.json")).resolve(
  "better-sqlite3"
);
const scoped = "packages/collaboration/src/scoped-content-edit.ts";
const updates = "apps/desktop/src-electron/main/modules/collaboration/node-session-updates.ts";
const typing = "apps/desktop/src-electron/main/modules/content-runtime/agent/agent-typing.ts";
const instrumented = new Set([scoped, updates, "packages/collaboration/src/node-document.ts"]);
const compared = new Set([...instrumented, typing]);

function instrument(source, key) {
  return (
    source.replaceAll("Y.encodeStateAsUpdate(", "trackedState(") +
    `
function trackedState(...args: Parameters<typeof Y.encodeStateAsUpdate>) {
  const bytes = Y.encodeStateAsUpdate(...args), stats = globalThis.typingBenchmark;
  if (stats) {
    const row = stats.encodes[${JSON.stringify(key)}] ??= { full: 0, fullBytes: 0, delta: 0, deltaBytes: 0 };
    const kind = args.length === 1 ? 'full' : 'delta';
    row[kind]++; row[kind + 'Bytes'] += bytes.byteLength;
    const memory = process.memoryUsage();
    stats.rss = Math.max(stats.rss, memory.rss);
    stats.heapUsed = Math.max(stats.heapUsed, memory.heapUsed);
    stats.external = Math.max(stats.external, memory.external);
  }
  return bytes;
}
`
  );
}

try {
  for (const variant of ["baseline", "current"]) {
    await build({
      stdin: {
        contents: `
export { NodeSessionUpdates } from './src-electron/main/modules/collaboration/node-session-updates';
export { CollaborationLocalStore } from './src-electron/main/modules/collaboration/local-store';
export { SqliteNodeSessionJournal } from './src-electron/main/modules/content-runtime/sqlite-node-session-journal';
export { typeEdit } from './src-electron/main/modules/content-runtime/agent/agent-typing';
export { createTestDocument } from '../../packages/collaboration/src/testing/node-document';
export { buildScopedContentUpdate, captureScopedTextEdit, NodeTree } from '@tau/collaboration';
export * as Y from 'yjs';
export { Awareness } from 'y-protocols/awareness';
`,
        resolveDir: desktop,
        loader: "ts",
      },
      outfile: path.join(temporary, `${variant}.cjs`),
      bundle: true,
      platform: "node",
      format: "cjs",
      tsconfig: path.join(desktop, "tsconfig.json"),
      loader: { ".sql": "text" },
      logLevel: "silent",
      plugins: [
        {
          name: "typing-benchmark",
          setup(bundler) {
            bundler.onResolve({ filter: /^better-sqlite3$/ }, () => ({
              path: sqlite,
              external: true,
            }));
            // 隔离应用全局服务；保留真实 SQL 历史、日志事务和全部正文校验。
            bundler.onResolve({ filter: /closed-content-history$/ }, () => ({
              path: "history-adapter",
              namespace: "benchmark",
            }));
            bundler.onLoad({ filter: /.*/, namespace: "benchmark" }, () => ({
              contents: `import {DocumentHistoryStore} from ${JSON.stringify(path.join(root, "packages/collaboration/src/document-history.ts"))};
export const sqliteDocumentHistory = db => new DocumentHistoryStore({
  exec: (sql, ...values) => { db.prepare(sql).run(...values); },
  all: (sql, ...values) => db.prepare(sql).all(...values),
});`,
              loader: "ts",
              resolveDir: root,
            }));
            bundler.onLoad({ filter: /persistence-diagnostics\.ts$/ }, () => ({
              contents: `export const reportContentSaveIssue = () => {};
export const reportContentSaveComplete = () => {};
export const writeContentSaveLog = () => {};
export const contentSaveError = () => ({});`,
              loader: "ts",
            }));
            bundler.onLoad({ filter: /\.ts$/ }, async args => {
              const relative = path.relative(root, args.path);
              if (!compared.has(relative)) return;
              const source =
                variant === "baseline"
                  ? execFileSync("git", ["show", `${revision}:${relative}`], {
                      cwd: root,
                      encoding: "utf8",
                    })
                  : await readFile(args.path, "utf8");
              return {
                contents: instrumented.has(relative) ? instrument(source, relative) : source,
                loader: "ts",
                resolveDir: path.dirname(args.path),
              };
            });
          },
        },
      ],
    });
  }
  await writeFile(
    path.join(temporary, "runner.cjs"),
    `const assert = require('node:assert/strict');
const path = require('node:path');
const {Y, NodeTree, Awareness, createTestDocument, captureScopedTextEdit, buildScopedContentUpdate,
  NodeSessionUpdates, CollaborationLocalStore, SqliteNodeSessionJournal, typeEdit} = require('./' + process.argv[2] + '.cjs');
(async () => {
  const variant = process.argv[2], blocks = Number(process.argv[3]);
  const identity = {documentId: 'document', baselineId: 'baseline', epoch: 0};
  const original = 'a'.repeat(2000), replacement = '新'.repeat(80);
  const doc = await createTestDocument({title: '', bannerBg: '', bannerPosition: 'center',
    content: Array.from({length: blocks}, (_, i) => ({type: 'paragraph', collabId: 'p' + i, children: [{text: original}]}))}, identity);
  const store = new CollaborationLocalStore(path.join(__dirname, 'database-' + variant + '-' + blocks + '-' + process.pid));
  const info = {id: identity.documentId, mode: 'local', title: '', ownerId: 'local', role: 'owner', status: 'active',
    members: [], updatedAt: 0, serverUrl: '', connection: 'connected', pending: false, leaving: false,
    source: {databaseName: 'library', contentId: 7, contentCreatedAt: 1, librarySourceId: 'library', contentDocumentId: 'body'}};
  store.create(info, doc);
  const session = {info, doc}, queue = new NodeSessionUpdates(new SqliteNodeSessionJournal(store));
  const tree = new NodeTree(doc), awareness = new Awareness(doc);
  awareness.setLocalState(null);
  const edit = captureScopedTextEdit(tree, 'edit', 'p0', 0, 0, replacement);
  const stateBytes = Y.encodeStateAsUpdate(doc).byteLength;
  global.gc();
  const initial = process.memoryUsage();
  const stats = globalThis.typingBenchmark = {encodes: {}, rss: initial.rss, heapUsed: initial.heapUsed, external: initial.external};
  const started = performance.now();
  let pieces = 0;
  const outcome = await typeEdit(edit, identity, {}, 'operation', {
    local: true, session: () => ({doc, awareness}), moved: () => {}, delay: async () => {},
    receipt: id => store.get(id, undefined),
    submit: async (request, check = () => {}, context) => {
      let inverse;
      await queue.apply(session, {
        bytes: Buffer.byteLength(JSON.stringify(request.scope)),
        history: {operationId: request.operationId, actor: {actorId: 'agent', actorName: 'Agent'}},
        build: async () => {
          const prepared = context ? await context.prepare(doc, request.scope) : await buildScopedContentUpdate(doc, request.scope);
          inverse = prepared.inverse;
          return context ? prepared : prepared.update;
        },
        commit: () => store.set(request.operationId, {status: 'committed', inverse}),
      }, check);
      pieces++;
      return {status: 'committed', inverse};
    },
  });
  const elapsedMs = performance.now() - started;
  globalThis.typingBenchmark = undefined;
  assert.equal(outcome.status, 'accepted');
  assert.equal(tree.nodeSnapshot('p0').children[0].text, replacement + original);
  const loaded = store.load(info.id), durable = new NodeTree(loaded.doc);
  assert.deepEqual(durable.snapshot(), tree.snapshot());
  durable.dispose(); loaded.doc.destroy();
  const historyId = JSON.stringify(['library', 'body']), head = store.history.head(historyId);
  assert.ok(head);
  const historical = store.history.replay(historyId, head.sequence), historicalTree = new NodeTree(historical);
  assert.deepEqual(historicalTree.snapshot(), tree.snapshot());
  historicalTree.dispose(); historical.destroy();
  const undo = await buildScopedContentUpdate(doc, {edits: outcome.inverse}, {undo: true});
  await queue.apply(session, undo.update, () => {});
  assert.equal(tree.nodeSnapshot('p0').children[0].text, original);
  console.log(JSON.stringify({variant, blocks, stateBytes, pieces, elapsedMs, initial, samples: stats,
    durableReplay: true, historyReplay: true, undo: true}));
  awareness.destroy(); tree.dispose(); doc.destroy(); store.db.close();
})().catch(error => { console.error(error); process.exitCode = 1; });`
  );
  const results = [];
  for (let round = 0; round < rounds; round++) {
    for (const blocks of [1, 100, 500]) {
      for (const variant of round % 2 ? ["current", "baseline"] : ["baseline", "current"]) {
        const result = await new Promise((resolve, reject) => {
          let stdout = "";
          const child = spawn(
            process.execPath,
            ["--expose-gc", path.join(temporary, "runner.cjs"), variant, String(blocks)],
            { cwd: desktop, stdio: ["ignore", "pipe", "inherit"] }
          );
          child.stdout.on("data", chunk => {
            stdout += chunk;
          });
          const timer = setTimeout(() => {
            child.kill();
            reject(new Error("逐段基准超时"));
          }, 60000);
          child.once("error", reject);
          child.once("exit", code => {
            clearTimeout(timer);
            if (code === 0) resolve(JSON.parse(stdout.trim()));
            else reject(new Error(`逐段基准退出：${code}`));
          });
        });
        results.push({ round, ...result });
        console.log(
          JSON.stringify({
            round,
            variant,
            blocks,
            elapsedMs: Math.round(result.elapsedMs),
            rssMiB: +(result.samples.rss / 1048576).toFixed(1),
            heapMiB: +(result.samples.heapUsed / 1048576).toFixed(1),
          })
        );
      }
    }
  }
  const report = path.join(output, "comparison.json");
  await writeFile(report, JSON.stringify({ baseline: revision, rounds, results }, null, 2));
  console.log(`结果：${report}`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
