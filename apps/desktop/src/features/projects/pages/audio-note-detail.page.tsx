import {
  createPageSchema,
  paramNumber,
  paramOptional,
  paramString,
} from "@/page/core/paramsSchema";
import { definePage } from "@/page/definePage";
import { appMessages } from "@/app/i18n/messages";
import { AudioNoteDetailView } from "../views/AudioNoteDetailView";

const schema = createPageSchema({
  id: paramNumber(),
  audioNoteItemId: paramOptional(paramNumber()),
  noteItemRequestId: paramOptional(paramString()),
  title: paramOptional(paramString()),
  at: paramOptional(paramString()),
  resumeMs: paramOptional(paramNumber()),
  resumeRequest: paramOptional(paramNumber()),
  chatId: paramOptional(paramString()),
});

export default definePage({
  key: "audio-note-detail",
  match: "params",
  getId: params => `audio-note-${params.id}`,
  label: appMessages.ref("page.audioNoteDetail"),
  params: schema.schema,
  component: AudioNoteDetailView,
});
