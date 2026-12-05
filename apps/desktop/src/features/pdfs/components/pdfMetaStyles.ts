/** PDF 阅读状态圆点与标签胶囊色调（列表行与阅读页状态浮层共用） */

import type { PdfReadingStatus } from "@/types";
import { coverTone } from "../model";

export const STATUS_DOT: Record<PdfReadingStatus, string> = {
  unread: "border-ink-3 border-[1.5px]",
  reading: "bg-accent",
  done: "bg-ok",
  archived: "bg-ink-3",
};

const TAG_TONE = {
  1: "bg-tag-1-soft text-tag-1",
  2: "bg-tag-2-soft text-tag-2",
  3: "bg-tag-3-soft text-tag-3",
  4: "bg-tag-4-soft text-tag-4",
  5: "bg-tag-5-soft text-tag-5",
} as const;

/** 标签色按顶层段派生：同一棵子树同色 */
export const tagTone = (tag: string) => {
  const root = tag.split("/")[0] ?? tag;
  let hash = 0;
  for (const char of root) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return TAG_TONE[coverTone(hash)];
};
