import { appTranslator } from "@/app/i18n/messages";
import { defineAssistView } from "@/app/assistViews";
import { WebDock } from "../components/WebDock";

export default defineAssistView({
  id: "web",
  get label() {
    return appTranslator.t("assist.webLabel");
  },
  component: WebDock,
  // 被盖住的网页保留页内状态；每个网页占一个渲染进程，超出数量或闲置太久的先收回，回来时重新加载
  keepCovered: { live: 3, idleMs: 30 * 60_000 },
});
