import type { Processor } from "unified";
import type {} from "remark-parse";
import { SKIP, visit } from "unist-util-visit";
import { parseVLCitationLabel } from "@/utils/vlCitation";

const VL_CITATION_PATTERN = /:vlref\[([^\]]+)\]\{([^}]+)\}/g;

const parseAttributes = (rawAttributes: string): Record<string, string> => {
  const attributes: Record<string, string> = {};
  rawAttributes
    .trim()
    .split(/\s+/)
    .forEach(item => {
      const [key, ...rest] = item.split("=");
      if (!key || rest.length === 0) return;
      attributes[key] = rest.join("=");
    });
  return attributes;
};

const toOptionalPositiveInt = (value?: string): number | undefined => {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const toOptionalNonNegativeInt = (value?: string): number | undefined => {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
};

type MdNode = {
  type: string;
  value?: string;
  data?: Record<string, unknown>;
  children?: MdNode[];
  position?: {
    start: { line: number; column: number; offset?: number };
    end: { line: number; column: number; offset?: number };
  };
};
type MdParentNode = MdNode & { children: MdNode[] };

/** 将 Notebook 对话里的 :vlref[标签｜摘要]{resourceId=...} 解析为行内可点击引用节点 */
const remarkVlCitation = function (this: Processor) {
  const data = this.data();
  const extensions = data.micromarkExtensions ?? (data.micromarkExtensions = []);
  const literalStarts = new Set<number>();
  extensions.push({
    text: {
      58: {
        name: "vlCitation",
        tokenize(effects, ok, nok) {
          const prefix = ":vlref[";
          let index = 0;
          let startOffset = 0;
          type State = (code: number | null) => State | undefined;
          const start: State = code => {
            if (code !== prefix.charCodeAt(index)) return nok(code);
            if (index === 0) {
              startOffset = effects.enter("codeText").start.offset;
              effects.enter("codeTextData");
            }
            effects.consume(code);
            index += 1;
            return index === prefix.length ? label : start;
          };
          const label: State = code => {
            if (code === null || code < 0 || code === 91) return nok(code);
            effects.consume(code);
            return code === 93 ? brace : label;
          };
          const brace: State = code => {
            if (code !== 123) return nok(code);
            effects.consume(code);
            return attributes;
          };
          const attributes: State = code => {
            if (code === null || code < 0) return nok(code);
            effects.consume(code);
            if (code === 125) {
              effects.exit("codeTextData");
              effects.exit("codeText");
              literalStarts.add(startOffset);
              return ok;
            }
            return attributes;
          };
          return start;
        },
      },
    },
  });
  return (tree: MdNode) => {
    const starts = new Set(literalStarts);
    literalStarts.clear();
    const literals = new WeakSet<MdNode>();
    // 引用先按字面片段解析，避开 GFM 的 URL 重写，再恢复为正文供引用转换。
    visit(tree, "inlineCode", (node: MdNode) => {
      if (starts.has(node.position?.start.offset ?? -1)) {
        node.type = "text";
        literals.add(node);
      }
    });
    visit(tree, (node: MdNode, index: number | null | undefined, parent?: MdParentNode) => {
      if (node.type === "link" || node.type === "linkReference") return SKIP;
      if (node.type !== "text" || !literals.has(node)) return;
      if (!parent || typeof index !== "number") return;

      const text = String(node.value || "");
      const matches = [...text.matchAll(VL_CITATION_PATTERN)];
      if (matches.length === 0) return;

      const newNodes: MdNode[] = [];
      let lastIndex = 0;

      matches.forEach(match => {
        const [fullMatch, labelText, rawAttributes] = match;
        const matchStart = match.index || 0;
        const matchEnd = matchStart + fullMatch.length;

        if (matchStart > lastIndex) {
          newNodes.push({
            type: "text",
            value: text.slice(lastIndex, matchStart),
          });
        }

        const parsed = parseVLCitationLabel(labelText);
        const attrs = parseAttributes(rawAttributes);
        const resourceId = toOptionalPositiveInt(attrs.resourceId);

        if (!parsed || !resourceId) {
          newNodes.push({ type: "text", value: fullMatch });
          lastIndex = matchEnd;
          return;
        }

        const startLine = toOptionalPositiveInt(attrs.startLine);
        const endLine = toOptionalPositiveInt(attrs.endLine);
        const startOffset = toOptionalNonNegativeInt(attrs.startOffset);
        const endOffset = toOptionalNonNegativeInt(attrs.endOffset);
        const timeMs = toOptionalNonNegativeInt(attrs.timeMs);
        const page = toOptionalPositiveInt(attrs.page);
        const annotationId = toOptionalPositiveInt(attrs.annotationId);

        newNodes.push({
          type: "vlCitationReference",
          data: {
            hName: "span",
            hProperties: {
              className: "vl-citation",
              "data-resource-id": String(resourceId),
              ...(attrs.databaseName ? { "data-database-name": attrs.databaseName } : {}),
              ...(toOptionalPositiveInt(attrs.projectId)
                ? { "data-project-id": attrs.projectId }
                : {}),
              ...(startLine !== undefined ? { "data-start-line": String(startLine) } : {}),
              ...(endLine !== undefined ? { "data-end-line": String(endLine) } : {}),
              ...(startOffset !== undefined ? { "data-start-offset": String(startOffset) } : {}),
              ...(endOffset !== undefined ? { "data-end-offset": String(endOffset) } : {}),
              ...(timeMs !== undefined ? { "data-time-ms": String(timeMs) } : {}),
              ...(page !== undefined ? { "data-page": String(page) } : {}),
              ...(annotationId !== undefined ? { "data-annotation-id": String(annotationId) } : {}),
              "data-preview-text": parsed.previewText,
              "data-label": parsed.label,
            },
          },
          children: [{ type: "text", value: parsed.label }],
        });

        lastIndex = matchEnd;
      });

      if (lastIndex < text.length) {
        newNodes.push({
          type: "text",
          value: text.slice(lastIndex),
        });
      }

      parent.children.splice(index, 1, ...newNodes);
    });
  };
};

export default remarkVlCitation;
