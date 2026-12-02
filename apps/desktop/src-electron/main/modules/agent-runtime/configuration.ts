import type { LLMModelSetting, LLMProviderSetting, PiThinkingLevel } from "@tau/ai/models";
import { isThinkingLevel } from "@tau/shared/chat-core";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";
import { parseAgentHostToolBindings, type AgentHostToolBinding } from "./host-tools";
import { runtimeRecord, runtimeString } from "./validation";
import type { PreparedAgentExtension } from "@tau/plugins/agent";
import { readAgentEngineRequirements, type AgentEngineRequirements } from "@tau/plugins/agent";
import { parsePreparedAgentExtension } from "@tau/plugins/agent-bundle";
import { isAbsolute } from "node:path";
import {
  CURRENT_SESSION_VERSION,
  parseSessionEntries,
  type SessionManager,
  type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";

type InitialMessage = Parameters<SessionManager["appendMessage"]>[0];

export interface AgentRuntimeModuleLoad {
  readonly engines?: AgentEngineRequirements;
  readonly bundle: PreparedAgentExtension;
  readonly entry: string;
}

export interface DesktopPiInitialization {
  bridgedNames: string[];
  activeBridgeNames?: string[];
  hostToolsOnly: boolean;
  dynamicPrompt: boolean;
  retryMaxRetries: number;
  dumpRequestDir?: string;
}

export interface AgentRuntimeSessionConfiguration {
  systemPrompt?: string;
  shellPath?: string;
  desktop?: DesktopPiInitialization;
  modules?: AgentRuntimeModuleLoad[];
  hostTools: { bindings: AgentHostToolBinding[]; authorize: boolean };
  resources: { extensions: string[]; skills: string[]; prompts: string[]; themes: string[] };
}

export interface AgentRuntimeInitialization extends AgentRuntimeSessionConfiguration {
  providers?: LLMProviderSetting[];
  modelRef?: { providerId: string; modelId: string };
  sessionDir?: string;
  sessionFile?: string;
  piSessionId?: string;
  authPath?: string;
  modelsPath?: string;
  thinkingLevel?: PiThinkingLevel;
  initialMessages: InitialMessage[];
  sessionAssembly?: boolean;
  terminal: { columns: number; rows: number };
}

function moduleBundles(value: unknown): AgentRuntimeModuleLoad[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new AgentProtocolError("INVALID_ARGUMENT", "运行模块必须是数组");
  return value.map(value => {
    const input = runtimeRecord(value, "运行模块装配");
    const entry = runtimeString(input.entry, "运行模块物理入口");
    if (!isAbsolute(entry))
      throw new AgentProtocolError("INVALID_ARGUMENT", "运行模块物理入口必须由宿主解析为绝对路径");
    return {
      entry,
      bundle: parsePreparedAgentExtension(input.bundle),
      ...(input.engines === undefined
        ? {}
        : { engines: readAgentEngineRequirements(input.engines) }),
    };
  });
}

function optionalString(value: unknown, label: string): string | undefined {
  return value === undefined ? undefined : runtimeString(value, label);
}

function desktopSettings(value: unknown): DesktopPiInitialization | undefined {
  if (value === undefined) return undefined;
  const input = runtimeRecord(value, "桌面会话配置");
  if (
    typeof input.hostToolsOnly !== "boolean" ||
    typeof input.dynamicPrompt !== "boolean" ||
    typeof input.retryMaxRetries !== "number" ||
    !Number.isSafeInteger(input.retryMaxRetries) ||
    input.retryMaxRetries < 0
  )
    throw new AgentProtocolError("INVALID_ARGUMENT", "桌面会话配置无效");
  return {
    bridgedNames: strings(input.bridgedNames, "桥接工具"),
    ...(input.activeBridgeNames === undefined
      ? {}
      : { activeBridgeNames: strings(input.activeBridgeNames, "活跃桥接工具") }),
    hostToolsOnly: input.hostToolsOnly,
    dynamicPrompt: input.dynamicPrompt,
    retryMaxRetries: input.retryMaxRetries,
    dumpRequestDir: optionalString(input.dumpRequestDir, "请求记录目录"),
  };
}

function initialMessages(value: unknown): InitialMessage[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new AgentProtocolError("INVALID_ARGUMENT", "历史消息必须是数组");
  const timestamp = new Date().toISOString();
  const lines = [
    {
      type: "session",
      id: "initial-import",
      cwd: ".",
      timestamp,
      version: CURRENT_SESSION_VERSION,
    },
    ...value.map((message, index) => ({
      type: "message",
      id: `initial-${index}`,
      parentId: null,
      timestamp,
      message,
    })),
  ];
  const parsed = parseSessionEntries(lines.map(value => JSON.stringify(value)).join("\n"));
  const messages = parsed.filter((entry): entry is SessionMessageEntry => entry.type === "message");
  if (messages.length !== value.length)
    throw new AgentProtocolError("INVALID_ARGUMENT", "历史消息包含无效原生消息");
  return messages.map(entry => {
    const message = entry.message;
    if (message.role === "compactionSummary" || message.role === "branchSummary")
      throw new AgentProtocolError("INVALID_ARGUMENT", "摘要记录请通过原生会话导入恢复");
    return message;
  });
}

function optionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new AgentProtocolError("INVALID_ARGUMENT", `${label} 必须是有限数字`);
  return value;
}

function strings(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new AgentProtocolError("INVALID_ARGUMENT", `${label} 必须是数组`);
  return value.map(item => runtimeString(item, label));
}

function api(value: unknown): LLMProviderSetting["api"] {
  if (
    value !== "openai-completions" &&
    value !== "openai-responses" &&
    value !== "anthropic-messages"
  )
    throw new AgentProtocolError("INVALID_ARGUMENT", "应用模型协议无效");
  return value;
}

function thinking(value: unknown): PiThinkingLevel | undefined {
  if (value === undefined) return undefined;
  if (!isThinkingLevel(value)) throw new AgentProtocolError("INVALID_ARGUMENT", "推理档位无效");
  return value;
}

function model(value: unknown): LLMModelSetting {
  const input = runtimeRecord(value, "模型");
  if (typeof input.reasoning !== "boolean" || !Array.isArray(input.input))
    throw new AgentProtocolError("INVALID_ARGUMENT", "模型能力无效");
  const modalities = input.input.map(value => {
    if (value !== "text" && value !== "image")
      throw new AgentProtocolError("INVALID_ARGUMENT", "模型输入类型无效");
    return value;
  });
  let headers: Record<string, string> | undefined;
  if (input.headers !== undefined) {
    headers = Object.fromEntries(
      Object.entries(runtimeRecord(input.headers, "模型请求头")).map(([key, value]) => {
        if (typeof value !== "string")
          throw new AgentProtocolError("INVALID_ARGUMENT", "模型请求头值无效");
        return [key, value];
      })
    );
  }
  const cost = input.cost === undefined ? undefined : runtimeRecord(input.cost, "模型单价");
  const inputCost = cost ? optionalNumber(cost.input, "输入单价") : undefined;
  const outputCost = cost ? optionalNumber(cost.output, "输出单价") : undefined;
  if (cost && (inputCost === undefined || outputCost === undefined))
    throw new AgentProtocolError("INVALID_ARGUMENT", "模型单价不完整");
  if (input.stripThinkTags !== undefined && typeof input.stripThinkTags !== "boolean")
    throw new AgentProtocolError("INVALID_ARGUMENT", "思考标签选项无效");
  return {
    id: runtimeString(input.id, "modelId"),
    reasoning: input.reasoning,
    input: modalities,
    name: optionalString(input.name, "模型名称"),
    contextWindow: optionalNumber(input.contextWindow, "上下文窗口"),
    maxTokens: optionalNumber(input.maxTokens, "最大输出"),
    thinkingLevel: thinking(input.thinkingLevel),
    ...(input.api === undefined ? {} : { api: api(input.api) }),
    ...(input.samplingParams === undefined
      ? {}
      : { samplingParams: runtimeRecord(input.samplingParams, "采样参数") }),
    ...(input.compat === undefined ? {} : { compat: runtimeRecord(input.compat, "兼容参数") }),
    ...(headers ? { headers } : {}),
    ...(typeof input.stripThinkTags === "boolean" ? { stripThinkTags: input.stripThinkTags } : {}),
    ...(cost && inputCost !== undefined && outputCost !== undefined
      ? {
          cost: {
            input: inputCost,
            output: outputCost,
            cacheRead: optionalNumber(cost.cacheRead, "缓存读取单价"),
            cacheWrite: optionalNumber(cost.cacheWrite, "缓存写入单价"),
          },
        }
      : {}),
  };
}

function provider(value: unknown): LLMProviderSetting {
  const input = runtimeRecord(value, "模型服务商");
  if (!Array.isArray(input.models) || typeof input.apiKey !== "string")
    throw new AgentProtocolError("INVALID_ARGUMENT", "模型服务商配置无效");
  return {
    id: runtimeString(input.id, "providerId"),
    name: runtimeString(input.name, "服务商名称"),
    baseUrl: runtimeString(input.baseUrl, "服务商地址"),
    apiKey: input.apiKey,
    api: api(input.api),
    ...(input.builtin === undefined ? {} : { builtin: runtimeString(input.builtin, "内置服务商") }),
    models: input.models.map(model),
  };
}

export function parseAgentRuntimeSessionConfiguration(
  value: unknown
): AgentRuntimeSessionConfiguration {
  const input = runtimeRecord(value, "Agent 会话装配");
  const resources =
    input.resources === undefined ? {} : runtimeRecord(input.resources, "Agent 资源");
  const hostTools = input.hostTools === undefined ? {} : runtimeRecord(input.hostTools, "宿主工具");
  if (hostTools.authorize !== undefined && typeof hostTools.authorize !== "boolean")
    throw new AgentProtocolError("INVALID_ARGUMENT", "宿主审批配置无效");
  return {
    systemPrompt:
      input.systemPrompt === undefined
        ? undefined
        : typeof input.systemPrompt === "string"
          ? input.systemPrompt
          : runtimeString(input.systemPrompt, "系统提示"),
    shellPath: optionalString(input.shellPath, "命令解释器"),
    desktop: desktopSettings(input.desktop),
    modules: moduleBundles(input.modules),
    hostTools: {
      bindings: parseAgentHostToolBindings(hostTools.bindings),
      authorize: hostTools.authorize === true,
    },
    resources: {
      extensions: strings(resources.extensions, "扩展入口"),
      skills: strings(resources.skills, "Skill 入口"),
      prompts: strings(resources.prompts, "提示模板入口"),
      themes: strings(resources.themes, "主题入口"),
    },
  };
}

export function parseAgentRuntimeInitialization(value: unknown): AgentRuntimeInitialization {
  const input = runtimeRecord(value, "Agent 运行配置");
  const terminal = input.terminal === undefined ? {} : runtimeRecord(input.terminal, "终端尺寸");
  if (input.sessionAssembly !== undefined && typeof input.sessionAssembly !== "boolean")
    throw new AgentProtocolError("INVALID_ARGUMENT", "会话装配协商无效");
  const columns =
    terminal.columns === undefined ? 100 : optionalNumber(terminal.columns, "终端列数");
  const rows = terminal.rows === undefined ? 36 : optionalNumber(terminal.rows, "终端行数");
  if (
    !columns ||
    !rows ||
    !Number.isSafeInteger(columns) ||
    !Number.isSafeInteger(rows) ||
    columns < 1 ||
    rows < 1
  )
    throw new AgentProtocolError("INVALID_ARGUMENT", "终端尺寸无效");
  if (input.providers !== undefined && !Array.isArray(input.providers))
    throw new AgentProtocolError("INVALID_ARGUMENT", "模型配置必须是数组");
  const ref = input.modelRef === undefined ? undefined : runtimeRecord(input.modelRef, "模型引用");
  return {
    ...parseAgentRuntimeSessionConfiguration(input),
    sessionAssembly: input.sessionAssembly === true,
    ...(Array.isArray(input.providers) ? { providers: input.providers.map(provider) } : {}),
    ...(ref
      ? {
          modelRef: {
            providerId: runtimeString(ref.providerId, "providerId"),
            modelId: runtimeString(ref.modelId, "modelId"),
          },
        }
      : {}),
    sessionDir: optionalString(input.sessionDir, "会话目录"),
    sessionFile: optionalString(input.sessionFile, "会话文件"),
    piSessionId: optionalString(input.piSessionId, "会话身份"),
    authPath: optionalString(input.authPath, "认证文件"),
    modelsPath: optionalString(input.modelsPath, "原生模型配置"),
    thinkingLevel: thinking(input.thinkingLevel),
    initialMessages: initialMessages(input.initialMessages),
    terminal: { columns, rows },
  };
}
