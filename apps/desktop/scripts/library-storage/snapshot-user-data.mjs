import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const requireSqlite = createRequire(path.join(desktop, "../collaboration-server/package.json"));
const Database = requireSqlite("better-sqlite3");
const options = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  const name = process.argv[index];
  const value = process.argv[index + 1];
  if (!["--source", "--output"].includes(name) || !value)
    throw new Error("参数为 --source <旧数据根> --output <新的验证目录>");
  options.set(name, value);
}
const source = await fs.realpath(
  options.get("--source") ?? path.join(process.env.HOME || os.homedir(), ".editor")
);
const output = path.resolve(
  options.get("--output") ??
    path.join(desktop, "output/library-storage", "snapshot-" + randomUUID())
);
const relative = path.relative(source, output);
if (
  !relative ||
  (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))
)
  throw new Error("验证副本不能写到真实用户数据目录内");
await fs.mkdir(output, { recursive: true, mode: 0o700 });
const report = {
  format: "tau-library-validation-snapshot",
  version: 1,
  source,
  createdAt: new Date().toISOString(),
  libraries: [],
  skippedSystemFiles: 0,
};

async function digest(filename) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

for (const entry of await fs.readdir(source, { withFileTypes: true })) {
  if (!entry.isFile() || !/\.db$/i.test(entry.name)) continue;
  const from = path.join(source, entry.name);
  const original = new Database(from, { readonly: true, fileMustExist: true });
  try {
    const isMain = original
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contents'")
      .get();
    if (!isMain) {
      report.skippedSystemFiles += 1;
      continue;
    }
    const directory = path.join(output, entry.name.replace(/\.db$/i, ""));
    await fs.mkdir(directory, { mode: 0o700 });
    const filename = path.join(directory, entry.name);
    // 在线备份由 SQLite 完成页级一致性，源连接始终只读；不复制正在变化的 db/WAL 字节。
    await original.backup(filename, { progress: () => 128 });
    await fs.chmod(filename, 0o600);
    const copy = new Database(filename, { readonly: true, fileMustExist: true });
    let summary;
    try {
      const integrity = copy.pragma("integrity_check", { simple: true });
      if (integrity !== "ok") throw new Error("用户库副本完整性检查失败");
      const tables = copy
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        )
        .pluck()
        .all();
      const rowCounts = {};
      for (const table of tables) {
        const quoted = '"' + table.replaceAll('"', '""') + '"';
        rowCounts[table] = copy.prepare(`SELECT COUNT(*) FROM ${quoted}`).pluck().get();
      }
      const identity = tables.includes("library_identity")
        ? copy
            .prepare(
              "SELECT source_id AS sourceId,baseline_id AS baselineId FROM library_identity WHERE id=1"
            )
            .get()
        : null;
      summary = { name: entry.name, directory, identity, integrity, rowCounts };
    } finally {
      copy.close();
    }
    report.libraries.push({
      ...summary,
      sha256: await digest(filename),
      bytes: (await fs.stat(filename)).size,
    });
  } finally {
    original.close();
  }
}
if (!report.libraries.length) throw new Error("没有找到用户主库，验证扫描为空");
const filename = path.join(output, "snapshot-report.json");
await fs.writeFile(filename, JSON.stringify(report, null, 2), { flag: "wx", mode: 0o600 });
console.log(
  JSON.stringify({
    libraries: report.libraries.length,
    skippedSystemFiles: report.skippedSystemFiles,
    totalBytes: report.libraries.reduce((sum, item) => sum + item.bytes, 0),
    report: filename,
  })
);
