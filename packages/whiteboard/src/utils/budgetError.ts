import { toast } from "@tau/ui";
import type Board from "../Board";
import { whiteboardRuntime } from "../i18n-runtime";
import { uiMessages } from "../ui-i18n";

interface BudgetErrorLike extends Error {
  metric?: string;
  reclaimable?: boolean;
}

const THROTTLE_MS = 2500;
let lastNotifiedAt = 0;

export function isWhiteboardBudgetErrorLike(error: unknown): error is BudgetErrorLike {
  if (!(error instanceof Error)) return false;
  if (error.name === "WhiteboardBudgetError") return true;
  return error.message.includes("超过预算");
}

export function formatWhiteboardBudgetError(board: Board, error: unknown): string | null {
  if (!isWhiteboardBudgetErrorLike(error)) return null;
  const t = whiteboardRuntime(board).get(uiMessages).t;
  if (error.reclaimable) return t("ui.budget.reclaimable");
  switch (error.metric) {
    case "elements":
      return t("ui.budget.elements");
    case "richTextRoots":
    case "richTextNodes":
      return t("ui.budget.richTextRoots");
    case "pages":
      return t("ui.budget.pages");
    case "documentBytes":
      return t("ui.budget.documentBytes");
    default:
      return t("ui.budget.generic");
  }
}

export function notifyWhiteboardBudgetError(board: Board, error: unknown): boolean {
  const message = formatWhiteboardBudgetError(board, error);
  if (!message) return false;
  const now = Date.now();
  if (now - lastNotifiedAt >= THROTTLE_MS) {
    lastNotifiedAt = now;
    toast.error(message);
  }
  return true;
}
