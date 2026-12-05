import type { HostCapability } from "@tau/plugins/package";

// 编译期 AI 能力开关：iOS App Store 发行默认关闭，Android 及显式开启 TAU_MOBILE_ENABLE_AI=1 时开启。
export const MOBILE_AI_ENABLED = __TAU_MOBILE_AI_ENABLED__;

export const MOBILE_HOST_CAPABILITIES: readonly HostCapability[] = MOBILE_AI_ENABLED ? ["ai"] : [];

export function filterVisiblePermissions(permissions: readonly string[]): readonly string[] {
  return MOBILE_AI_ENABLED
    ? permissions
    : permissions.filter(permission => !permission.startsWith("ai:"));
}
