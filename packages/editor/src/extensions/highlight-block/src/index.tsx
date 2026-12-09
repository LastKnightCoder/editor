import "./augmentations";
import { Node } from "slate";
import { defineElement, defineExtension } from "@tau/editor/api";
import { editorT } from "../../../i18n-runtime";

import HighlightBlock from "./components/HighlightBlock";
import type { HighlightBlockElement } from "./types";

import blockPanelItems from "./block-panel-items";
import { highlightBlockBehaviors } from "./behaviors";
import { highlightBlockCommands, highlightBlockMenuItems } from "./utils/menu";
import { conversionCommands, conversionMenuFor } from "./conversion";

const highlightBlockExtension = defineExtension({
  id: "tau.highlight-block",
  elements: [
    defineElement<HighlightBlockElement>({
      type: "highlight-block",
      dataVersion: 1,
      kind: "block",
      render: HighlightBlock,
      drag: {
        self: true,
        children: true,
        preview: (element, editor) => {
          const text = Node.string(element).trim();
          const label = editorT(editor, "block.highlight");
          return text
            ? { label, text, variant: "callout", icon: "callout" }
            : { label, icon: "callout" };
        },
      },
      behaviors: highlightBlockBehaviors,
      copy: ({ fullySelected }) => (fullySelected ? "keep" : "unwrap"),
    }),
  ],
  blockPanel: blockPanelItems,
  commands: [...highlightBlockCommands, ...conversionCommands],
  menuFor: conversionMenuFor,
  menu: highlightBlockMenuItems,
});

export default highlightBlockExtension;

export type { HighlightBlockElement, Color } from "./types";
export { insertHighlightBlock } from "./operations";
