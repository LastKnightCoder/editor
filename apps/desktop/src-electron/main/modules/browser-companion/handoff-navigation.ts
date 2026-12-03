import { randomUUID } from "node:crypto";
import type { CompanionHandoffTarget, PendingCompanionHandoff } from "@/types/browser-companion";
import { getMainWindows, showOrCreateMainWindow } from "../../windows/main-window";

/** 导航在渲染宿主确认后移除，窗口加载或重载不会丢掉已经提交的交接。 */
export class HandoffNavigationQueue {
  private readonly requests = new Map<string, PendingCompanionHandoff>();

  enqueue(target: CompanionHandoffTarget): PendingCompanionHandoff {
    const request = { id: randomUUID(), target };
    this.requests.set(request.id, request);
    return request;
  }

  pending(): PendingCompanionHandoff[] {
    return [...this.requests.values()];
  }

  acknowledge(id: string): void {
    this.requests.delete(id);
  }
}

export const handoffNavigation = new HandoffNavigationQueue();

export function enqueueHandoff(target: CompanionHandoffTarget): void {
  handoffNavigation.enqueue(target);
  try {
    showOrCreateMainWindow();
    const [win] = getMainWindows();
    win?.webContents.send("browser-companion:handoff-pending");
  } catch (error) {
    console.warn("[browser-companion] 导航等待主窗口重新就绪", error);
  }
}
