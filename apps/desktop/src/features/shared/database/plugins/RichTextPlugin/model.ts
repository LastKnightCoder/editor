import { defineFieldModel } from "@tau/database/model";
import type { CellValue } from "@tau/database/model";
import type { RichTextPluginValue } from "./types";

const itemsOf = (value: CellValue): RichTextPluginValue =>
  Array.isArray(value) ? (value as RichTextPluginValue) : [];

/** 富文本字段的纯数据部分：标题文本与正文引用（与 shared 收集口径一致） */
export const richTextFieldModel = defineFieldModel({
  type: "rich-text",
  toText: value =>
    itemsOf(value)
      .map(item => item?.title ?? "")
      .filter(Boolean)
      .join("、"),
  contentRefPaths: [["value", "*", "contentId"]],
});
