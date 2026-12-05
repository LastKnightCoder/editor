import { appMessages } from "@/app/i18n/messages";
/**
 * PDF 列表 page：key "pdfs" 与 navigation.ts 一致，真实注册接管侧边栏入口。
 * id = 侧栏标签树选中的标签路径（空 = 全部），切换经栈机原位更新参数，不堆历史；
 * 状态 / 来源筛选与搜索是页内状态，不进参数。
 */

import { createPageSchema, paramOptional, paramString } from "@/page/core/paramsSchema";
import { definePage } from "@/page/definePage";
import { PdfsView } from "../views/PdfsView";

const schema = createPageSchema({
  id: paramOptional(paramString()),
});

export default definePage({
  key: "pdfs",
  match: "single",
  label: appMessages.ref("nav.pdfs"),
  params: schema.schema,
  component: PdfsView,
});
