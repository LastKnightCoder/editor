import { defineElement, defineExtension, type ElementRenderProps } from "@tau/editor";
import { useCollaboration } from "@tau/editor-collab";
import { toast } from "@tau/ui";
import { pdfRefElementDefinition } from "../element-definitions";
import { navigatePdfReference } from "@/services/pdf-reference";
import { pdfText } from "@/features/pdfs/i18n";
import type { PdfReferenceElement } from "./types";

function PdfReference({ attributes, element, children }: ElementRenderProps<PdfReferenceElement>) {
  const collaboration = useCollaboration();
  const remote = collaboration && collaboration.mode !== "local" && collaboration.role !== "owner";
  return (
    <span {...attributes}>
      <button
        type="button"
        contentEditable={false}
        className="text-accent-text cursor-pointer underline decoration-dotted underline-offset-2"
        onMouseDown={event => event.preventDefault()}
        onClick={event => {
          event.stopPropagation();
          if (remote) return toast.info(pdfText("link.openFailed"));
          void navigatePdfReference(element).catch(() => toast.error(pdfText("link.openFailed")));
        }}
      >
        {element.label || `PDF · P${element.pageNumber}`}
      </button>
      {children}
    </span>
  );
}

export default defineExtension({
  id: "host.pdf-ref",
  elements: [
    defineElement<PdfReferenceElement>({ ...pdfRefElementDefinition, render: PdfReference }),
  ],
});
