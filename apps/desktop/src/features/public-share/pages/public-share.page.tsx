import { appMessages } from "@/app/i18n/messages";
/**
 * 公开分享页 page 定义：key "public-share" 与 navigation.ts 一致，全局一份。
 */

import { definePage } from "@/page/definePage";
import { PublicShareView } from "../views/PublicShareView";

export default definePage({
  key: "public-share",
  match: "single",
  label: appMessages.ref("nav.public-share"),
  params: {},
  component: PublicShareView,
});
