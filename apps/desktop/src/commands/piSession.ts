/**
 * PiSessionHost 的渲染端封装：
 * 会话生命周期经 IPC 驱动，事件为 pi-coding-agent 原生 AgentSessionEvent（按 sessionId 过滤回调），无二次包装。
 * 工具桥：主进程 pi-tool-call 事件 → 渲染端执行 → pi-session:tool-* 回传。
 */
import { invoke, on, off } from "@/electron";
import { withModule } from "./module-init";
import { currentCommandScope, bindDatabaseCommands } from "@/services/command-context";
import { resolveAgentExtensions } from "@/services/agent-extensions";
import type { PiSessionContextChange } from "../../shared/pi-session-context";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { PiThinkingLevel } from "@/types/pi-llm";
import type {
  ChatConversationTurn,
  ConversationTreeNode,
  PiHostToolCallResult,
  PiHostToolSpec,
  PiPromptDisplay,
  PiPromptImage,
  PiPromptRetry,
  PiSessionCreateRequestV2,
  PiSessionLocation,
  PiToolCallPayload,
  PiToolApprovalChoice,
  PiSessionInteractionSnapshot,
  PiWorkspaceInfo,
} from "@/types/pi-session";
import type { AskQuestionAnswerItem } from "@tau/shared/chat-core";
import type { ChatMessage, ChatSessionMessage } from "@/types";
import type { AgentTerminalFrame, PiSessionUiPromptUpdate } from "../../shared/agent-terminal";
import type { JsonValue } from "@tau/plugins";
import type {
  AgentSessionControl,
  AgentExecutionStamp,
  AgentSubmissionInput,
  AgentSubmissionUpdate,
} from "@tau/plugins/agent";
import {
  parseAgentSubmission,
  parseAgentSubmissionInput,
  parseAgentSubmissionUpdate,
  parseAgentCancellation,
} from "@tau/plugins/agent-submissions";
import { agentJson } from "@tau/plugins/agent-protocol";
import type {
  PiSessionControlContextResult,
  PiSessionOperationResult,
  PiSessionControlResult,
} from "@/types/pi-session";

export type PiSessionCreateOptions = Omit<PiSessionCreateRequestV2, "sessionId">;

interface Outcome {
  ok: boolean;
  error?: string;
}

export function piSessionControlContext(sessionId: string): Promise<PiSessionControlContextResult> {
  return invoke("pi-session:control-context", { sessionId });
}
export function piSessionOperate(
  sessionId: string,
  operation: Parameters<AgentSessionControl["operate"]>[0],
  execution: AgentExecutionStamp
): Promise<PiSessionOperationResult> {
  return invoke("pi-session:operate", { sessionId, operation, execution });
}

async function sessionControlCall<T>(
  sessionId: string,
  method: string,
  payload: JsonValue,
  execution: AgentExecutionStamp,
  decode: (value: unknown) => T
): Promise<PiSessionControlResult<T>> {
  const outcome = await piSessionOperate(
    sessionId,
    { domain: "session", method, payloadVersion: { major: 1, minor: 0 }, payload },
    execution
  );
  return outcome.ok ? { ...outcome, value: decode(outcome.value) } : outcome;
}

export function piSessionSubmit(
  sessionId: string,
  input: AgentSubmissionInput,
  execution: AgentExecutionStamp
) {
  return sessionControlCall(
    sessionId,
    "submit",
    agentJson(parseAgentSubmissionInput(input)),
    execution,
    parseAgentSubmission
  );
}
export function piSessionCancel(
  sessionId: string,
  targetRequestId: string,
  execution: AgentExecutionStamp
) {
  return sessionControlCall(
    sessionId,
    "cancel",
    { targetRequestId },
    execution,
    parseAgentCancellation
  );
}
export function piSessionSubmissionStatus(
  sessionId: string,
  targetRequestId: string,
  execution: AgentExecutionStamp
) {
  return sessionControlCall(
    sessionId,
    "submission-status",
    { targetRequestId },
    execution,
    parseAgentSubmissionUpdate
  );
}
export function piSessionWaitSubmission(
  sessionId: string,
  targetRequestId: string,
  execution: AgentExecutionStamp
) {
  return sessionControlCall(
    sessionId,
    "submission-wait",
    { targetRequestId },
    execution,
    parseAgentSubmissionUpdate
  );
}
export function onPiSessionSubmission(
  sessionId: string,
  listener: (update: AgentSubmissionUpdate) => void
): () => void {
  const handler = (_event: unknown, payload: { sessionId: string; update: unknown }) => {
    if (payload?.sessionId === sessionId) listener(parseAgentSubmissionUpdate(payload.update));
  };
  on("pi-session-submission", handler);
  return () => off("pi-session-submission", handler);
}

export function piSessionTerminalInput(sessionId: string, data: string): Promise<Outcome> {
  return invoke("pi-session:terminal-input", { sessionId, data });
}
export function piSessionTerminalResize(
  sessionId: string,
  columns: number,
  rows: number,
  redraw = false
): Promise<Outcome> {
  return invoke("pi-session:terminal-resize", { sessionId, columns, rows, redraw });
}

export function onPiSessionTerminal(
  sessionId: string,
  listener: (frame: AgentTerminalFrame) => void
): () => void {
  const handler = (_event: unknown, payload: { sessionId: string; frame: AgentTerminalFrame }) => {
    if (payload?.sessionId === sessionId) listener(payload.frame);
  };
  on("pi-session-terminal", handler);
  return () => off("pi-session-terminal", handler);
}

export function onPiSessionUiPrompt(
  sessionId: string,
  listener: (phase: "prompt-start" | "prompt-end", event: JsonValue) => void
): () => void {
  const handler = (_event: unknown, payload: PiSessionUiPromptUpdate) => {
    if (payload?.sessionId === sessionId) listener(payload.phase, payload.event);
  };
  on("pi-session-ui", handler);
  return () => off("pi-session-ui", handler);
}

/** 本窗口全部宿主会话的待处理交互（工具审批 + 提问）快照 */
export function piSessionInteractions(): Promise<
  Outcome & { snapshots: PiSessionInteractionSnapshot[] }
> {
  return invoke("pi-session:interactions");
}

export function piSessionApproveTool(
  sessionId: string,
  requestId: string,
  choice: PiToolApprovalChoice
): Promise<Outcome> {
  return invoke("pi-session:approve-tool", { sessionId, requestId, choice });
}

export function piSessionAnswerQuestion(
  sessionId: string,
  requestId: string,
  answers: AskQuestionAnswerItem[]
): Promise<Outcome> {
  return invoke("pi-session:answer-question", { sessionId, requestId, answers });
}

export function onPiSessionInteractions(
  listener: (snapshot: PiSessionInteractionSnapshot) => void
): () => void {
  const handler = (_event: unknown, snapshot: PiSessionInteractionSnapshot) => listener(snapshot);
  on("pi-session-interactions", handler);
  return () => off("pi-session-interactions", handler);
}

/** 创建/打开会话；返回 pi 会话 id 与会话文件名（目录表据此登记，下次打开走 resume） */
export function piSessionCreate(
  sessionId: string,
  options: PiSessionCreateOptions
): Promise<
  Outcome & { piSessionId?: string; sessionFile?: string; context?: PiSessionContextChange }
> {
  const scope = currentCommandScope();
  const databaseName = options.databaseName ?? scope?.databaseName;
  const captured = { ...scope, ...(databaseName ? { databaseName } : {}) };
  const commands = bindDatabaseCommands({ invoke }, captured);
  return (async () => {
    const extensions =
      options.extensions ??
      (databaseName ? await resolveAgentExtensions(databaseName, captured.signal) : []);
    captured.signal?.throwIfAborted();
    return commands.invoke("pi-session:create", {
      sessionId,
      ...options,
      databaseName,
      extensions,
    });
  })();
}

/**
 * 发送一轮。display = 这条用户消息的桌面展示形态：主进程在它落盘后紧跟着写展示 entry，
 * 重开对话时文件卡片、mention 照原样显示（一次性会话不传）。
 */
export function piSessionPrompt(
  sessionId: string,
  text: string,
  images?: PiPromptImage[],
  display?: PiPromptDisplay,
  retry?: PiPromptRetry,
  onAccepted?: () => void
): Promise<Outcome> {
  if (!onAccepted)
    return invoke<Outcome>("pi-session:prompt", { sessionId, text, images, display, retry });
  const inputId = display?.clientId ?? crypto.randomUUID();
  let accepted = false;
  const accept = () => {
    if (accepted) return;
    accepted = true;
    onAccepted();
  };
  const handler = (_event: unknown, payload: { sessionId?: string; inputId?: string }) => {
    if (payload?.sessionId === sessionId && payload.inputId === inputId) accept();
  };
  on("pi-session-input-accepted", handler);
  return (async () => {
    try {
      const outcome = await invoke<Outcome>("pi-session:prompt", {
        sessionId,
        text,
        images,
        display,
        retry,
        inputId,
      });
      if (outcome.ok) accept();
      return outcome;
    } finally {
      off("pi-session-input-accepted", handler);
    }
  })();
}

/**
 * 运行中插话：交 pi 原生 steer 队列，在当前轮工具跑完后、下一次请求模型前送达。
 * reason=not-streaming 表示这轮已经结束（会话空闲），调用方应改走普通发送/排队。
 */
export function piSessionSteer(
  sessionId: string,
  text: string,
  images?: PiPromptImage[],
  display?: PiPromptDisplay
): Promise<Outcome & { reason?: "not-streaming" | "error" }> {
  return invoke("pi-session:steer", { sessionId, text, images, display });
}

export function piSessionCompact(
  sessionId: string
): Promise<Outcome & { estimatedTokensAfter?: number; missing?: boolean; unchanged?: boolean }> {
  return invoke("pi-session:compact", { sessionId });
}

/** 中止会话；stranded = 中止时还没送达、已被清出 pi 队列的插话文本 */
export function piSessionAbort(
  sessionId: string,
  options?: { compactionOnly: boolean }
): Promise<
  Outcome & { stranded?: string[]; strandedInputs?: { inputId?: string; text: string }[] }
> {
  return invoke("pi-session:abort", { sessionId, ...options });
}

export function piSessionDispose(sessionId: string): Promise<Outcome> {
  return invoke<Outcome>("pi-session:dispose", { sessionId });
}

/**
 * 读对话内容（M4）：会话文件当前叶子路径 → 桌面展示消息。纯读，不起 pi 会话。
 * 文件尚不存在（首轮没等到回答 pi 不落盘）返回空数组。
 */
export function piSessionTranscript(
  location: PiSessionLocation
): Promise<Outcome & Partial<Pick<ChatMessage, "messages" | "compaction">>> {
  return invoke("pi-session:transcript", location);
}

/**
 * 改会话树（分支都在同一文件里）：回退到用户消息之前（编辑重发/重新生成）、
 * 分叉到回答之后（从这里建分支）、切到某个版本、省略 entry（删除）。entryId 取投影的 piEntryIds /
 * piVersions。
 */
export type PiSessionEdit =
  | { kind: "rewind"; entryId: string }
  | { kind: "fork"; entryId: string }
  | { kind: "switch"; entryId: string }
  | { kind: "omit"; entryIds: string[] };

/**
 * 改会话树：宿主会话开着且空闲时主进程直接改它（不重建、会话授权保留），运行中会被拒绝；
 * 没开着就改文件。返回改后的投影。
 */
export function piSessionEdit(
  location: PiSessionLocation,
  edit: PiSessionEdit
): Promise<Outcome & Partial<Pick<ChatMessage, "messages" | "compaction">>> {
  return invoke("pi-session:edit", { location, edit });
}

/** 对话里的一轮（正文引用的预览）：不在当前分支也能读到；已删除时 turn 为 null */
export function piSessionTurn(
  location: PiSessionLocation,
  entryId: string
): Promise<Outcome & { turn?: ChatConversationTurn | null }> {
  return withModule("pi-session", () => invoke("pi-session:turn", { location, entryId }));
}

/** 树谱视图：对话里全部用户消息组成的树（回答折叠），切换节点用 switch */
export function piSessionTree(
  location: PiSessionLocation
): Promise<Outcome & { nodes?: ConversationTreeNode[] }> {
  return invoke("pi-session:tree", location);
}

export interface SessionSyncFile {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
}

/** 同步只枚举当前会话文件，内容由宿主逐块传输。 */
export function piSessionSyncFiles(
  databaseName: string
): Promise<Outcome & { files?: SessionSyncFile[] }> {
  return invoke("pi-session:sync-files", { databaseName });
}

export const piSessionLockLibrary = (databaseName: string): Promise<Outcome> =>
  invoke("pi-session:lock-library", { databaseName });
export const piSessionUnlockLibrary = (databaseName: string): Promise<Outcome> =>
  invoke("pi-session:unlock-library", { databaseName });
export const piSessionInstallDownload = (
  databaseName: string,
  hasSessions: boolean,
  reusedSessionFiles: string[]
): Promise<Outcome> =>
  invoke("pi-session:install-download", { databaseName, hasSessions, reusedSessionFiles });

export type PiSessionRecovery = Outcome & {
  toolSetId?: string;
  context?: PiSessionContextChange;
  sessionId?: string;
  modelRef?: { providerId: string; modelId: string };
  thinkingLevel?: PiThinkingLevel;
  cwd?: string;
  toolSpecs?: PiHostToolSpec[];
  toolScope?: string;
  busy?: boolean;
  runStartedAt?: number;
  lastAssistantOutcome?: { finishReason: string; errorMessage?: string };
  manualCompaction?: boolean;
  compaction?: ChatMessage["compaction"];
  messages?: ChatSessionMessage[];
  streamingMessage?: Extract<AgentSessionEvent, { type: "message_start" }>["message"];
};

/** 渲染层重载后按 scope 恢复宿主、运行状态及尚未落盘的回答快照。 */
export function piSessionFindByScope(scope: string): Promise<PiSessionRecovery> {
  return invoke("pi-session:find-by-scope", { scope });
}

export interface PiShellInfo {
  ok: boolean;
  /** 本机自动检测到的 shell（Windows 上的 Git Bash） */
  detected?: string;
  /** 用户在设置里填的路径 */
  configured?: string;
  /** probe（或已填路径）是否存在；未填时为 undefined */
  configuredExists?: boolean;
  /** 实际会用的路径；空时 Windows 用 PowerShell，其余平台使用系统 shell */
  effective?: string;
}

/** 命令执行环境状态；probe 传入待校验的路径（设置页边输入边提示） */
export function piSessionShellInfo(probe?: string): Promise<PiShellInfo> {
  return invoke("pi-session:shell-info", probe === undefined ? {} : { probe });
}

/** 对话工作目录的实际路径与仓库分支；cwd 为空即应用数据目录 */
export function piWorkspaceInfo(cwd: string): Promise<Outcome & { info?: PiWorkspaceInfo }> {
  return invoke("pi-session:workspace-info", { cwd });
}

export function piWorkspaceBranches(cwd: string): Promise<Outcome & { branches?: string[] }> {
  return invoke("pi-session:workspace-branches", { cwd });
}

export function piWorkspaceCheckout(cwd: string, branch: string): Promise<Outcome> {
  return invoke("pi-session:workspace-checkout", { cwd, branch });
}

/**
 * 切换会话的活跃工具集（下一轮生效）。注册全集在创建时定死，这里只改启用子集，
 * 用户开关工具无需重建会话。工具定义渲染在请求最前，只在真变化时调用。
 */
export function piSessionSetActiveTools(
  sessionId: string,
  activeToolNames: string[]
): Promise<Outcome> {
  return invoke("pi-session:set-active-tools", { sessionId, activeToolNames });
}

/** 每轮 agent start 前替换会话 systemPrompt（system 变化不重建会话） */
export function piSessionSetSystemPrompt(
  sessionId: string,
  systemPrompt: string
): Promise<Outcome> {
  return invoke<Outcome>("pi-session:set-system-prompt", { sessionId, systemPrompt });
}

export function piSessionToolResult(
  sessionId: string,
  toolCallId: string,
  result: PiHostToolCallResult,
  executionId?: string
): Promise<Outcome> {
  return invoke<Outcome>("pi-session:tool-result", { sessionId, toolCallId, result, executionId });
}

export function piSessionToolError(
  sessionId: string,
  toolCallId: string,
  error: string,
  executionId?: string
): Promise<Outcome> {
  return invoke<Outcome>("pi-session:tool-error", { sessionId, toolCallId, error, executionId });
}

type PiSessionEventEnvelope = {
  sessionId: string;
  event: AgentSessionEvent;
  modelRef?: PiSessionRecovery["modelRef"];
};

export function onPiSessionEvent(
  sessionId: string,
  listener: (event: AgentSessionEvent, modelRef?: PiSessionRecovery["modelRef"]) => void
): () => void {
  // preload 的 on 透传 ipcRenderer.on：第一个参数是 IPC event，载荷在第二位（项目既有约定）
  const handler = (_ipcEvent: unknown, payload: PiSessionEventEnvelope) => {
    if (payload?.sessionId === sessionId) listener(payload.event, payload.modelRef);
  };
  on("pi-session-event", handler);
  return () => off("pi-session-event", handler);
}

export function onPiToolCall(listener: (payload: PiToolCallPayload) => void): () => void {
  const handler = (_ipcEvent: unknown, payload: PiToolCallPayload) => {
    if (payload?.sessionId) listener(payload);
  };
  on("pi-tool-call", handler);
  return () => off("pi-tool-call", handler);
}

export function onPiToolCancel(listener: (payload: PiToolCallPayload) => void): () => void {
  const handler = (_event: unknown, payload: PiToolCallPayload) => listener(payload);
  on("pi-tool-cancel", handler);
  return () => off("pi-tool-cancel", handler);
}
