import type Database from "better-sqlite3";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { isSafeResource } from "@tau/collaboration";
import { RESOURCE_REFERENCE_PREFIX, resourceReferenceId } from "@tau/db-schema/replication";
import databaseModule from "../database";

export async function prepareLibraryResourceReference(
  database: { name: string; db: Database.Database },
  reference: string,
  resolvePath: (reference: string) => string | null,
  check: () => void,
  field = ""
): Promise<string> {
  const context = databaseModule.replicaResourceContext(database.name);
  const assertCurrent = () => {
    check();
    const current = databaseModule.replicaResourceContext(database.name);
    if (
      databaseModule.getDatabase(database.name) !== database.db ||
      current.locationId !== context.locationId ||
      current.directory !== context.directory
    )
      throw new Error("资源准备期间资料库来源已变化，原正文保留");
  };
  assertCurrent();
  if (reference.startsWith(RESOURCE_REFERENCE_PREFIX)) {
    if (
      !database.db
        .prepare("SELECT 1 FROM resource_blobs WHERE id=?")
        .get(resourceReferenceId(reference))
    )
      throw new Error("资源清单尚未接收，原引用保留");
    return reference;
  }
  const path = resolvePath(reference);
  if (!path) {
    if (isSafeResource(reference, field) && !reference.startsWith("tau-collab")) return reference;
    throw new Error("本机资源来源不可用，原引用保留");
  }
  if (database.db.inTransaction) throw new Error("资源读取不能持有业务写锁");
  const actual = await realpath(path),
    root = await realpath(join(context.directory, "resources"));
  assertCurrent();
  const within = relative(root, actual);
  if (
    !within ||
    within === ".." ||
    within.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(within)
  )
    throw new Error("库外文件尚未导入托管资源，原引用保留");
  return databaseModule.importReplicaResource(database.name, actual, assertCurrent);
}
