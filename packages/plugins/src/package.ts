export { assertLocalId } from "./ids.ts";
import { comparePluginVersions } from "./version.ts";
import type { PluginCategory } from "./categories.ts";
import type { PluginManifestI18n } from "./catalog-i18n.ts";
import type { PluginPermission } from "./permissions.ts";
import type { HostCapability } from "./host-capabilities.ts";
import { validateBackendManifest, type PluginBackendManifest } from "./backend-manifest.ts";
import { readPluginMetadata, readPluginFilePath, readPluginFiles } from "./package-fields.ts";
import { validateUnifiedPluginManifest } from "./unified.ts";
export {
  validateBackendManifest,
  PLUGIN_SYSTEM_ACCESS,
  type PluginBackendManifest,
  type PluginSystemAccess,
} from "./backend-manifest.ts";

export { comparePluginVersions } from "./version.ts";
export { readAgentPluginManifest, type AgentPluginManifest } from "./agent-manifest.ts";
export { PLUGIN_CATEGORIES, isPluginCategory, type PluginCategory } from "./categories.ts";
export {
  parseLocalizedReadmeFilename,
  type PluginLocalizedMetadata,
  type PluginManifestI18n,
} from "./catalog-i18n.ts";
export { PLUGIN_PERMISSIONS, isPluginPermission, type PluginPermission } from "./permissions.ts";
export {
  HOST_CAPABILITIES,
  isHostCapability,
  readRequiresField,
  normalizeHostCapabilities,
  requiredHostCapabilities,
  hostSupportsCapabilities,
  assertHostCapabilities,
  type HostCapability,
} from "./host-capabilities.ts";
export { PLUGIN_AI_CAPABILITIES, isPluginAICapability } from "./ai.ts";

export const PLUGIN_SHARED_MODULES = [
  "@tau/plugins",
  "@tau/plugins/whiteboard",
  "@tau/plugins/sync",
  "@tau/ui",
  "@tau/ui/charts",
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
] as const;

export interface LegacyPluginManifest {
  formatVersion: 2;
  id: string;
  name: string;
  version: string;
  minAppVersion?: string;
  apiVersion: 1;
  platform: "desktop";
  format: "cjs";
  main: string;
  backend?: PluginBackendManifest;
  styles?: string;
  /** 静态编辑器贡献在窗口启动时装配，启停需重启。 */
  editor?: true;
  whiteboard?: true;
  /** 插件中心分类，作者自填，不与实际注册对账。 */
  categories?: readonly PluginCategory[];
  /** 仅参与搜索匹配。 */
  keywords?: readonly string[];
  /** 可选多语言展示资料（名称、简介、关键词），未命中时回退顶层字段。 */
  i18n?: PluginManifestI18n;
  /** 作者可选声明的插件支持语言（BCP 47），仅在详情页有值时展示。 */
  locales?: readonly string[];
  /** 可申请的业务数据权限上限；实际授权由用户在调用时决定。 */
  permissions?: readonly PluginPermission[];
  /** 插件运行强依赖的宿主能力；宿主未开放时不分发、不激活。 */
  requires?: readonly HostCapability[];
  /** 包内 `skills/<id>/` 目录，随插件启停。 */
  skills?: readonly string[];
  integrity: Record<string, string>;
}

export type PluginManifest =
  | LegacyPluginManifest
  | import("./unified.ts").UnifiedDesktopPluginManifest
  | import("./unified.ts").UnifiedAgentPluginManifest;

/** 宿主内部传输的已读取产物，不属于作者运行时 API。 */
export interface DevelopmentPluginPackage {
  manifest: PluginManifest | import("./portable").PortablePluginManifest;
  code: string;
  css?: string;
}

/** 按实际使用的包字段解析身份、权限、入口和摘要。 */
export function validatePluginManifest(value: unknown): PluginManifest {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("插件清单必须是对象");
  const item = value as Record<string, unknown>;
  if (item.formatVersion === 4) {
    const manifest = validateUnifiedPluginManifest(item);
    if (manifest.profile !== "desktop-v1" && manifest.profile !== "agent-v1")
      throw new Error("插件未声明桌面运行配置");
    return manifest;
  }
  if (
    item.formatVersion !== 2 ||
    item.apiVersion !== 1 ||
    item.platform !== "desktop" ||
    item.format !== "cjs"
  )
    throw new Error("插件包格式、API 版本或平台不兼容");
  const metadata = readPluginMetadata(item);
  const main = readPluginFilePath(item.main, ".js");
  const backend = item.backend === undefined ? undefined : validateBackendManifest(item.backend);
  if (!backend) throw new Error("桌面包格式 2 必须声明后台，普通插件使用格式 3");
  if (backend?.entry === main) throw new Error("后台入口不能与渲染入口相同");
  if (backend && typeof item.minAppVersion !== "string")
    throw new Error("后台插件必须声明最低客户端版本");
  if (item.minAppVersion !== undefined) {
    if (typeof item.minAppVersion !== "string") throw new Error("最低客户端版本无效");
    comparePluginVersions(item.minAppVersion, item.minAppVersion);
  }
  const styles = item.styles === undefined ? undefined : readPluginFilePath(item.styles, ".css");
  const files = readPluginFiles(item, [
    main,
    ...(styles ? [styles] : []),
    ...(backend ? [backend.entry] : []),
  ]);
  return Object.freeze({
    formatVersion: item.formatVersion,
    ...metadata,
    ...(typeof item.minAppVersion === "string" ? { minAppVersion: item.minAppVersion } : {}),
    apiVersion: 1,
    platform: "desktop",
    format: "cjs",
    main,
    ...(backend ? { backend } : {}),
    ...(item.editor === true ? { editor: true as const } : {}),
    ...(item.whiteboard === true ? { whiteboard: true as const } : {}),
    ...files,
    ...(styles === undefined ? {} : { styles }),
  });
}

/** 静态内容贡献在启动时固定，启停与更新需要重启。 */
export const isContentPlugin = (manifest: { id: string; editor?: true; whiteboard?: true }) =>
  manifest.editor === true || manifest.whiteboard === true;
