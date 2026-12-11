import {
  createPageSchema,
  paramNumber,
  paramOptional,
  paramString,
} from "@/page/core/paramsSchema";
import { definePage } from "@/page/definePage";
import { appMessages } from "@/app/i18n/messages";
import { VideoNoteDetailView } from "../views/VideoNoteDetailView";

const schema = createPageSchema({
  id: paramNumber(),
  videoNoteItemId: paramOptional(paramNumber()),
  noteItemRequestId: paramOptional(paramString()),
  title: paramOptional(paramString()),
  at: paramOptional(paramString()),
  resumeMs: paramOptional(paramNumber()),
  resumeRequest: paramOptional(paramNumber()),
  chatId: paramOptional(paramString()),
});

export default definePage({
  key: "video-note-detail",
  match: "params",
  getId: params => `video-note-${params.id}`,
  label: appMessages.ref("page.videoNoteDetail"),
  params: schema.schema,
  component: VideoNoteDetailView,
});
