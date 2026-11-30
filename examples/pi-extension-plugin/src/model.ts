import type { JsonValue } from "@tau/plugins";
import { agentJson } from "@tau/plugins/agent-protocol";

export const resourceKinds = ["extensions", "skills", "prompts", "themes"] as const;
export type ResourceKind = (typeof resourceKinds)[number];
export type PiPackageSpec = string | ({ source: string } & Record<string, JsonValue>);
export type InstallRequest = { spec: PiPackageSpec; npmCommand?: string[]; cwd?: string };
export type PackageSummary = {
  name: string;
  version: string;
  source: string;
  counts: Record<ResourceKind, number>;
};
export type InstalledPackage = {
  installationId: string;
  revision: string;
  root: string;
  summary: PackageSummary;
};
export type PackageSnapshot = {
  formatVersion: 1;
  installationId: string;
  fingerprint: string;
  revision: string;
  summary: PackageSummary;
  resources: Record<ResourceKind, string[]>;
  packageRoots: string[];
};
export type InstallJob = InstallRequest & {
  operationId: string;
  replace?: string;
  createdAt: number;
};
export type PackageSelection = { package: InstalledPackage; enabled: boolean; spec: PiPackageSpec };

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("需要对象");
  return value as Record<string, unknown>;
}
export function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0"))
    throw new Error("需要非空文本");
  return value;
}
function strings(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("需要文本列表");
  return value.map(text);
}
export function parseSpec(value: unknown): PiPackageSpec {
  if (typeof value === "string") return text(value).trim();
  const input = object(agentJson(value));
  const source = text(input.source).trim();
  for (const kind of resourceKinds) if (input[kind] !== undefined) strings(input[kind]);
  return { ...input, source } as PiPackageSpec;
}
export const sourceOf = (spec: PiPackageSpec) => (typeof spec === "string" ? spec : spec.source);
export function parseInstallRequest(value: unknown): InstallRequest {
  const input = object(value);
  return {
    spec: parseSpec(input.spec),
    ...(input.npmCommand === undefined ? {} : { npmCommand: strings(input.npmCommand) }),
    ...(input.cwd === undefined ? {} : { cwd: text(input.cwd) }),
  };
}
function parseSummary(value: unknown): PackageSummary {
  const input = object(value),
    counts = object(input.counts);
  const parsed = {} as Record<ResourceKind, number>;
  for (const kind of resourceKinds) {
    if (!Number.isSafeInteger(counts[kind]) || (counts[kind] as number) < 0)
      throw new Error("资源数量无效");
    parsed[kind] = counts[kind] as number;
  }
  if (typeof input.version !== "string") throw new Error("扩展版本无效");
  return {
    name: text(input.name),
    version: input.version,
    source: text(input.source),
    counts: parsed,
  };
}
export function parseInstalledPackage(value: unknown): InstalledPackage {
  const input = object(value);
  return {
    installationId: text(input.installationId),
    revision: text(input.revision),
    root: text(input.root),
    summary: parseSummary(input.summary),
  };
}
export function parseSnapshot(value: unknown): PackageSnapshot {
  const input = object(agentJson(value));
  if (input.formatVersion !== 1) throw new Error("不支持的 Pi 资源快照格式");
  const paths = object(input.resources),
    resources = {} as Record<ResourceKind, string[]>;
  for (const kind of resourceKinds) resources[kind] = strings(paths[kind]);
  return {
    formatVersion: 1,
    installationId: text(input.installationId),
    fingerprint: text(input.fingerprint),
    revision: text(input.revision),
    summary: parseSummary(input.summary),
    resources,
    packageRoots: strings(input.packageRoots),
  };
}
export function snapshotPayload(snapshot: PackageSnapshot) {
  return {
    formatVersion: snapshot.formatVersion,
    installationId: snapshot.installationId,
    fingerprint: snapshot.fingerprint,
    summary: snapshot.summary,
    resources: snapshot.resources,
    packageRoots: snapshot.packageRoots,
  };
}
export function parseSelections(value: unknown): PackageSelection[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("Pi 扩展配置无效");
  return value.map(value => {
    const input = object(value);
    if (typeof input.enabled !== "boolean") throw new Error("Pi 扩展启用状态无效");
    return {
      package: parseInstalledPackage(input.package),
      enabled: input.enabled,
      spec: parseSpec(input.spec),
    };
  });
}
export function parseInstallJobs(value: unknown): InstallJob[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("Pi 扩展安装记录无效");
  return value.map(value => {
    const input = object(value);
    return {
      operationId: text(input.operationId),
      ...parseInstallRequest(input),
      ...(input.replace === undefined ? {} : { replace: text(input.replace) }),
      createdAt: typeof input.createdAt === "number" ? input.createdAt : 0,
    };
  });
}
