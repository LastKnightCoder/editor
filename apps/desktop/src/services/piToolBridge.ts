/**
 * pi 工具桥（渲染端）：主进程 pi customTools 的 execute 经 pi-tool-call 事件派发到此，
 * 路由 ToolRegistry 执行后经 pi-session:tool-* 回传。会话上下文（conversationKey/toolScope）
 * 由 piChatSession 在创建会话时注册。
 * 一次性会话（piAgentRunner）可经 executeToolCall 上下文接管 additionalTools 的执行。
 */
import {
  onPiToolCall,
  onPiToolCancel,
  piSessionToolError,
  piSessionToolResult,
} from "@/commands/piSession";
import toolRegistry, { ensureToolingReady } from "@/tools";
import type { MessageContent, ToolCallPayload } from "@/types";
import type { PiHostToolCallResult, PiToolCallPayload, PiHostToolSpec } from "@/types/pi-session";
import { piToolDefinitionKey } from "@/types/pi-session";
import { initPiInteractions } from "./piInteractions";
import { on } from "@/electron";
import type { RegisteredTool } from "@/tools/toolRegistry";
import { parseAgentExecutionStamp } from "@tau/plugins/agent-protocol";
import {
  receivePiSessionContext,
  subscribePiSessionContexts,
  forgetPiSessionContext,
  getPiSessionContext,
} from "./piSessionContexts";
import type { PiSessionContextChange } from "../../shared/pi-session-context";
import {
  parsePiSessionAssemblyTarget,
  parsePiSessionToolPreparation,
  parsePiSessionToolInheritance,
  type PiSessionAssemblyTarget,
  type PiSessionToolPreparation,
} from "../../shared/pi-session-assembly";
import type { AgentMethodContext } from "@tau/plugins/agent-peer";
import { updateDatabaseConnection } from "./command-context";
import { connectAgentSessionRenderer } from "@/app/plugins/agent-services";

/** 会话级执行器（一次性会话的 additionalTools 路由）：返回 null 表示未接管，落回 ToolRegistry */
export type PiToolCallExecutor = (
  payload: PiToolCallPayload,
  signal: AbortSignal
) => Promise<PiHostToolCallResult | null>;

export interface PiToolSessionContext {
  databaseName?: string;
  sessionTools?: RegisteredTool[];
  toolScope?: string;
  scopedTools?: RegisteredTool[];
  conversationKey?: string;
  toolContext?: Record<string, unknown>;
  executeToolCall?: PiToolCallExecutor;
  configuration?: Omit<PiSessionToolPreparation, "toolSetId">;
  prepare?(
    target: PiSessionAssemblyTarget,
    signal: AbortSignal
  ): Promise<{
    context: PiToolSessionContext;
    specs: readonly PiHostToolSpec[];
    activeToolNames: readonly string[];
    systemPrompt?: string;
  }>;
}

const sessionContexts = new Map<string, PiToolSessionContext>();
const toolSets = new Map<
  string,
  { sessionId: string; generation?: string; context: PiToolSessionContext }
>();
const calls = new Map<string, { sessionId: string; controller: AbortController }>();
const callKey = (sessionId: string, toolCallId: string, executionId?: string) =>
  JSON.stringify([sessionId, toolCallId, executionId]);

export function registerPiToolSessionContext(
  sessionId: string,
  context: PiToolSessionContext,
  retainedId?: string
): string {
  if (retainedId) {
    const previous = toolSets.get(retainedId);
    if (previous) {
      if (previous.sessionId !== sessionId) throw new Error("工具快照不属于原宿主");
      sessionContexts.set(sessionId, previous.context);
      return retainedId;
    }
  }
  const snapshot = {
    ...context,
    ...(context.configuration
      ? {
          configuration: JSON.parse(
            JSON.stringify(context.configuration)
          ) as PiToolSessionContext["configuration"],
        }
      : {}),
    ...(context.sessionTools
      ? {
          sessionTools: context.sessionTools.map(tool => ({
            ...tool,
            parameters: structuredClone(tool.parameters),
          })),
        }
      : {}),
    ...(context.scopedTools
      ? {
          scopedTools: context.scopedTools.map(tool => ({
            ...tool,
            parameters: structuredClone(tool.parameters),
          })),
        }
      : {}),
    ...(context.toolContext ? { toolContext: { ...context.toolContext } } : {}),
  };
  const id = retainedId ?? crypto.randomUUID();
  toolSets.set(id, {
    sessionId,
    context: snapshot,
    generation: getPiSessionContext(sessionId)?.context.generation,
  });
  sessionContexts.set(sessionId, snapshot);
  return id;
}

export function releasePiToolSet(id: string): void {
  const entry = toolSets.get(id);
  if (!entry) return;
  toolSets.delete(id);
  if (sessionContexts.get(entry.sessionId) === entry.context) {
    const remaining = [...toolSets.values()].findLast(value => value.sessionId === entry.sessionId);
    if (remaining) sessionContexts.set(entry.sessionId, remaining.context);
    else sessionContexts.delete(entry.sessionId);
  }
}

export function unregisterPiToolSessionContext(sessionId: string): void {
  for (const call of calls.values()) if (call.sessionId === sessionId) call.controller.abort();
  sessionContexts.delete(sessionId);
  for (const [id, toolSet] of toolSets) if (toolSet.sessionId === sessionId) toolSets.delete(id);
}

export async function preparePiToolSession(value: unknown, call: AgentMethodContext) {
  if (
    !value ||
    typeof value !== "object" ||
    !("toolSetId" in value) ||
    !("target" in value) ||
    typeof value.toolSetId !== "string"
  )
    throw new Error("工具快照装配请求无效");
  const target = parsePiSessionAssemblyTarget(value.target);
  const execution = parseAgentExecutionStamp(target.context);
  if (JSON.stringify(execution) !== JSON.stringify(parseAgentExecutionStamp(call.execution)))
    throw new Error("目标装配执行身份不一致");
  if (target.databaseConnection) updateDatabaseConnection(target.databaseConnection);
  const inheritance =
    "inherit" in value && value.inherit !== undefined
      ? parsePiSessionToolInheritance(value.inherit)
      : undefined;
  const source = toolSets.get(value.toolSetId);
  if (
    !source ||
    source.sessionId !== (inheritance?.parentSessionId ?? target.sessionId) ||
    (inheritance
      ? source.generation !== inheritance.parentGeneration || source.sessionId === target.sessionId
      : source.generation && source.generation !== execution.generation)
  )
    throw new Error("原工具快照已退出或被替换");
  if (inheritance) {
    if (
      target.context.sessionId !== inheritance.agentId ||
      source.context.databaseName?.replace(/\.db$/, "") !==
        target.context.workspaceId.replace(/\.db$/, "")
    )
      throw new Error("子会话身份与原父资料库不一致");
    const configuration = inheritance.configuration;
    const originals = new Set(source.context.configuration?.specs.map(piToolDefinitionKey));
    if (
      configuration.specs.some(spec => !originals.has(piToolDefinitionKey(spec))) ||
      configuration.activeToolNames.some(
        name => !configuration.specs.some(spec => spec.name === name)
      )
    )
      throw new Error("子工具定义与原父快照不一致");
    call.signal.throwIfAborted();
    const prepare = source.context.prepare;
    const childKey = `${source.context.conversationKey ?? inheritance.parentSessionId}:subagent:${inheritance.agentId}`;
    const childContext: PiToolSessionContext = {
      ...source.context,
      databaseName: target.databaseConnection?.databaseName ?? target.context.workspaceId,
      conversationKey: childKey,
      configuration,
      toolContext: { ...source.context.toolContext, agentTitle: inheritance.agentTitle },
      ...(prepare
        ? {
            prepare: async (nextTarget, signal) => {
              const next = await prepare(nextTarget, signal);
              signal.throwIfAborted();
              return {
                ...next,
                systemPrompt: configuration.systemPrompt,
                context: {
                  ...next.context,
                  prepare: childContext.prepare,
                  toolContext: { ...next.context.toolContext, agentTitle: inheritance.agentTitle },
                  configuration: {
                    specs: next.specs,
                    activeToolNames: next.activeToolNames,
                    ...(configuration.systemPrompt === undefined
                      ? {}
                      : { systemPrompt: configuration.systemPrompt }),
                  },
                },
              };
            },
          }
        : {}),
    };
    const toolSetId = registerPiToolSessionContext(target.sessionId, childContext);
    const child = toolSets.get(toolSetId);
    if (child) child.generation = execution.generation;
    return { ...configuration, toolSetId };
  }
  const initial =
    !source.generation &&
    target.reason === "startup" &&
    target.conversationKey === source.context.conversationKey;
  source.generation ??= execution.generation;
  if (initial && source.context.configuration)
    return parsePiSessionToolPreparation({
      ...source.context.configuration,
      toolSetId: value.toolSetId,
    });
  if (!source.context.prepare) throw new Error("原工具快照没有目标装配器");
  const prepared = await source.context.prepare(target, call.signal);
  call.signal.throwIfAborted();
  if (toolSets.get(value.toolSetId) !== source) throw new Error("原工具快照已退出或被替换");
  const parsed = parsePiSessionToolPreparation(
    JSON.parse(
      JSON.stringify({
        toolSetId: "prepared",
        specs: prepared.specs,
        activeToolNames: prepared.activeToolNames,
        systemPrompt: prepared.systemPrompt,
      })
    )
  );
  const toolSetId = registerPiToolSessionContext(source.sessionId, prepared.context);
  const next = toolSets.get(toolSetId);
  if (next) next.generation = execution.generation;
  releasePiToolSet(value.toolSetId);
  return { ...parsed, toolSetId };
}

/** 消息块数组（modelContent）→ 发给模型的纯文本 */
const modelTextOf = (blocks: MessageContent[] | undefined): string | undefined => {
  if (!blocks) return undefined;
  return blocks
    .map(block =>
      block.type === "text"
        ? block.text
        : block.type === "image"
          ? "[图片]"
          : `[文件：${block.fileName ?? ""}]`
    )
    .join("\n");
};

const toBridgeResult = (result: {
  content?: string;
  modelContent?: MessageContent[];
  metadata?: Record<string, unknown>;
  isParameterError?: boolean;
  isCancelled?: boolean;
}): PiHostToolCallResult => {
  const modelText = modelTextOf(result.modelContent);
  return {
    content: result.content ?? "",
    ...(modelText !== undefined ? { modelContent: modelText } : {}),
    ...(result.metadata !== undefined ? { metadata: result.metadata } : {}),
    ...(result.isParameterError || result.isCancelled || result.metadata?.isError === true
      ? { isError: true }
      : {}),
  };
};

let applicationServices: ReturnType<typeof connectAgentSessionRenderer> | undefined;

/** 应用启动时挂载一次（模块加载即执行，事件监听随 preload 常驻） */
export function initPiToolBridge(): Promise<void> {
  if (applicationServices) return applicationServices.ready;
  applicationServices = connectAgentSessionRenderer();
  initPiInteractions();
  ensureToolingReady();
  subscribePiSessionContexts(change => {
    for (const toolSet of toolSets.values())
      if (toolSet.sessionId === change.sessionId) toolSet.generation ??= change.context.generation;
    const context = sessionContexts.get(change.sessionId);
    if (
      change.previousConversationKey &&
      change.previousConversationKey !== change.conversationKey &&
      context?.conversationKey === change.previousConversationKey
    )
      sessionContexts.delete(change.sessionId);
  });
  on("pi-session-context", (_event: unknown, change: PiSessionContextChange) =>
    receivePiSessionContext(change)
  );
  on(
    "pi-session-context-closed",
    (_event: unknown, value: { sessionId: string; generation: string }) => {
      for (const [id, toolSet] of toolSets)
        if (toolSet.sessionId === value.sessionId && toolSet.generation === value.generation) {
          toolSets.delete(id);
          if (sessionContexts.get(value.sessionId) === toolSet.context)
            sessionContexts.delete(value.sessionId);
        }
      forgetPiSessionContext(value.sessionId, value.generation);
    }
  );

  onPiToolCancel(({ sessionId, toolCallId, executionId }) => {
    calls.get(callKey(sessionId, toolCallId, executionId))?.controller.abort();
  });

  onPiToolCall(payload => {
    const { sessionId, toolCallId, toolName, args, executionId } = payload;
    const key = callKey(sessionId, toolCallId, executionId);
    if (calls.has(key)) return;
    const controller = new AbortController();
    calls.set(key, { sessionId, controller });
    void (async () => {
      const selected = payload.toolSetId ? toolSets.get(payload.toolSetId) : undefined;
      const context = payload.toolSetId
        ? selected?.sessionId === sessionId
          ? selected.context
          : undefined
        : sessionContexts.get(sessionId);
      try {
        if (!context) throw new Error("工具会话上下文已失效，请重新发起回答");
        const execution =
          payload.execution === undefined ? undefined : parseAgentExecutionStamp(payload.execution);
        if (execution && selected?.generation && execution.generation !== selected.generation)
          throw new Error("工具快照的原生进程代次不一致");
        if (
          execution &&
          context.databaseName &&
          execution.workspaceId.replace(/\.db$/, "") !== context.databaseName.replace(/\.db$/, "")
        )
          throw new Error("工具执行身份与原资料库快照不一致");
        if (context?.executeToolCall) {
          const override = await context.executeToolCall(payload, controller.signal);
          controller.signal.throwIfAborted();
          if (override) {
            await piSessionToolResult(sessionId, toolCallId, override, executionId);
            return;
          }
        }
        if (!context.databaseName) throw new Error("会话所属数据库尚未就绪，请重新发起回答");
        const call: ToolCallPayload = {
          id: toolCallId,
          function: {
            name: toolName,
            arguments: args === undefined ? "" : JSON.stringify(args),
          },
        };
        const result = await toolRegistry.executeToolCall(call, {
          signal: controller.signal,
          databaseName: context.databaseName,
          sessionTools: context.sessionTools ?? context.scopedTools ?? [],
          scopedTools: context?.scopedTools,
          conversationKey: context?.conversationKey,
          toolContext: {
            ...context.toolContext,
            executionId,
            ...(execution ? { agentExecution: execution } : {}),
          },
        });
        if (!result) {
          await piSessionToolError(sessionId, toolCallId, "工具执行未返回结果", executionId);
          return;
        }
        await piSessionToolResult(sessionId, toolCallId, toBridgeResult(result), executionId);
      } catch (error) {
        await piSessionToolError(
          sessionId,
          toolCallId,
          error instanceof Error ? error.message : String(error),
          executionId
        );
      } finally {
        calls.delete(key);
      }
    })().catch(error => console.error("[pi-tool] 回传工具终态失败", error));
  });
  return applicationServices.ready;
}
