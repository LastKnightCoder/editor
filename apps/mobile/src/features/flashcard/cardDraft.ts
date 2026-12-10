// 建卡侧的轻量工具：id 生成与纯文本 ↔ Slate 段落兜底转换（用于旧卡 answer/explanation 升级到富文本）。

import type { Descendant } from "slate";

export const genId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2, 10);

export function textToDescendants(text: string): Descendant[] {
  const lines = text ? text.split("\n") : [""];
  return lines.map(line => ({
    type: "paragraph",
    children: [{ type: "formatted", text: line }],
  })) as Descendant[];
}
