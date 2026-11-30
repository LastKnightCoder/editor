import Database from "better-sqlite3";
import { realpathSync } from "node:fs";
import { basename, dirname, relative } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { retainLibraryHistory } from "../src-electron/main/modules/content-runtime/history-retention";

const [file, mode] = process.argv.slice(-2);
const path = realpathSync(file),
  folder = dirname(path);
if (
  relative(realpathSync(tmpdir()), folder).startsWith("..") ||
  !basename(folder).startsWith("tau-history-retention-") ||
  !/^interrupt-(during|after)\.db$/.test(basename(path)) ||
  !process.send
)
  throw new Error("压测子进程只接受隔离副本和 IPC 控制");
const db = new Database(path);
if (mode === "during") {
  db.function("pause_retirement", () => {
    process.send?.("inside-write");
    // The parent kills the process with the retirement transaction still open.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
    throw new Error("压测控制端未终止子进程");
  });
  db.exec(
    "CREATE TEMP TRIGGER pause_prune AFTER UPDATE OF payload ON content_history_versions WHEN NEW.payload IS NULL BEGIN SELECT pause_retirement();END"
  );
}
retainLibraryHistory(db);
process.send("committed");
await once(process, "disconnect");
db.close();
