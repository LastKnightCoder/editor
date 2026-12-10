import { visit } from "unist-util-visit";
import {
  decodeEbookCfi,
  parseEbookCitationAttributes,
  parseEbookCitationLabel,
} from "@/utils/ebookCitation";

const EBOOK_CITATION_PATTERN = /:ebookref\[([^\]]+)\]\{([^}]+)\}/g;

const toOptionalInt = (value?: string) => {
  if (value === undefined || value === "") return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

type MdNode = {
  type: string;
  value?: string;
  data?: Record<string, unknown>;
  children?: MdNode[];
};
type MdParentNode = MdNode & { children: MdNode[] };

const remarkEbookCitation = () => {
  return (tree: MdNode) => {
    visit(tree, "text", (node: MdNode, index: number | null | undefined, parent?: MdParentNode) => {
      if (!parent || typeof index !== "number") return;

      const text = String(node.value || "");
      const matches = [...text.matchAll(EBOOK_CITATION_PATTERN)];
      if (matches.length === 0) return;

      const newNodes: MdNode[] = [];
      let lastIndex = 0;

      matches.forEach(match => {
        const [fullMatch, labelText, rawAttributes] = match;
        const matchStart = match.index || 0;
        const matchEnd = matchStart + fullMatch.length;

        if (matchStart > lastIndex) {
          newNodes.push({ type: "text", value: text.slice(lastIndex, matchStart) });
        }

        const baseCitation = parseEbookCitationLabel(labelText);
        const attributes = parseEbookCitationAttributes(rawAttributes);
        const bookId = toOptionalInt(attributes.bookId);
        const chapterIndex = toOptionalInt(attributes.chapterIndex);
        const cfi = attributes.cfi ? decodeEbookCfi(attributes.cfi) : "";

        if (!baseCitation || (!cfi && (chapterIndex === undefined || chapterIndex < 0))) {
          newNodes.push({ type: "text", value: fullMatch });
          lastIndex = matchEnd;
          return;
        }

        newNodes.push({
          type: "ebookCitationReference",
          data: {
            hName: "span",
            hProperties: {
              className: "ebook-citation",
              ...(bookId && bookId > 0 ? { "data-book-id": String(bookId) } : {}),
              ...(chapterIndex !== undefined && chapterIndex >= 0
                ? { "data-chapter-index": String(chapterIndex) }
                : {}),
              ...(cfi ? { "data-cfi": cfi } : {}),
              "data-chapter-title": baseCitation.chapterTitle || "",
              "data-preview-text": baseCitation.previewText || "",
              "data-label": baseCitation.label || labelText,
            },
          },
          children: [{ type: "text", value: baseCitation.label || labelText }],
        });

        lastIndex = matchEnd;
      });

      if (lastIndex < text.length) {
        newNodes.push({ type: "text", value: text.slice(lastIndex) });
      }

      parent.children.splice(index, 1, ...newNodes);
    });
  };
};

export default remarkEbookCitation;
