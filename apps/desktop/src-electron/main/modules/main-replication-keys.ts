import Database from "better-sqlite3";

type SchemaObject = { type: string; name: string; tbl_name: string; sql: string };
type Column = { name: string; type: string; notnull: number; pk: number; hidden: number };
const identifier = (name: string) => `"${name.replaceAll('"', '""')}"`;
const columnsOf = (db: Database.Database, table: string): Column[] =>
  (db.prepare(`PRAGMA table_xinfo(${identifier(table)})`).all() as Column[]).map(column => ({
    ...column,
    notnull: Number(column.notnull),
    pk: Number(column.pk),
    hidden: Number(column.hidden),
  }));
const primaryColumns = (columns: Column[]) =>
  columns.filter(column => column.pk).sort((left, right) => left.pk - right.pk);

/** Session 不捕获无主键和 NULL 主键；升级仍保留实际额外列与 rowid。 */
export function upgradeReplicationKeys(db: Database.Database, schema: string): void {
  if (!db.inTransaction) throw new Error("主键升级必须在开库事务中执行");
  const expected = new Database(":memory:");
  const upgrades: { table: SchemaObject; definition: string; columns: Column[] }[] = [];
  const objects = db
    .prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid"
    )
    .all() as SchemaObject[];
  try {
    expected.exec(schema);
    for (const table of objects.filter(object => object.type === "table")) {
      const target = primaryColumns(columnsOf(expected, table.name));
      if (!target.length) continue;
      const columns = columnsOf(db, table.name);
      const current = primaryColumns(columns);
      const missing = target.filter(
        column => column.notnull && !columns.find(item => item.name === column.name)?.notnull
      );
      const sameKey =
        current.map(column => column.name).join("\0") ===
        target.map(column => column.name).join("\0");
      if (sameKey && !missing.length) continue;
      if (current.length && !sameKey)
        throw new Error(`无法自动改变已有主键，保留原资料: ${table.name}`);
      if (target.some(column => !columns.some(item => item.name === column.name)))
        throw new Error(`主键升级列缺失，保留原资料: ${table.name}`);
      let definition = table.sql.slice(table.sql.indexOf("("));
      for (const column of missing) {
        const escaped = column.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pattern = new RegExp(`([,(]\\s*"?${escaped}"?\\s+\\w+)`, "i");
        if (!pattern.test(definition))
          throw new Error(`无法读取主键定义: ${table.name}.${column.name}`);
        definition = definition.replace(pattern, "$1 NOT NULL");
      }
      if (!current.length) {
        const end = definition.lastIndexOf(")");
        definition = `${definition.slice(0, end)}, PRIMARY KEY(${target.map(column => identifier(column.name)).join(",")})${definition.slice(end)}`;
      }
      upgrades.push({ table, definition, columns });
    }
  } finally {
    expected.close();
  }
  if (!upgrades.length) return;
  const dependent = objects.filter(object => object.type === "view" || object.type === "trigger");
  for (const object of dependent) db.exec(`DROP ${object.type} ${identifier(object.name)}`);
  for (const { table, definition, columns } of upgrades) {
    const temporary = `_tau_replica_key_${table.name}`;
    const names = columns.filter(column => !column.hidden).map(column => identifier(column.name));
    if (!/\bWITHOUT\s+ROWID\b/i.test(table.sql)) {
      const rowid = ["rowid", "_rowid_", "oid"].find(
        alias => !columns.some(column => column.name.toLowerCase() === alias)
      );
      if (!rowid) throw new Error("主键表的 rowid 别名均被占用");
      names.unshift(rowid);
    }
    const projection = names.join(",");
    db.exec(`CREATE TABLE ${identifier(temporary)} ${definition}`);
    db.exec(
      `INSERT INTO ${identifier(temporary)}(${projection}) SELECT ${projection} FROM ${identifier(table.name)}`
    );
    db.exec(
      `DROP TABLE ${identifier(table.name)}; ALTER TABLE ${identifier(temporary)} RENAME TO ${identifier(table.name)}`
    );
    for (const index of objects.filter(
      object => object.type === "index" && object.tbl_name === table.name
    ))
      db.exec(index.sql);
  }
  for (const type of ["view", "trigger"])
    for (const object of dependent.filter(object => object.type === type)) db.exec(object.sql);
}
