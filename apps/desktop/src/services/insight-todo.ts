import { insightAction } from "@/commands/insight-actions";
import type { InsightActionInputs, InsightNoteInput } from "@/types/insight-actions";
import { captureInsightScope, type InsightScope } from "./insight-scope";

export type DeferInsightNote = InsightNoteInput;
export type DeferInsightTodoInput = InsightActionInputs["defer"];
export const deferInsightToTodo = (
  input: DeferInsightTodoInput,
  scope: InsightScope = captureInsightScope()
) => insightAction("defer", input, scope);
export const undoDeferInsightTodo = (
  input: InsightActionInputs["undoDefer"],
  scope: InsightScope
) => insightAction("undoDefer", input, scope);
