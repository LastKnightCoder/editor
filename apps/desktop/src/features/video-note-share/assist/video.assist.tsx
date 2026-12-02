import { defineAssistView } from "@/app/assistViews";
import { VideoDock } from "../components/VideoDock";
import { videoNoteShareTranslator } from "../i18n";
import { VIDEO_DOCK_ID } from "../videoDock";

export default defineAssistView({
  id: VIDEO_DOCK_ID,
  get label() {
    return videoNoteShareTranslator.t("dock.label");
  },
  component: VideoDock,
});
