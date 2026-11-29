import { FEEDBACK_NOTIFY_OWNER, notifyPost } from "../../reminders/native";
import type { AppFeedbackNotice } from "../../../services/appFeedback";
import { feedbackTranslator } from "./i18n";
import { feedbackExcerpt } from "./format";

export async function postFeedbackNotices(notices: AppFeedbackNotice[]) {
  for (const notice of notices) {
    if (notice.kind === "reply") continue;
    try {
      await notifyPost({
        key: notice.feedbackId,
        owner: FEEDBACK_NOTIFY_OWNER,
        channelName: feedbackTranslator.t("inbox.channelName"),
        title: feedbackTranslator.t(`notice.${notice.kind}.title`),
        body: [
          feedbackExcerpt(notice.message),
          feedbackTranslator.t(
            notice.kind === "waiting_user" ? "notice.clickReply" : "notice.clickView"
          ),
        ].join(" · "),
      });
    } catch (error) {
      console.warn("[feedback] 发送回复通知失败:", error);
    }
  }
}
