import { useTouchInteraction, type ElementRenderProps } from "@tau/editor/api";
import type { ColumnsElement } from "../types";

export default function Columns({ attributes, children }: ElementRenderProps<ColumnsElement>) {
  const touch = useTouchInteraction();
  return (
    <div
      {...attributes}
      className="ed-columns"
      data-columns=""
      data-touch={touch ? "true" : undefined}
    >
      {children}
    </div>
  );
}
