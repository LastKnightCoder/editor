import { Text, type Descendant } from "slate";

/** 代码正文存于属性，容器边界保留换行以免相邻行或单元格被拼成一个词。 */
export function markdownNodeText(node: Descendant): string {
  if (Text.isText(node)) return node.text;
  if ((node.type === "code-block" || node.type === "code-step") && typeof node.code === "string")
    return node.code;
  const separator =
    node.type === "table-row"
      ? "\t"
      : [
            "table",
            "blockquote",
            "bulleted-list",
            "numbered-list",
            "check-list",
            "code-block",
          ].includes(node.type)
        ? "\n"
        : "";
  return node.children.map(markdownNodeText).join(separator);
}
