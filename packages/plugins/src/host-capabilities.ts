export const HOST_CAPABILITIES = ["ai"] as const;

export type HostCapability = (typeof HOST_CAPABILITIES)[number];

const capabilityIds = new Set<string>(HOST_CAPABILITIES);

export const isHostCapability = (value: unknown): value is HostCapability =>
  typeof value === "string" && capabilityIds.has(value);

export function readRequiresField(item: Record<string, unknown>): {
  requires?: readonly HostCapability[];
} {
  if (item.requires === undefined) return {};
  if (!Array.isArray(item.requires)) {
    throw new Error("requires 必须是数组");
  }
  const requires: HostCapability[] = [];
  for (const value of item.requires) {
    if (!isHostCapability(value)) throw new Error(`未知宿主能力要求：${String(value)}`);
    if (!requires.includes(value)) requires.push(value);
  }
  requires.sort();
  return requires.length ? { requires: Object.freeze(requires) } : {};
}

export function normalizeHostCapabilities(values: readonly unknown[]): HostCapability[] {
  if (!Array.isArray(values)) throw new Error("宿主能力集合无效");
  const capabilities: HostCapability[] = [];
  for (const value of values) {
    if (!isHostCapability(value)) throw new Error(`未知宿主能力：${String(value)}`);
    if (!capabilities.includes(value)) capabilities.push(value);
  }
  return capabilities.sort();
}

export function requiredHostCapabilities(manifest: {
  kind?: string;
  packageKind?: string;
  skills?: readonly string[];
  main?: string;
  template?: unknown;
  requires?: readonly HostCapability[];
}): readonly HostCapability[] {
  const capabilities: HostCapability[] = [];
  if (manifest.requires) {
    for (const capability of manifest.requires) {
      if (isHostCapability(capability) && !capabilities.includes(capability))
        capabilities.push(capability);
    }
  }
  const isStandaloneSkills =
    manifest.kind === "skills" ||
    manifest.packageKind === "skills" ||
    (Array.isArray(manifest.skills) && !manifest.main && !manifest.template);
  if (isStandaloneSkills && !capabilities.includes("ai")) capabilities.push("ai");
  capabilities.sort();
  return Object.freeze(capabilities);
}

/** 宿主未声明 capabilities 时按旧客户端兼容放行。 */
export function hostSupportsCapabilities(
  required: readonly HostCapability[],
  hostCapabilities?: readonly HostCapability[]
): boolean {
  if (!required.length || hostCapabilities === undefined) return true;
  return required.every(capability => hostCapabilities.includes(capability));
}

export function assertHostCapabilities(
  required: readonly HostCapability[],
  hostCapabilities?: readonly HostCapability[]
): void {
  if (!hostSupportsCapabilities(required, hostCapabilities)) {
    throw new Error("当前客户端未开放该插件所需能力");
  }
}
