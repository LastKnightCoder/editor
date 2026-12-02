import type { AgentControlContext } from "@tau/plugins/agent";
import type { AgentProtocolErrorData } from "@tau/plugins/agent-protocol";
import type { AiSessionRow } from "@tau/ai/contracts";

export const piConversationKey = (
  databaseName: string | undefined,
  chatScope: string,
  chatId: string
): string =>
  `${databaseName ? `${databaseName.replace(/\.db$/, "")}\u0000` : ""}${chatScope.split(":")[0]}:${chatId}`;

export interface PiSessionContextChange {
  readonly sessionId: string;
  readonly context: AgentControlContext;
  readonly cwd: string;
  readonly sessionFile?: string;
  readonly conversationKey?: string;
  readonly previousConversationKey?: string;
  readonly chatScope?: string;
  readonly catalog?: AiSessionRow;
  readonly modelRef?: { readonly providerId: string; readonly modelId: string };
  readonly failure?: AgentProtocolErrorData;
}
