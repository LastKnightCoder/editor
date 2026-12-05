import type { EditorKit } from "@tau/editor";
import { Element, Text, type Descendant, type Editor } from "slate";

/** 补齐行内元素相邻文本落点，避免 Slate 逐个规范化插入引发全文脏路径变换。 */
export function createMarkdownContentPreparer(kit: EditorKit) {
  const elements = new Map(
    kit.extensions.flatMap(extension =>
      (extension.elements ?? []).map(spec => [spec.type, spec] as const)
    )
  );
  return (
    content: Descendant[],
    editor?: Editor,
    onPreparedPath?: (source: number[], prepared: number[]) => void
  ): Descendant[] => {
    const isInline = (node: Descendant | undefined) =>
      Element.isElement(node) &&
      elements.has(node.type) &&
      (editor ? editor.isInline(node) : elements.get(node.type)?.kind === "inline");
    const emptyText = (): Descendant => ({ type: "formatted", text: "" });
    const prepare = (node: Descendant, source: number[], path: number[]): Descendant => {
      onPreparedPath?.(source, path);
      if (!Element.isElement(node)) return node;
      const spec = elements.get(node.type);
      if (!spec || (editor ? editor.isVoid(node) : spec.isVoid)) return node;
      let children: Descendant[];
      if (
        node.children.length &&
        node.children.every(child => Text.isText(child) || isInline(child))
      ) {
        const padded: Descendant[] = [];
        for (const [index, child] of node.children.entries()) {
          if (isInline(child) && !Text.isText(padded.at(-1))) padded.push(emptyText());
          padded.push(prepare(child, [...source, index], [...path, padded.length]));
        }
        if (isInline(padded.at(-1))) padded.push(emptyText());
        children = padded;
      } else {
        children = node.children.map((child, index) =>
          prepare(child, [...source, index], [...path, index])
        );
      }
      return children.length === node.children.length &&
        children.every((child, index) => child === node.children[index])
        ? node
        : ({ ...node, children } as Descendant);
    };
    return content.map((node, index) => prepare(node, [index], [index]));
  };
}
