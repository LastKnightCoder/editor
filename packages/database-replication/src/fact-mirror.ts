import { Buffer } from "./bytes";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import type { ReplicaDriver, NativeScalar } from "./driver";
import { quoteIdentifier } from "./catalog";

/** 只缓存事实表；复制元数据和历史版本不进入每轮规划的 SQLite 快照。 */
export function createFactMirror(
  source: ReplicaDriver,
  profile: ReplicationProfile
): ReplicaDriver {
  const mirror = source.fork();
  try {
    for (const table of profile.tables) mirror.db.exec(table.sql);
    for (const table of profile.tables)
      for (const index of table.indexes) mirror.db.exec(index.sql);
    mirror.db.transaction(() => {
      mirror.db.pragma("defer_foreign_keys=ON");
      for (const table of profile.tables) {
        const columns = table.columns.map(column => quoteIdentifier(column.name)).join(",");
        const write = mirror.db.prepare(
          `INSERT INTO ${quoteIdentifier(table.name)}(${columns}) VALUES(${table.columns.map(() => "?").join(",")})`
        );
        const rows = source.db
          .prepare(`SELECT ${columns} FROM ${quoteIdentifier(table.name)}`)
          .raw()
          .iterate() as Iterable<NativeScalar[]>;
        for (const values of rows)
          write.run(
            ...values.map(value => (value instanceof Uint8Array ? Buffer.from(value) : value))
          );
      }
      syncFactSequences(source, mirror, profile);
    })();
    return mirror;
  } catch (error) {
    mirror.close();
    throw error;
  }
}

export function syncFactSequences(
  source: ReplicaDriver,
  mirror: ReplicaDriver,
  profile: ReplicationProfile
): void {
  if (!mirror.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").get()) return;
  const facts = new Set(profile.tables.flatMap(table => [table.name, table.allocator]));
  const sequences = source.db.prepare("SELECT name,seq FROM sqlite_sequence").all() as {
    name: string;
    seq: bigint;
  }[];
  mirror.db.exec("DELETE FROM sqlite_sequence");
  const insert = mirror.db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)");
  for (const sequence of sequences)
    if (facts.has(sequence.name)) insert.run(sequence.name, sequence.seq);
}
