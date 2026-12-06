/**
 * 音视频笔记一级库 page：key "media-notes" 与 navigation.ts 一致。
 * id = 侧栏标签树选中的标签路径（空 = 全部），切换经栈机原位更新参数，不堆历史。
 */

import { appMessages } from "@/app/i18n/messages";
import { createPageSchema, paramOptional, paramString } from "@/page/core/paramsSchema";
import { definePage } from "@/page/definePage";
import { MediaNotesView } from "../views/MediaNotesView";

const schema = createPageSchema({
  id: paramOptional(paramString()),
});

export default definePage({
  key: "media-notes",
  match: "single",
  label: appMessages.ref("nav.media-notes"),
  params: schema.schema,
  component: MediaNotesView,
});
