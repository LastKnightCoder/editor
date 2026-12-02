import type { TableDefinition, TablePolicy } from "./replication/profile";
import { mainReplicationSources } from "./main-replication-sources.generated";

export interface MainReplicationDeclaration {
  readonly policy?: TablePolicy;
  readonly pending?: readonly string[];
}
export type MainReplicationDeclarations = Readonly<Record<string, MainReplicationDeclaration>>;
export interface MainReplicationSource {
  readonly source: string;
  readonly tables: MainReplicationDeclarations;
}
export interface MainReplicationIssue {
  readonly table: string;
  readonly code: "unclassified" | "missing-table" | "pending";
  readonly detail: string;
}
export interface MainReplicationAudit {
  readonly policies: Readonly<Record<string, TablePolicy>>;
  readonly issues: readonly MainReplicationIssue[];
  readonly classified: number;
  readonly total: number;
}

export class MainReplicationNotReady extends Error {
  constructor(readonly issues: readonly MainReplicationIssue[]) {
    super("当前资料库尚未满足增量同步条件，原资料保持不变");
    this.name = "MainReplicationNotReady";
  }
}

export function auditMainReplicationCatalog(
  catalog: readonly TableDefinition[]
): MainReplicationAudit {
  if (!catalog.length) throw new Error("主库复制声明扫描为空");
  const names = new Set(catalog.map(table => table.name));
  if (names.size !== catalog.length) throw new Error("主库复制表名重复");
  const policies: Record<string, TablePolicy> = Object.create(null);
  const issues: MainReplicationIssue[] = [];
  const declarations = new Map<string, MainReplicationDeclaration>();
  const sources: readonly MainReplicationSource[] = mainReplicationSources;
  for (const source of sources) {
    if (!Object.keys(source.tables).length) throw new Error(`主库复制声明为空: ${source.source}`);
    for (const [name, declaration] of Object.entries(source.tables)) {
      if (declarations.has(name)) throw new Error(`主库复制声明重复: ${name}`);
      declarations.set(name, declaration);
      if (!names.has(name))
        issues.push({ table: name, code: "missing-table", detail: source.source });
      else {
        policies[name] = declaration.policy ?? {};
        for (const detail of declaration.pending ?? [])
          issues.push({ table: name, code: "pending", detail });
      }
    }
  }
  for (const table of catalog)
    if (!declarations.has(table.name))
      issues.push({
        table: table.name,
        code: "unclassified",
        detail: "尚未核验事实／投影／本机范围与特殊存储类型",
      });
  return {
    policies,
    issues,
    classified: catalog.filter(table => declarations.has(table.name)).length,
    total: catalog.length,
  };
}

export function requireMainReplicationPolicies(
  catalog: readonly TableDefinition[]
): Readonly<Record<string, TablePolicy>> {
  const audit = auditMainReplicationCatalog(catalog);
  if (audit.issues.length) throw new MainReplicationNotReady(audit.issues);
  return audit.policies;
}
