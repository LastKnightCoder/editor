/**
 * 「我的反馈」收件箱在渲染端的镜像：主进程负责落盘与轮询，这里只保留最近一次拿到的快照，
 * 供侧栏角标与反馈窗口共用；未读只记在本机。
 */

import { useEffect } from "react";
import { create } from "zustand";
import { getFeedbackInbox, onFeedbackInboxChanged } from "@/commands/feedback";
import type { AppFeedbackInboxSnapshot } from "@/types/app-feedback";

export type InboxItem = AppFeedbackInboxSnapshot["items"][number];

interface InboxStore extends AppFeedbackInboxSnapshot {
  /** 收到主进程的首次快照前为 false：此时未读数未知，角标不显示 */
  loaded: boolean;
}

export const useFeedbackInboxStore = create<InboxStore>(() => ({
  items: [],
  revision: -1,
  lastSyncedAt: null,
  loaded: false,
}));

const applySnapshot = (snapshot: AppFeedbackInboxSnapshot) =>
  useFeedbackInboxStore.setState(current =>
    snapshot.revision < current.revision ? current : { ...snapshot, loaded: true }
  );

let initialLoad: Promise<void> | null = null;
/** 首次快照只取一次；失败后下次再调用会重试 */
export function loadFeedbackInbox(): Promise<void> {
  return (initialLoad ??= getFeedbackInbox()
    .then(applySnapshot)
    .catch(() => {
      initialLoad = null;
    }));
}

function useInboxSubscription() {
  useEffect(() => {
    void loadFeedbackInbox();
    return onFeedbackInboxChanged(applySnapshot);
  }, []);
}

/** 订阅主进程的收件箱变化，返回当前快照 */
export function useFeedbackInbox(): InboxStore {
  useInboxSubscription();
  return useFeedbackInboxStore();
}

const selectUnread = (state: InboxStore) =>
  state.loaded ? state.items.filter(item => item.unread).length : 0;

export function useFeedbackUnread(): number {
  useInboxSubscription();
  return useFeedbackInboxStore(selectUnread);
}
