import { Buffer } from "./bytes";
import type Database from "better-sqlite3";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import { quoteIdentifier } from "./catalog";
import type { ReplicaDriver, NativeScalar } from "./driver";
import { withReplicaInstallScope } from "./install-scope";

interface Rule {
  child: string;
  parent: string;
  columns: string[];
  targets: string[];
}
function rules(database: Database.Database): Rule[] {
  const tables = database
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .pluck()
    .all() as string[];
  return tables.flatMap(child => {
    const rows = database.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(child)})`).all() as {
      id: number | bigint;
      seq: number | bigint;
      table: string;
      from: string;
      to: string | null;
      on_delete: string;
    }[];
    const groups = new Map<string, typeof rows>();
    for (const row of rows)
      if (row.on_delete === "CASCADE") {
        const key = String(row.id),
          group = groups.get(key) ?? [];
        group.push(row);
        groups.set(key, group);
      }
    return [...groups.values()].map(group => {
      group.sort((a, b) => Number(a.seq) - Number(b.seq));
      const parent = group[0]?.table;
      if (!parent) throw new Error("级联引用缺少目标表");
      const keys = (
        database.prepare(`PRAGMA table_info(${quoteIdentifier(parent)})`).all() as {
          name: string;
          pk: number | bigint;
        }[]
      )
        .filter(column => Number(column.pk))
        .sort((a, b) => Number(a.pk) - Number(b.pk));
      const targets = group.map(row => row.to ?? keys[Number(row.seq)]?.name);
      if (targets.some(column => !column)) throw new Error("级联引用缺少目标列");
      return { child, parent, columns: group.map(row => row.from), targets: targets as string[] };
    });
  });
}

export function replicaCascadeTables(
  database: Database.Database,
  facts: ReadonlySet<string>
): readonly string[] {
  const dependencies = rules(database),
    parents = new Set(facts),
    children = new Set<string>();
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const rule of dependencies)
      if (parents.has(rule.parent) && !facts.has(rule.child) && !children.has(rule.child)) {
        children.add(rule.child);
        parents.add(rule.child);
        expanded = true;
      }
  }
  return [...children].sort();
}

/** 原生安装不隐式级联事实；本机从属行按 SQLite 已声明的删除语义先在同事务清理。 */
export class ReplicaCascades {
  readonly tables: readonly string[];
  private readonly actions: { parent: string; indices: number[]; remove: Database.Statement }[];
  constructor(
    private readonly driver: ReplicaDriver,
    private readonly profile: ReplicationProfile
  ) {
    const facts = new Set(profile.tables.map(table => table.name));
    const dependencies = rules(driver.db).filter(
      rule => facts.has(rule.parent) && !facts.has(rule.child)
    );
    this.tables = replicaCascadeTables(driver.db, facts);
    this.actions = dependencies.map(rule => {
      const parent = profile.tables.find(table => table.name === rule.parent);
      const indices = rule.targets.map(
        column => parent?.columns.findIndex(item => item.name === column) ?? -1
      );
      if (indices.includes(-1)) throw new Error("级联安装目标列缺失");
      return {
        parent: rule.parent,
        indices,
        remove: driver.db.prepare(
          `DELETE FROM ${quoteIdentifier(rule.child)} WHERE ${rule.columns.map(column => `${quoteIdentifier(column)} IS ?`).join(" AND ")}`
        ),
      };
    });
  }
  apply(bytes: Uint8Array): readonly string[] {
    const deletes = this.driver.inspect(bytes).filter(row => row.operation === "delete");
    if (!deletes.length || !this.actions.length) return [];
    let changed = false;
    this.driver.runVerified(
      [],
      this.profile.tables.map(table => table.name),
      () =>
        withReplicaInstallScope(this.driver.db, () => {
          for (const row of deletes)
            for (const action of this.actions)
              if (row.table === action.parent) {
                const values = action.indices.map(index => row.oldValues[index]);
                if (values.some(value => value === undefined))
                  throw new Error("级联安装缺少已删除行的原值");
                if (values.includes(null)) continue;
                changed =
                  Boolean(
                    action.remove.run(
                      ...(values as NativeScalar[]).map(value =>
                        value instanceof Uint8Array ? Buffer.from(value) : value
                      )
                    ).changes
                  ) || changed;
              }
        })
    );
    return changed ? this.tables : [];
  }
}
