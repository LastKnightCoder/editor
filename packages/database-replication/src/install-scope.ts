import type Database from "better-sqlite3";

/** 安装事实或读取投影不重放来源业务副作用，作用域与原事务共同回滚。 */
export function withReplicaInstallScope(
  db: Database.Database,
  body: () => void,
  options: { required?: boolean } = {}
): void {
  const present = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='replica_install_context'")
      .get()
  );
  if (!present) {
    if (options.required) throw new Error("复制安装作用域缺失，原数据保留");
    body();
    return;
  }
  const active = db
    .prepare("SELECT active FROM replica_install_context WHERE id='main'")
    .pluck()
    .get();
  if (!db.inTransaction || (active !== 0n && active !== 0))
    throw new Error("复制安装作用域无效，原输入保留");
  db.prepare("UPDATE replica_install_context SET active=1 WHERE id='main'").run();
  try {
    const result: unknown = body();
    if (result && typeof result === "object" && typeof Reflect.get(result, "then") === "function")
      throw new Error("复制安装作用域不能等待异步工作");
  } finally {
    db.prepare("UPDATE replica_install_context SET active=0 WHERE id='main'").run();
  }
}
