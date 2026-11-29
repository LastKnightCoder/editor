/**
 * 反馈收件箱宿主（AppShell 挂载）：启动与回到前台时同步「我的反馈」——节流与
 * 「还有未结束的反馈才请求」都在 Rust 侧。开发者请求补充或告知已处理时发本地通知，
 * 点通知打开对应对话（动作经 ReminderHost 的队列路由）。
 */

import { useEffect } from "react";
import { useFeedbackI18n } from "./i18n";
import { isNativeRuntime, loadFeedbackInbox, refreshFeedbackInbox } from "./inboxStore";

export function FeedbackInboxHost() {
  useFeedbackI18n();
  useEffect(() => {
    if (!isNativeRuntime()) return;
    const sync = () => void refreshFeedbackInbox("foreground");
    void loadFeedbackInbox();
    const onVisible = () => {
      if (document.visibilityState === "visible") sync();
    };
    document.addEventListener("visibilitychange", onVisible);
    sync();
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return null;
}
