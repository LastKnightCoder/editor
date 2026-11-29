/**
 * 「我的反馈」收件箱在渲染端的镜像：缓存与拉取在 Rust（app_feedback_inbox* 命令），
 * 这里保留最近一次拿到的快照，供「我的」Tab 红点、反馈行红点与列表共用；未读只记在本机。
 */

import { useEffect } from "react";
import { create } from "zustand";
import {
  readFeedbackInbox,
  syncFeedbackInbox,
  type AppFeedbackInboxSnapshot,
} from "../../../services/appFeedback";
import { postFeedbackNotices } from "./inboxNotifications";

export type InboxItem = AppFeedbackInboxSnapshot["items"][number];

interface InboxStore extends AppFeedbackInboxSnapshot {
  /** 收到本机缓存前为 false：此时未读数未知，红点不显示 */
  loaded: boolean;
}

export const useFeedbackInboxStore = create<InboxStore>(() => ({
  items: [],
  revision: -1,
  lastSyncedAt: null,
  loaded: false,
}));

export function applyInboxSnapshot(snapshot: AppFeedbackInboxSnapshot) {
  useFeedbackInboxStore.setState(current =>
    snapshot.revision < current.revision ? current : { ...snapshot, loaded: true }
  );
}

export const isNativeRuntime = () =>
  Boolean((globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);

/** 读不到本机缓存（非原生环境）时保持未加载 */
export function loadFeedbackInbox(): Promise<void> {
  if (!isNativeRuntime()) return Promise.resolve();
  return readFeedbackInbox()
    .then(applyInboxSnapshot)
    .catch(error => console.warn("[feedback] 读取反馈收件箱失败:", error));
}

let syncing: { reason: "foreground" | "open"; promise: Promise<void> } | null = null;

/** 所有同步入口共用在途请求与通知分发，具体间隔由 Rust 侧节流。 */
export function refreshFeedbackInbox(reason: "foreground" | "open" = "open"): Promise<void> {
  if (!isNativeRuntime()) return Promise.resolve();
  if (syncing) {
    const active = syncing;
    return reason === "open" && active.reason === "foreground"
      ? active.promise.then(() => refreshFeedbackInbox("open"))
      : active.promise;
  }
  const promise = syncFeedbackInbox(reason)
    .then(async result => {
      applyInboxSnapshot(result.snapshot);
      await postFeedbackNotices(result.notices);
    })
    .catch(error => console.warn("[feedback] 同步反馈收件箱失败:", error))
    .finally(() => {
      syncing = null;
    });
  syncing = { reason, promise };
  return promise;
}

const selectUnread = (state: InboxStore) =>
  state.loaded ? state.items.filter(item => item.unread).length : 0;

export function useFeedbackUnread(): number {
  useEffect(() => {
    void loadFeedbackInbox();
  }, []);
  return useFeedbackInboxStore(selectUnread);
}
