import type { PluginContext, PluginDefinition, PluginWindowDefinition } from "@tau/plugins";
import { attachPluginWindows } from "./windows";
import { pluginWindowPackageKey } from "../../../shared/plugin-window-values";
import type {
  DesktopPluginPackage as DevelopmentPluginPackage,
  DesktopPluginManifest,
} from "../../../shared/plugin-package";
import { isContentPlugin } from "@tau/plugins/package";
import { version as appVersion } from "../../../package.json";
import { hasPluginContent } from "@tau/plugins/rendering";
import { evaluateDesktopPluginPackage } from "../../../shared/plugin-rendering";
import {
  readDesktopPluginManifest,
  assertDesktopPluginCompatibility,
} from "../../../shared/plugin-package";
import {
  contentPluginDefinition,
  contentPluginLoaded,
  rememberContentPlugin,
} from "./content-plugin-state";
import { type PluginHost } from "@tau/plugins/host";

export type SharedPluginModules = Readonly<Record<string, unknown>>;

export function bindPackageWindows(artifact: DevelopmentPluginPackage) {
  return async (
    context: PluginContext,
    definition: Omit<PluginDefinition, "windows"> & { windows?: readonly PluginWindowDefinition[] }
  ) =>
    definition.windows?.length
      ? attachPluginWindows(context, await pluginWindowPackageKey(artifact), definition.windows)
      : undefined;
}

export function registerPluginPackage(
  host: PluginHost,
  metadata: DesktopPluginManifest,
  loadPackage: () => Promise<DevelopmentPluginPackage>,
  getModules: () => Promise<SharedPluginModules>
) {
  const manifest = readDesktopPluginManifest(metadata);
  assertDesktopPluginCompatibility(manifest, appVersion);
  // 登记只使用静态元信息，启用时才执行包快照。
  host.registerDeferred(
    manifest,
    async signal => {
      const modules = await getModules();
      signal.throwIfAborted();
      const artifact = await loadPackage();
      signal.throwIfAborted();
      if (JSON.stringify(readDesktopPluginManifest(artifact.manifest)) !== JSON.stringify(manifest))
        throw new Error("插件包已变化，请刷新后重试");
      const definition =
        contentPluginLoaded(manifest.id) || isContentPlugin(manifest)
          ? contentPluginDefinition(artifact)
          : evaluateDesktopPluginPackage(artifact, modules, appVersion);
      if (hasPluginContent(definition)) {
        rememberContentPlugin(artifact);
        if (!contentPluginLoaded(manifest.id)) throw new Error("内容插件需重启应用后加载");
      }
      signal.throwIfAborted();
      return {
        ...definition,
        create() {
          const instance = definition.create();
          if (!instance || typeof instance.activate !== "function")
            throw new Error("插件实例缺少 activate");
          return {
            async activate(context) {
              if (artifact.css && !hasPluginContent(definition)) {
                const style = document.createElement("style");
                style.dataset.tauPlugin = manifest.id;
                style.textContent = artifact.css;
                document.head.append(style);
                context.register({ dispose: () => style.remove() });
                context.signal.addEventListener("abort", () => style.remove(), {
                  once: true,
                });
              }
              await instance.activate(context);
            },
            async deactivate() {
              await instance.deactivate?.();
            },
          };
        },
      };
    },
    async (context, definition) => bindPackageWindows(await loadPackage())(context, definition),
    manifest
  );
}
