/**
 * 扩展对旧版 Tau 桌面端的兼容判断：
 * - 新版 Tau 在 ready 首包中宣告 `methods` 与 `capabilities`；
 * - 旧版 Tau（0.1.0 时代）不返回这两个字段，连接层自动折算为 `LEGACY_COMPANION_METHODS` 与空能力集；
 * - 运行时仍以 `isUnsupportedMethodError` 兜底识别「未知方法」，避免向用户弹出原始 RPC 报错。
 */
import { COMPANION_METHODS, type CompanionCapability } from "@tau/shared/browser-companion";
import type { ConnectionStatus } from "./messages";

/** 0.1.0 时代旧版 Tau 桌面端即支持的基础方法集 */
export const LEGACY_COMPANION_METHODS: readonly string[] = [
  COMPANION_METHODS.runStart,
  COMPANION_METHODS.runAbort,
  COMPANION_METHODS.runState,
  COMPANION_METHODS.runApprove,
  COMPANION_METHODS.runAnswer,
  COMPANION_METHODS.chatHistory,
  COMPANION_METHODS.chatSessions,
  COMPANION_METHODS.chatSession,
  COMPANION_METHODS.chatDelete,
  COMPANION_METHODS.chatOpen,
  COMPANION_METHODS.modelsList,
  COMPANION_METHODS.annotationsList,
  COMPANION_METHODS.annotationsSync,
  COMPANION_METHODS.noteSave,
  COMPANION_METHODS.noteOpen,
  COMPANION_METHODS.libraryPages,
  COMPANION_METHODS.librarySites,
  COMPANION_METHODS.libraryFeed,
  COMPANION_METHODS.libraryRename,
];

const UNSUPPORTED_METHOD_RE =
  /未知方法|unknown method|unsupported method|method not found|不支持的方法/i;

export function hostSupportsMethod(status: ConnectionStatus, method: string): boolean {
  if (status.state !== "ready") return false;
  if (!Array.isArray(status.methods)) return true;
  return status.methods.includes(method);
}

export function hostSupportsCapability(
  status: ConnectionStatus,
  capability: CompanionCapability
): boolean {
  if (status.state !== "ready") return false;
  if (!Array.isArray(status.capabilities)) return true;
  return status.capabilities.includes(capability);
}

export function isUnsupportedMethodError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return UNSUPPORTED_METHOD_RE.test(message);
}
