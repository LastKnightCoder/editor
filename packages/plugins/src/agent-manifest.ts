import { assertPackagePath } from "./package-paths.ts";
import { readAgentEngineRequirements, type AgentEngineRequirements } from "./agent-engines.ts";

function assetPath(value: unknown): string {
  assertPackagePath(value);
  return value;
}

export interface AgentPluginManifest {
  readonly apiVersion: 1;
  readonly runtime: "node";
  readonly modules: readonly string[];
  readonly assets?: readonly string[];
  readonly engines?: AgentEngineRequirements;
}

export function readAgentPluginManifest(value: unknown): AgentPluginManifest {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Agent 运行模块声明必须是对象");
  const input = value as Record<string, unknown>;
  if (
    input.apiVersion !== 1 ||
    input.runtime !== "node" ||
    !Array.isArray(input.modules) ||
    input.modules.length === 0
  )
    throw new Error("Agent 运行模块协议或入口无效");
  const modules = input.modules.map(value => {
    const path = assetPath(value);
    if (!/\.(?:js|mjs|cjs)$/.test(path)) throw new Error("Agent 运行模块需要 JavaScript 入口");
    return path;
  });
  if (input.assets !== undefined && !Array.isArray(input.assets))
    throw new Error("Agent 运行资源必须是数组");
  const assets = Array.isArray(input.assets) ? input.assets.map(assetPath) : [];
  if (new Set([...modules, ...assets]).size !== modules.length + assets.length)
    throw new Error("Agent 模块与资源路径不能重复");
  return Object.freeze({
    apiVersion: 1,
    runtime: "node",
    modules: Object.freeze(modules),
    ...(input.engines === undefined ? {} : { engines: readAgentEngineRequirements(input.engines) }),
    ...(assets.length ? { assets: Object.freeze(assets) } : {}),
  });
}
