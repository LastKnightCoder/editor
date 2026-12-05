/**
 * PDF 阅读 page：一个文件一个实例（按 pdfId 去重）。
 * 左面板（目录 / 页面 / 标注 / 书签）+ 阅读区，对话由壳层 ChatDock 承载。
 * annotation = 打开后定位到某条标注（pdf_annotations.id，材料打开到原处用）。
 * chatId 与 page/charStart/charEnd 是一次性定位参数，消费后移除。
 */

import {
  createPageSchema,
  paramNumber,
  paramOptional,
  paramString,
} from "@/page/core/paramsSchema";
import { definePage } from "@/page/definePage";
import { PdfDetailView } from "../views/PdfDetailView";

const schema = createPageSchema({
  pdfId: paramNumber(),
  annotation: paramOptional(paramNumber()),
  chatId: paramOptional(paramString()),
  page: paramOptional(paramNumber()),
  charStart: paramOptional(paramNumber()),
  charEnd: paramOptional(paramNumber()),
});

export default definePage({
  key: "pdf-detail",
  match: "params",
  getId: params => `pdf-detail-${params.pdfId}`,
  label: "PDF",
  params: schema.schema,
  component: PdfDetailView,
});
