import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain } from "electron";
import {
  prepareDurableDocuments,
  preserveDurableDocuments,
  type DocumentDrainScope,
} from "./durable-document-lifecycle";
import type { DocumentExitDecision, DocumentExitRequest } from "../../../src/shared/document-exit";

type ExitScope = Omit<DocumentDrainScope, "reason" | "signal"> & {
  reason: DocumentExitRequest["reason"];
};
const SAVE_TIMEOUT_MS = 15_000;
type ExitWindow = Pick<BrowserWindow, "id" | "isDestroyed" | "destroy" | "show" | "focus"> & {
  webContents: Pick<BrowserWindow["webContents"], "isDestroyed" | "send">;
  once(event: "closed", listener: () => void): unknown;
  removeListener(event: "closed", listener: () => void): unknown;
};
const closingWindows = new WeakSet<ExitWindow>();
const requests = new Map<
  string,
  { window: ExitWindow; reason: ExitScope["reason"]; resolve(decision: DocumentExitDecision): void }
>();
let registered = false;

class ExitCancelled extends Error {
  constructor() {
    super("关闭已取消");
  }
}

export function registerDocumentExitIpc(): void {
  if (registered) return;
  registered = true;
  ipcMain.handle("documents:exit-decision", (event, requestId: unknown, decision: unknown) => {
    if (
      typeof requestId !== "string" ||
      (decision !== "retry" && decision !== "force" && decision !== "cancel")
    )
      throw new Error("关闭确认参数无效");
    const pending = requests.get(requestId);
    if (!pending || pending.window.webContents !== event.sender) throw new Error("关闭确认已失效");
    pending.resolve(decision);
  });
}

function ask(window: ExitWindow, scope: ExitScope, failure: unknown) {
  for (const pending of requests.values()) if (pending.window === window) pending.resolve("cancel");
  return new Promise<DocumentExitDecision>((resolve, reject) => {
    const requestId = randomUUID();
    const onClosed = () => finish("force");
    const finish = (decision: DocumentExitDecision) => {
      if (!requests.delete(requestId)) return;
      window.removeListener("closed", onClosed);
      resolve(decision);
    };
    requests.set(requestId, { window, reason: scope.reason, resolve: finish });
    window.once("closed", onClosed);
    try {
      window.webContents.send("documents:exit-blocked", {
        requestId,
        reason: scope.reason,
        error: failure instanceof Error ? failure.message : String(failure),
      } satisfies DocumentExitRequest);
      window.show();
      window.focus();
    } catch (error) {
      requests.delete(requestId);
      window.removeListener("closed", onClosed);
      reject(error);
    }
  });
}

/** 渲染进程失去响应时，再次关窗/退出仍能完成用户已经发起的关闭。 */
export function forcePendingDocumentExit(windowId?: number): void {
  for (const pending of requests.values())
    if (windowId === undefined ? pending.reason === "quit" : pending.window.id === windowId)
      pending.resolve("force");
}

export async function prepareDocumentExit(
  scope: ExitScope,
  allowForce = true
): Promise<"saved" | "forced"> {
  for (;;) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("等待内容保存超时")),
      SAVE_TIMEOUT_MS
    );
    try {
      const drain = await prepareDurableDocuments({ ...scope, signal: controller.signal });
      drain.commit();
      return "saved";
    } catch (error) {
      clearTimeout(timer);
      controller.abort(error);
      if (!allowForce) throw error;
      console.warn("[document-exit] 保存未完成，等待关闭决定", error);
      const windows = BrowserWindow.getAllWindows().filter(
        window => !window.isDestroyed() && !window.webContents.isDestroyed()
      );
      const window =
        scope.windowId === undefined
          ? (windows.find(window => window.isFocused()) ??
            windows.find(window => window.isVisible()))
          : windows.find(window => window.id === scope.windowId);
      let decision: DocumentExitDecision = "force";
      if (window) {
        try {
          decision = await ask(window, scope, error);
        } catch (promptError) {
          console.error("[document-exit] 关闭确认窗口不可达，保全恢复材料后退出", promptError);
        }
      }
      if (decision === "cancel") throw new ExitCancelled();
      if (decision === "retry") continue;
      preserveDurableDocuments(scope);
      return "forced";
    } finally {
      clearTimeout(timer);
    }
  }
}

export function requestDocumentWindowClose(window: ExitWindow): void {
  if (closingWindows.has(window)) {
    forcePendingDocumentExit(window.id);
    return;
  }
  closingWindows.add(window);
  void prepareDocumentExit({ windowId: window.id, reason: "window-close" })
    .then(() => {
      if (!window.isDestroyed()) window.destroy();
    })
    .catch(error => {
      if (!(error instanceof ExitCancelled)) console.error("[document-exit] 关闭窗口失败", error);
    })
    .finally(() => closingWindows.delete(window));
}
