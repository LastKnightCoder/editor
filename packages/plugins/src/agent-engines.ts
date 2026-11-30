import satisfies from "semver/functions/satisfies.js";
import validRange from "semver/ranges/valid.js";

export interface AgentEngineRequirements {
  readonly pi: string;
}

export interface AgentEngineVersions {
  readonly pi?: string;
}

export function readAgentEngineRequirements(value: unknown): AgentEngineRequirements {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Agent 引擎要求必须是对象");
  const pi = (value as Record<string, unknown>).pi;
  if (typeof pi !== "string" || !pi.trim() || validRange(pi) === null)
    throw new Error("Pi 版本要求必须是有效的 semver 范围");
  return Object.freeze({ pi: pi.trim() });
}

export function assertPiVersionCompatibility(
  requirement: string | undefined,
  version: string | undefined
): void {
  if (requirement === undefined) throw new Error("Pi 扩展未声明支持的 Pi 版本");
  const { pi } = readAgentEngineRequirements({ pi: requirement });
  if (!version || !satisfies(version, pi))
    throw new Error(`Pi 扩展要求 ${pi}，当前宿主为 ${version ?? "未知版本"}`);
}
