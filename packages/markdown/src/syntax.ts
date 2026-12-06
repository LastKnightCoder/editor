import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough/parseOnly";
import remarkMath from "remark-math";
import remarkDirective from "remark-directive";
import remarkFrontmatter from "remark-frontmatter";

export const createMarkdownParser = () =>
  unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkCjkFriendly)
    .use(remarkCjkFriendlyGfmStrikethrough)
    .use(remarkMath)
    .use(remarkDirective)
    .use(remarkFrontmatter, ["yaml"]);

interface SyntaxNode {
  type: string;
  name?: string;
  lang?: string | null;
  children?: SyntaxNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** 使用与导入相同的语法树识别格式，保留转义字符和软换行的字面量语义。 */
export function hasMarkdownSyntax(source: string): boolean {
  const root = createMarkdownParser().parse(source);
  const formatted = (node: SyntaxNode): boolean =>
    !["root", "paragraph", "text"].includes(node.type) || !!node.children?.some(formatted);
  return root.children.length > 1 || formatted(root);
}

/** 代码示例按字面量处理，保留 Tau 围栏和指令不能作为普通 Markdown 再次导入。 */
export function hasTauMarkdownSyntax(source: string): boolean {
  const reserved = /^tau(?:$|-)/;
  const visit = (node: SyntaxNode): boolean => {
    if (node.type === "code") return reserved.test(node.lang ?? "");
    if (node.type === "inlineCode") return false;
    if (node.type.endsWith("Directive") && reserved.test(node.name ?? "")) return true;
    if (node.type === "text" || node.type === "html") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const raw = start === undefined || end === undefined ? "" : source.slice(start, end);
      if (
        (node.type === "html" && /<!--\s*tau-markdown\b/.test(raw)) ||
        /(?:^|\n)[ \t]*(?:<!--\s*tau-markdown\b|:{3,}tau(?=$|[^\w-]|-))/.test(raw)
      )
        return true;
    }
    return !!node.children?.some(visit);
  };
  return visit(createMarkdownParser().parse(source));
}
