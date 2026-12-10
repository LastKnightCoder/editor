/**
 * 电子书阅读 page：一本书一个实例（按 bookId 去重）。
 * annotation / chatId / chapter / cfi 为定位参数，消费后移除。
 */

import { appMessages } from "@/app/i18n/messages";
import {
  createPageSchema,
  paramNumber,
  paramOptional,
  paramString,
} from "@/page/core/paramsSchema";
import { definePage } from "@/page/definePage";
import { EbookDetailView } from "../views/EbookDetailView";

const schema = createPageSchema({
  bookId: paramNumber(),
  annotation: paramOptional(paramNumber()),
  chatId: paramOptional(paramString()),
  chapter: paramOptional(paramNumber()),
  cfi: paramOptional(paramString()),
});

export default definePage({
  key: "ebook-detail",
  match: "params",
  getId: params => `ebook-detail-${params.bookId}`,
  label: appMessages.ref("page.ebookDetail"),
  params: schema.schema,
  component: EbookDetailView,
});
