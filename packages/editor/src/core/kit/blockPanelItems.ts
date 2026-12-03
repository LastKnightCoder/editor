import type { Editor } from "slate";
import type { EditorExtension } from "../api/extension";
import type { IBlockPanelListItem } from "../types";
import { allowsParagraphBlockInsertion } from "../utils/insertElement";

export function getAvailableBlockPanelItems(
  editor: Editor,
  extension: Pick<EditorExtension, "elements" | "blockPanel">
): IBlockPanelListItem[] {
  if (!extension.blockPanel) return [];
  const allowBlocks = allowsParagraphBlockInsertion(editor);
  const defaultBlock = Boolean(
    extension.elements?.length && extension.elements.every(spec => spec.kind === "block")
  );
  const items =
    typeof extension.blockPanel === "function"
      ? extension.blockPanel(editor)
      : extension.blockPanel;
  function collect(
    items: readonly IBlockPanelListItem[],
    inherited: boolean
  ): IBlockPanelListItem[] {
    return items.flatMap(item => {
      const requiresBlockInsertion = item.requiresBlockInsertion ?? inherited;
      const children = item.children ? collect(item.children, requiresBlockInsertion) : undefined;
      const onClick = requiresBlockInsertion && !allowBlocks ? undefined : item.onClick;
      if (!onClick && !children?.length && requiresBlockInsertion && !allowBlocks) return [];
      return [
        {
          ...item,
          get title() {
            return item.title;
          },
          get description() {
            return item.description;
          },
          requiresBlockInsertion,
          onClick,
          children,
        },
      ];
    });
  }
  return collect(items, defaultBlock);
}
