import { WorkerEntrypoint } from "cloudflare:workers";
import type {
  AdminActor,
  AppFeedbackListInput,
  AppFeedbackStaffReplyInput,
  AppFeedbackUpdate,
  FeedbackAdminApi,
} from "../contracts";
import { appFeedbackAdmin } from "./app-feedback";
import { adminResult, type Env } from "./platform";

/** 用户反馈的管理接口，只经统一管理后台的服务绑定可达；调用方已核验管理员身份。 */
export class AdminApi extends WorkerEntrypoint<Env> implements FeedbackAdminApi {
  listFeedback(_actor: AdminActor, input: AppFeedbackListInput) {
    return adminResult(() => appFeedbackAdmin.list(this.env, input ?? {}));
  }
  getFeedback(_actor: AdminActor, id: string) {
    return adminResult(() => appFeedbackAdmin.detail(this.env, String(id)));
  }
  updateFeedback(_actor: AdminActor, id: string, input: AppFeedbackUpdate) {
    return adminResult(() => appFeedbackAdmin.update(this.env, String(id), input));
  }
  replyFeedback(actor: AdminActor, id: string, input: AppFeedbackStaffReplyInput) {
    return adminResult(() => appFeedbackAdmin.reply(this.env, actor, String(id), input));
  }
  getAttachment(_actor: AdminActor, feedbackId: string, attachmentId: string) {
    return adminResult(() =>
      appFeedbackAdmin.attachment(this.env, String(feedbackId), String(attachmentId))
    );
  }
}
