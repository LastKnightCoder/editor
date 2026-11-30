import type {
  AgentCancellation,
  AgentReturnedInput,
  AgentSubmission,
  AgentSubmissionInput,
  AgentSubmissionUpdate,
  AgentControlContext,
  AgentExecutionStamp,
  AgentLocalContract,
  AgentOperation,
  AgentSessionControl,
} from "./agent";
import type { Disposable, JsonValue } from "./contract";
import {
  agentJson,
  AgentProtocolError,
  parseAgentExecutionStamp,
  parseAgentProtocolError,
  parseAgentSessionContext,
  parseAgentRuntimeIdentity,
  parseAgentOperation,
} from "./agent-protocol";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentProtocolError("INVALID_SUBMISSION", "提交状态必须是对象");
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    throw new AgentProtocolError("INVALID_SUBMISSION", "提交身份或状态不能为空");
  return value;
}
export function parseAgentSubmissionInput(value: unknown): AgentSubmissionInput {
  const input = object(agentJson(value));
  if (
    typeof input.text !== "string" ||
    !Array.isArray(input.attachments) ||
    (input.delivery !== "normal" && input.delivery !== "steer" && input.delivery !== "followUp")
  )
    throw new AgentProtocolError("INVALID_SUBMISSION", "提交文本、附件或投递模式无效");
  return Object.freeze({
    inputId: text(input.inputId),
    text: input.text,
    attachments: Object.freeze(input.attachments.map(agentJson)),
    delivery: input.delivery,
    ...(input.targetRunId === undefined ? {} : { targetRunId: text(input.targetRunId) }),
  });
}
export function parseAgentSubmission(value: unknown): AgentSubmission {
  const input = object(agentJson(value));
  if (
    input.disposition !== "accepted" &&
    input.disposition !== "queued" &&
    input.disposition !== "handled"
  )
    throw new AgentProtocolError("INVALID_SUBMISSION", "提交回执的接收状态无效");
  return Object.freeze({
    requestId: text(input.requestId),
    inputId: text(input.inputId),
    disposition: input.disposition,
    ...(input.runId === undefined ? {} : { runId: text(input.runId) }),
  });
}
export function parseAgentSubmissionUpdate(value: unknown): AgentSubmissionUpdate {
  const input = object(agentJson(value));
  if (
    typeof input.terminal !== "boolean" ||
    typeof input.delivered !== "boolean" ||
    !Number.isSafeInteger(input.sequence) ||
    (input.sequence as number) < 0
  )
    throw new AgentProtocolError("INVALID_SUBMISSION", "提交的结束标记或状态序号无效");
  let returnedInputs: readonly AgentReturnedInput[] | undefined;
  if (input.returnedInputs !== undefined) {
    if (!Array.isArray(input.returnedInputs))
      throw new AgentProtocolError("INVALID_SUBMISSION", "退回输入必须是数组");
    returnedInputs = Object.freeze(
      input.returnedInputs.map(value => {
        const item = object(value);
        return Object.freeze({ requestId: text(item.requestId), inputId: text(item.inputId) });
      })
    );
  }
  const execution = parseAgentExecutionStamp(input.execution);
  const receipt = parseAgentSubmission(input.receipt);
  if (
    execution.requestId !== receipt.requestId ||
    (execution.inputId !== undefined && execution.inputId !== receipt.inputId)
  )
    throw new AgentProtocolError("INVALID_SUBMISSION", "回执与原提交的身份不一致");
  return Object.freeze({
    execution,
    context: parseAgentSessionContext(input.context),
    receipt,
    state: text(input.state),
    terminal: input.terminal,
    delivered: input.delivered,
    sequence: input.sequence as number,
    ...(input.failure === undefined
      ? {}
      : { failure: Object.freeze(parseAgentProtocolError(input.failure).toJSON()) }),
    ...(returnedInputs === undefined ? {} : { returnedInputs }),
  });
}
export function parseAgentCancellation(value: unknown): AgentCancellation {
  const input = object(agentJson(value));
  if (input.disposition !== "canceled" && input.disposition !== "already-settled")
    throw new AgentProtocolError("INVALID_SUBMISSION", "取消回执状态无效");
  const target = parseAgentSubmissionUpdate(input.target);
  if (!target.terminal)
    throw new AgentProtocolError("INVALID_SUBMISSION", "取消回执的目标尚未结束");
  return Object.freeze({ disposition: input.disposition, target });
}

export interface AgentSessionControlService extends AgentSessionControl {
  context(): Promise<AgentControlContext>;
  subscribe(listener: (update: AgentSubmissionUpdate) => void): Disposable;
}

export const agentSessionControl: AgentLocalContract<AgentSessionControlService> = Object.freeze({
  id: "tau.services.session",
  major: 1,
  minMinor: 0,
  is(value: unknown): value is AgentSessionControlService {
    return (
      !!value &&
      typeof value === "object" &&
      ["context", "submit", "operate", "cancel", "status", "wait", "subscribe"].every(
        name => name in value && typeof (value as Record<string, unknown>)[name] === "function"
      )
    );
  },
});

export function createAgentSessionControlService(transport: {
  context(): AgentControlContext | Promise<AgentControlContext>;
  request(
    operation: AgentOperation & { readonly expectedRevision?: string },
    execution: AgentExecutionStamp,
    signal?: AbortSignal
  ): Promise<JsonValue>;
  subscribe(listener: (update: AgentSubmissionUpdate) => void): Disposable;
}): AgentSessionControlService {
  const request = (
    method: string,
    payload: JsonValue,
    execution: AgentExecutionStamp,
    signal?: AbortSignal
  ) =>
    transport.request(
      { domain: "session", method, payloadVersion: { major: 1, minor: 0 }, payload },
      parseAgentExecutionStamp(execution),
      signal
    );
  return Object.freeze({
    async context() {
      const value = await transport.context();
      return Object.freeze({
        ...parseAgentRuntimeIdentity(value),
        ...parseAgentSessionContext(value),
        revision: text(value.revision),
      });
    },
    async submit(input: AgentSubmissionInput, execution: AgentExecutionStamp) {
      return parseAgentSubmission(
        await request("submit", agentJson(parseAgentSubmissionInput(input)), execution)
      );
    },
    operate(
      operation: AgentOperation & { readonly expectedRevision?: string },
      execution: AgentExecutionStamp
    ) {
      return transport.request(
        {
          ...parseAgentOperation(operation),
          ...(operation.expectedRevision === undefined
            ? {}
            : { expectedRevision: text(operation.expectedRevision) }),
        },
        parseAgentExecutionStamp(execution)
      );
    },
    async cancel(targetRequestId: string, execution: AgentExecutionStamp) {
      return parseAgentCancellation(
        await request("cancel", { targetRequestId: text(targetRequestId) }, execution)
      );
    },
    async status(targetRequestId: string, execution: AgentExecutionStamp) {
      return parseAgentSubmissionUpdate(
        await request("submission-status", { targetRequestId: text(targetRequestId) }, execution)
      );
    },
    async wait(
      targetRequestId: string,
      execution: AgentExecutionStamp,
      options?: { readonly signal?: AbortSignal }
    ) {
      return parseAgentSubmissionUpdate(
        await request(
          "submission-wait",
          { targetRequestId: text(targetRequestId) },
          execution,
          options?.signal
        )
      );
    },
    subscribe(listener: (update: AgentSubmissionUpdate) => void) {
      return transport.subscribe(value => listener(parseAgentSubmissionUpdate(value)));
    },
  });
}
