import type { ReplicaDriver } from "./driver";

export function allocatorSequences(
  driver: ReplicaDriver,
  allowed?: readonly string[]
): Record<string, string> {
  if (!driver.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").get())
    return {};
  const rows = driver.db.prepare("SELECT name,seq FROM sqlite_sequence").all() as {
    name: string;
    seq: bigint;
  }[];
  return Object.fromEntries(
    rows
      .filter(row => !allowed || allowed.includes(row.name))
      .map(row => [row.name, String(row.seq)])
  );
}

/** changeset不保存sqlite_sequence，创建后删除的编号仍不得被规划副本复用。 */
export function applyAllocatorSequences(
  driver: ReplicaDriver,
  sequences: Readonly<Record<string, string>>,
  allowed: readonly string[]
): void {
  if (!driver.db.inTransaction) throw new Error("复制分配水位必须与观察增量同事务应用");
  for (const [table, sequence] of Object.entries(sequences)) {
    if (
      !allowed.includes(table) ||
      !/^(0|[1-9]\d*)$/.test(sequence) ||
      BigInt(sequence) > 9223372036854775807n
    )
      throw new Error("已确认安装的分配水位无效");
    const sql = driver.db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?")
      .pluck()
      .get(table);
    if (typeof sql !== "string" || !sql.toUpperCase().includes("AUTOINCREMENT"))
      throw new Error("已确认安装的分配表无效");
    const exists = driver.db.prepare("SELECT 1 FROM sqlite_sequence WHERE name=?").get(table);
    if (exists)
      driver.db
        .prepare("UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name=?")
        .run(BigInt(sequence), table);
    else
      driver.db
        .prepare("INSERT INTO sqlite_sequence(name,seq)VALUES(?,?)")
        .run(table, BigInt(sequence));
  }
}
