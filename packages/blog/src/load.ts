import type { DataResult } from "@tau/plugins/publish-data";
import {
  evaluatePluginPackage,
  validatePluginManifest,
  assertRenderTypes,
  PLUGIN_RENDER_VERSION,
  type PublishedPluginRender,
} from "@tau/plugins/publish-artifacts";
import type { EditorExtension } from "@tau/editor/api";
import { pluginModules } from "./plugin-modules";

export async function readVerified(
  url: URL,
  integrity: string,
  signal: AbortSignal
): Promise<string> {
  signal.throwIfAborted();
  if (!/^[a-f0-9]{64}$/.test(integrity)) throw new Error("资源摘要格式错误");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`资源读取失败：HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
  signal.throwIfAborted();
  if (digest !== integrity) throw new Error("资源摘要不匹配");
  return new TextDecoder().decode(bytes);
}

export interface LoadedPlugin {
  extensions: EditorExtension[];
  css?: string;
}

/** 没能装配的内容插件；它声明的节点由渲染器显示局部占位，可按原描述重试。 */
export interface PluginLoadFailure {
  id: string;
  name: string;
  nodeTypes: string[];
  dependency: PublishedPluginRender;
  error: unknown;
}

export interface PreparedContent {
  extensions: EditorExtension[];
  styles: string[];
  failures: PluginLoadFailure[];
}

/** 单个插件的协议、读取、摘要、求值与节点归属校验；任何一步失败都只影响这个插件。 */
export async function loadPlugin(
  dependency: PublishedPluginRender,
  dataUrl: string,
  signal: AbortSignal
): Promise<LoadedPlugin> {
  if (dependency.runtimeVersion !== PLUGIN_RENDER_VERSION) throw new Error("不支持此内容插件协议");
  const manifest = validatePluginManifest(dependency.manifest);
  if (manifest.formatVersion !== 3 && !manifest.editor) throw new Error("内容插件缺少编辑器声明");
  if (Boolean(manifest.styles) !== Boolean(dependency.styles))
    throw new Error("插件样式声明不完整");
  const [code, css] = await Promise.all([
    readVerified(new URL(dependency.entry, dataUrl), manifest.integrity[manifest.main], signal),
    manifest.styles && dependency.styles
      ? readVerified(
          new URL(dependency.styles, dataUrl),
          manifest.integrity[manifest.styles],
          signal
        )
      : undefined,
  ]);
  signal.throwIfAborted();
  const definition = evaluatePluginPackage({ manifest, code, css }, pluginModules);
  if (!definition.editorExtensions?.length) throw new Error("内容插件缺少编辑器贡献");
  assertRenderTypes(definition, dependency.nodeTypes);
  return { extensions: definition.editorExtensions as EditorExtension[], css };
}

export const declaredIdentity = (dependency: PublishedPluginRender) => {
  const manifest = dependency.manifest as { id?: unknown; name?: unknown };
  const id = typeof manifest.id === "string" ? manifest.id : "";
  return {
    id,
    name: typeof manifest.name === "string" && manifest.name ? manifest.name : id,
  };
};

/**
 * 取出快照里的内容插件描述。插件身份或节点归属重叠说明发布数据本身有误：无法判断哪一方该接管节点，
 * 重试也不会改变结果，所以整篇拒绝，交给调用方的错误边界。
 */
export function pluginDependencies(result: DataResult): readonly PublishedPluginRender[] {
  const dependencies = result.data.pluginRenderers ?? [];
  const ids = new Set<string>();
  const types = new Set<string>();
  for (const dependency of dependencies) {
    const { id } = declaredIdentity(dependency);
    if (id && ids.has(id)) throw new Error("内容插件重复");
    ids.add(id);
    for (const type of dependency.nodeTypes) {
      if (types.has(type)) throw new Error(`内容插件节点冲突：${type}`);
      types.add(type);
    }
  }
  return dependencies;
}

/** 正文伴生样式；任何一份失败都整篇拒绝。 */
export function loadContentStyles(result: DataResult, signal: AbortSignal): Promise<string[]> {
  return Promise.all(
    (result.data.contentStyles ?? []).map(ref =>
      readVerified(new URL(ref.href, result.dataUrl), ref.integrity, signal)
    )
  );
}

export type PluginSettled =
  | { state: "ready"; plugin: LoadedPlugin }
  | { state: "failed"; error: unknown };

/** 加载单个插件并把失败收敛为结果；取消仍以拒绝传出。 */
export function settlePlugin(
  dependency: PublishedPluginRender,
  dataUrl: string,
  signal: AbortSignal
): Promise<PluginSettled> {
  return loadPlugin(dependency, dataUrl, signal).then(
    plugin => ({ state: "ready", plugin }),
    (error: unknown) => {
      if (signal.aborted) throw signal.reason ?? error;
      return { state: "failed", error };
    }
  );
}

export async function prepareContent(
  result: DataResult,
  signal: AbortSignal
): Promise<PreparedContent> {
  signal.throwIfAborted();
  const dependencies = pluginDependencies(result);
  const [plugins, contentStyles] = await Promise.all([
    Promise.all(dependencies.map(dependency => settlePlugin(dependency, result.dataUrl, signal))),
    loadContentStyles(result, signal),
  ]);
  signal.throwIfAborted();
  const prepared: PreparedContent = {
    extensions: [],
    styles: [],
    failures: [],
  };
  plugins.forEach((settled, index) => {
    const dependency = dependencies[index];
    if (settled.state === "failed") {
      prepared.failures.push({
        ...declaredIdentity(dependency),
        nodeTypes: [...dependency.nodeTypes],
        dependency,
        error: settled.error,
      });
      return;
    }
    prepared.extensions.push(...settled.plugin.extensions);
    if (settled.plugin.css !== undefined) prepared.styles.push(settled.plugin.css);
  });
  prepared.styles.push(...contentStyles);
  return prepared;
}
