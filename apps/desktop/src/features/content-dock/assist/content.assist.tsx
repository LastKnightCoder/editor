import { defineAssistView } from "@/app/assistViews";
import { ContentDock } from "../components/ContentDock";
import { contentDockTranslator } from "../i18n";
import { CONTENT_DOCK_ID } from "../openInDock";

export default defineAssistView({
  id: CONTENT_DOCK_ID,
  get label() {
    return contentDockTranslator.t("label");
  },
  component: ContentDock,
  // 卡片里再点开一张卡片也能叠一层；被盖住即卸载，正文已落库，回来按参数重建
  stackable: true,
});
