import { defineElement, defineExtension, type ElementRenderProps } from "@tau/editor";
import { useCollaboration } from "@tau/editor-collab";
import { toast } from "@tau/ui";
import { ebookRefElementDefinition } from "../element-definitions";
import { navigateEbookReference } from "@/services/ebook-reference";
import { pdfText } from "@/features/pdfs/i18n";
import type { EbookReferenceElement } from "./types";

function EbookReference({
  attributes,
  element,
  children,
}: ElementRenderProps<EbookReferenceElement>) {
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
          void navigateEbookReference(element).catch(() => toast.error(pdfText("link.openFailed")));
        }}
      >
        {element.label || `EPUB · Ch.${element.chapterIndex + 1}`}
      </button>
      {children}
    </span>
  );
}

export default defineExtension({
  id: "host.ebook-ref",
  elements: [
    defineElement<EbookReferenceElement>({ ...ebookRefElementDefinition, render: EbookReference }),
  ],
});
