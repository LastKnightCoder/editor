import loadable from "@loadable/component";

import { defineElement, defineExtension, type ElementRenderProps } from "@tau/editor/api";
import { editorT } from "../../../../../i18n-runtime";

import type { MermaidElement } from "../../types/mermaid";
import blockPanelItems from "./block-panel-items";

const MermaidChart = loadable(() => import("./components/MermaidChart.tsx"));

const mermaidExtension = defineExtension({
  id: "tau.mermaid",
  elements: [
    defineElement<MermaidElement>({
      type: "mermaid",
      dataVersion: 1,
      collaboration: { textFields: ["chart"] },
      kind: "block",
      drag: {
        self: true,
        children: true,
        preview: (element, editor) => {
          const chart = element.chart?.trim();
          const label = editorT(editor, "block.mermaid");
          return chart
            ? { label, text: chart, variant: "code", icon: "diagram" }
            : { label, icon: "diagram" };
        },
      },
      isVoid: true,
      isEmpty: element => element.chart === "",
      render: ({ attributes, element, children }: ElementRenderProps<MermaidElement>) => (
        <MermaidChart element={element} attributes={attributes}>
          {children}
        </MermaidChart>
      ),
    }),
  ],
  blockPanel: blockPanelItems,
});

export default mermaidExtension;
