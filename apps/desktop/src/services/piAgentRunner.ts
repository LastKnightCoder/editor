/**
 * 一次性 pi 会话运行器（带工具路径的统一底座）：创建 inMemory 会话（含工具桥清单与
 * 历史灌入）→ prompt → 事件流回调 → 原生调用完成后 dispose。生成编排（vibe_learning）、
 * 行内助手、子代理调研等非主聊天带工具场景全部经此。
 * 事件为 pi 原生 AgentSessionEvent；消费方用 services/piChatEvents 的 reducer 或自行归约。
 */
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { RequestMessage } from "@/types";
import type { LLMModelSetting, LLMProviderSetting, PiThinkingLevel } from "@/types/pi-llm";
import type { PiHostToolSpec } from "@/types/pi-session";
import type { UsageSource } from "@/types/model-usage";
import {
  onPiSessionEvent,
  piSessionAbort,
  piSessionCreate,
  piSessionDispose,
  piSessionPrompt,
} from "@/commands/piSession";
import { toPiChatMessages } from "@/services/piLLM";
import { buildPiPromptPayload } from "./piPromptPayload";
import { remoteResourceToLocal } from "@/utils/resouce";
import { getToolRegistryAgentTools } from "@/agent/toolRegistryAgentTools";
import { getChatDatabase } from "./chatDatabase";
import {
  initPiToolBridge,
  registerPiToolSessionContext,
  unregisterPiToolSessionContext,
  type PiToolSessionContext,
} from "@/services/piToolBridge";

export interface PiAgentRunOptions {
  databaseName?: string;
  provider: LLMProviderSetting;
  model: LLMModelSetting;
  /** chat-core 消息（system 抽出为会话 systemPrompt；最后一条 user 作为 prompt 文本） */
  messages: RequestMessage[];
  /** 思考档位；缺省交给 pi 按模型能力取默认 */
  thinking?: PiThinkingLevel;
  toolScope?: string;
  /** 工具名排除清单（子代理防递归等） */
  excludeToolNames?: string[];
  conversationKey?: string;
  toolContext?: Record<string, unknown>;
  cwd?: string;
  hostToolsOnly?: boolean;
  /** 用量审计归属；缺省按 conversationKey 推导 */
  source?: UsageSource;
  /** 额外工具（覆盖注册表同名），执行经 executeAdditionalTool 路由 */
  additionalTools?: Array<{
    type: "function";
    risk?: PiHostToolSpec["risk"];
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }>;
  executeAdditionalTool?: (payload: {
    toolName: string;
    args: unknown;
    signal: AbortSignal;
  }) => Promise<{
    content: string;
    modelContent?: string;
    isError?: boolean;
    metadata?: Record<string, unknown>;
  } | null>;
}

export interface PiAgentRunResult {
  ok: boolean;
  error?: string;
  /** 最后一条 assistant 消息的正文（工具循环全部结束后） */
  lastAssistantText: string;
  /** 是否被 abort 中止 */
  aborted: boolean;
}

export interface PiAgentRunHandle {
  result: Promise<PiAgentRunResult>;
  abort(): void;
}

export function runPiAgent(
  options: PiAgentRunOptions,
  onEvent?: (event: AgentSessionEvent) => void
): PiAgentRunHandle {
  const bridgeReady = initPiToolBridge();
  options = { ...options, databaseName: options.databaseName ?? getChatDatabase() };
  const sessionId = crypto.randomUUID();
  let settled = false;
  let aborted = false;
  let creationAttempted = false;
  let unsubscribe: (() => void) | undefined;
  let lastAssistantText = "";

  const execute = async (): Promise<PiAgentRunResult> => {
    const { system } = toPiChatMessages(options.messages);
    const lastMessage = options.messages.at(-1);
    if (!lastMessage || lastMessage.role !== ("user" as never)) {
      return {
        ok: false,
        error: "runPiAgent 需要最后一条消息为 user",
        lastAssistantText: "",
        aborted: false,
      };
    }
    // 历史灌入排除最后一条 user（其文本作为 prompt 单独发送）
    const initialMessages = options.messages.slice(0, -1);
    const key = options.conversationKey ?? `one-shot:${sessionId}`;
    const assembly = createToolAssembly(options, key, system);
    const toolSetId = registerPiToolSessionContext(sessionId, assembly.context);
    const thinkingLevel = options.thinking;
    await bridgeReady;
    if (aborted) return { ok: false, lastAssistantText, aborted };
    creationAttempted = true;
    const created = await piSessionCreate(sessionId, {
      scope: key,
      ...(toolSetId ? { toolSetId } : {}),
      ...(options.databaseName ? { databaseName: options.databaseName } : {}),
      cwd: options.cwd ?? "",
      hostToolsOnly: options.hostToolsOnly,
      modelRef: { providerId: options.provider.id, modelId: options.model.id },
      ...(system !== undefined ? { systemPrompt: system } : {}),
      persist: false,
      interactive: false,
      source: {
        ...options.source,
        ...(options.databaseName
          ? { library: options.source?.library ?? options.databaseName }
          : {}),
      },
      ...(assembly.specs.length > 0
        ? { customTools: assembly.specs, activeToolNames: assembly.activeToolNames }
        : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      ...(initialMessages.length > 0 ? { initialMessages } : {}),
    });
    if (!created.ok) {
      return { ok: false, error: created.error, lastAssistantText, aborted };
    }
    if (aborted) return { ok: false, lastAssistantText, aborted };

    const contentItems = Array.isArray(lastMessage.content)
      ? lastMessage.content
      : [{ type: "text" as const, text: lastMessage.content as string }];
    const { promptText, images } = await buildPiPromptPayload(contentItems, {
      resolveRemoteFile: remoteResourceToLocal,
    });
    if (aborted) {
      return { ok: false, lastAssistantText, aborted };
    }

    unsubscribe = onPiSessionEvent(sessionId, event => {
      if (event.type === "message_end" && event.message.role === "assistant") {
        const message = event.message as unknown as {
          content: Array<{ type: string; text?: string }>;
        };
        const text = message.content
          .filter(block => block.type === "text")
          .map(block => block.text ?? "")
          .join("\n\n");
        if (text) lastAssistantText = text;
      }
      if (event.type === "agent_settled") settled = true;
      onEvent?.(event);
    });

    const prompted = await piSessionPrompt(sessionId, promptText, images);
    if (!prompted.ok) {
      return { ok: false, error: prompted.error, lastAssistantText, aborted };
    }
    return { ok: true, lastAssistantText, aborted };
  };
  const result = (async (): Promise<PiAgentRunResult> => {
    let outcome: PiAgentRunResult;
    try {
      outcome = await execute();
    } catch (error) {
      outcome = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        lastAssistantText,
        aborted,
      };
    }
    settled = true;
    unsubscribe?.();
    unregisterPiToolSessionContext(sessionId);
    if (creationAttempted) {
      try {
        const closed = await piSessionDispose(sessionId);
        if (!closed.ok) throw new Error(closed.error ?? "一次性会话未确认关闭");
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { ...outcome, ok: false, error: [outcome.error, reason].filter(Boolean).join("；") };
      }
    }
    return outcome;
  })();

  return {
    result,
    abort: () => {
      if (!settled) {
        aborted = true;
        if (creationAttempted)
          void piSessionAbort(sessionId).catch(error => console.warn("一次性会话取消失败", error));
      }
    },
  };
}

type PiAgentToolOptions = Pick<
  PiAgentRunOptions,
  | "databaseName"
  | "toolScope"
  | "excludeToolNames"
  | "toolContext"
  | "cwd"
  | "hostToolsOnly"
  | "additionalTools"
  | "executeAdditionalTool"
>;
function createToolAssembly(
  options: PiAgentToolOptions,
  key: string,
  systemPrompt?: string
): {
  context: PiToolSessionContext;
  specs: PiHostToolSpec[];
  activeToolNames: string[];
  systemPrompt?: string;
} {
  const tools = options.hostToolsOnly
    ? []
    : getToolRegistryAgentTools({
        databaseName: options.databaseName,
        includeBuiltinSkillTools: true,
        toolScope: options.toolScope,
      }).filter(tool => !options.excludeToolNames?.includes(tool.name));
  const specs = buildToolSpecs(options, tools);
  const activeToolNames = specs.map(tool => tool.name);
  const additionalNames = new Set(options.additionalTools?.map(tool => tool.function.name));
  const executeAdditional = options.executeAdditionalTool;
  const context: PiToolSessionContext = {
    databaseName: options.databaseName,
    conversationKey: key,
    toolScope: options.toolScope,
    sessionTools: tools
      .filter(tool => !additionalNames.has(tool.name))
      .map(tool => ({ ...tool, executor: tool.execute })),
    configuration: {
      specs,
      activeToolNames,
      ...(systemPrompt === undefined ? {} : { systemPrompt }),
    },
    ...(options.toolContext || options.cwd
      ? { toolContext: { ...options.toolContext, ...(options.cwd ? { cwd: options.cwd } : {}) } }
      : {}),
    ...(executeAdditional
      ? {
          executeToolCall: async (payload, signal) => {
            if (!additionalNames.has(payload.toolName)) return null;
            const result = await executeAdditional({
              toolName: payload.toolName,
              args: payload.args,
              signal,
            });
            signal.throwIfAborted();
            return result;
          },
        }
      : {}),
    async prepare(target, signal) {
      signal.throwIfAborted();
      const same =
        target.conversationKey === key &&
        target.context.workspaceId.replace(/\.db$/, "") ===
          options.databaseName?.replace(/\.db$/, "");
      return createToolAssembly(
        {
          ...options,
          databaseName: target.databaseConnection?.databaseName ?? target.context.workspaceId,
          cwd: target.cwd,
          ...(same
            ? {}
            : {
                toolScope: undefined,
                toolContext: undefined,
                additionalTools: undefined,
                executeAdditionalTool: undefined,
              }),
        },
        target.conversationKey,
        same ? systemPrompt : ""
      );
    },
  };
  return {
    context,
    specs,
    activeToolNames,
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
  };
}

function buildToolSpecs(
  options: Pick<PiAgentRunOptions, "toolScope" | "excludeToolNames" | "additionalTools">,
  registryTools: ReturnType<typeof getToolRegistryAgentTools>
): PiHostToolSpec[] {
  const additional = options.additionalTools ?? [];
  const additionalNames = new Set(additional.map(tool => tool.function.name));
  const specs: PiHostToolSpec[] = registryTools
    .filter(tool => !additionalNames.has(tool.name))
    .map(tool => ({
      name: tool.name,
      executionIdentity: tool.executionIdentity,
      description: tool.description,
      parameters: tool.parameters as Record<string, unknown>,
      risk: tool.risk ?? "execute",
      source: tool.source,
    }));
  for (const tool of additional) {
    specs.push({
      name: tool.function.name,
      description: tool.function.description,
      parameters: tool.function.parameters,
      // 同 piChatSession.buildToolLoadout：额外工具只读页面，不声明会在不可交互入口被拒
      risk: tool.risk ?? "read",
    });
  }
  // 按名字排序：工具定义渲染在请求最前，注册表顺序（MCP 异步连接先后）会让同类
  // 一次性调用之间反复丢提示缓存
  specs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return specs;
}
