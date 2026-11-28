import Database from "better-sqlite3";
import { realpathSync } from "node:fs";
import { basename, dirname, relative } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { compressLibraryHistory } from "../src-electron/main/modules/content-runtime/history-compression";

const [file, time, mode] = process.argv.slice(-3);
const path = realpathSync(file);
const folder = dirname(path);
if (
  relative(realpathSync(tmpdir()), folder).startsWith("..") ||
  !basename(folder).startsWith("tau-history-compression-") ||
  !/^interrupt-(during|after)\.db$/.test(basename(path)) ||
  !process.send
)
  throw new Error("压测子进程只接受隔离副本和 IPC 控制");
const now = Number(time);
if (!Number.isSafeInteger(now)) throw new Error("压测时间无效");
process.on("message", message => {
  if (message === "release") process.disconnect();
});
const db = new Database(path);
if (mode === "during") {
  db.function("pause_history_write", () => {
    process.send?.("inside-write");
    // 父进程在提交前终止子进程，超时只用于清理失联的压测任务。
    if (Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000) === "timed-out")
      throw new Error("压测控制端未终止子进程");
    return 0;
  });
  db.exec(
    "CREATE TEMP TRIGGER pause_write AFTER UPDATE OF payload ON content_history_versions BEGIN SELECT pause_history_write(); END"
  );
}
await compressLibraryHistory(db, { now, limit: 1 });
process.send("committed");
await once(process, "disconnect");
db.close();
