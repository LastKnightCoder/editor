import "./augmentations";
import { Node } from "slate";
import { defineElement, defineExtension } from "@tau/editor/api";
import { editorT } from "../../../i18n-runtime";

import type { CalloutElement } from "./types";
import blockPanelItems from "./blockPanelItems";
import Callout from "./components/Callout.tsx";
import { calloutBehaviors } from "./behaviors";
import { calloutCommands, calloutMenuItems } from "./utils/menu";
import { conversionCommands, conversionMenuFor } from "./conversion";

const calloutExtension = defineExtension({
  id: "tau.callout",
  elements: [
    defineElement<CalloutElement>({
      type: "callout",
      dataVersion: 1,
      kind: "block",
      isEmpty: (element, context) => element.children.every(context.isEmpty),
      render: Callout,
      drag: {
        self: true,
        children: true,
        preview: (element, editor) => {
          const text = Node.string(element).trim();
          const typeLabel = editorT(editor, `callout.${element.calloutType}` as const);
          const label = element.title?.trim() || typeLabel;
          return text
            ? { label, text, variant: "callout", icon: "callout" }
            : { label, icon: "callout" };
        },
      },
      behaviors: calloutBehaviors,
      copy: ({ fullySelected }) => (fullySelected ? "keep" : "unwrap"),
    }),
  ],
  blockPanel: blockPanelItems,
  commands: [...calloutCommands, ...conversionCommands],
  menuFor: conversionMenuFor,
  menu: calloutMenuItems,
});

export default calloutExtension;

export type { CalloutElement, CalloutType } from "./types";
export { insertCallout } from "./operations";
