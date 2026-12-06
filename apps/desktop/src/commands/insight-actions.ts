import { insightActionText } from "@/services/insight-actions.i18n";
import { invoke } from "@/electron";
import { captureInsightScope, type InsightScope } from "@/services/insight-scope";
import type { InsightActionInputs, InsightActionResults } from "@/types/insight-actions";
import { ensureModule } from "./module-init";

export async function insightAction<K extends keyof InsightActionInputs>(
  kind: K,
  input: InsightActionInputs[K],
  scope: InsightScope = captureInsightScope()
): Promise<InsightActionResults[K]> {
  await ensureModule("topic-insights");
  scope.assertCurrent();
  try {
    return await invoke<InsightActionResults[K]>("knowledge-insights:action", {
      kind,
      input,
      scope: { databaseName: scope.databaseName, connectionId: scope.connectionId },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const codes = {
      DATABASE_CONNECTION_CHANGED: "requestExpired",
      INSIGHT_GONE: "insightGone",
      INSIGHT_INBOX_UNAVAILABLE: "inboxUnavailable",
      INSIGHT_DRAFT_CHANGED: "draftChanged",
      INVALID_INSIGHT_ACTION: "invalidAction",
    } as const;
    for (const [code, key] of Object.entries(codes))
      if (message.includes(code)) throw new Error(insightActionText(key));
    throw error;
  }
}
