/**
 * Notebook 资料行内原文溯源引用（vl-citation）：
 * 悬停预览原文出处与摘要，单击直接跳回对应资料的精准位置。
 */

import { defineElement, defineExtension, type ElementRenderProps } from "@tau/editor";
import { vlCitationElementDefinition } from "../element-definitions";
import type { VLCitationElement } from "./types";
import { VLCitation } from "./components/VLCitation";

export type { VLCitationElement } from "./types";

const vlCitationExtension = defineExtension({
  id: "host.vl-citation",
  elements: [
    defineElement<VLCitationElement>({
      ...vlCitationElementDefinition,
      render: ({ attributes, element, children }: ElementRenderProps<VLCitationElement>) => (
        <VLCitation attributes={attributes} element={element}>
          {children}
        </VLCitation>
      ),
    }),
  ],
});

export default vlCitationExtension;
