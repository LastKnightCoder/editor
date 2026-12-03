import { expect, it } from "vitest";
import { Node, type Descendant } from "slate";
import { clipNodes } from "../browserCompanionClip";
import { getMarkdown, importFromMarkdown } from "@/utils/markdown";

const images = (nodes: Descendant[]): string[] =>
  nodes.flatMap(node =>
    "children" in node
      ? [
          ...(node.type === "image" ? [String((node as unknown as { url: string }).url)] : []),
          ...images(node.children),
        ]
      : []
  );

it("离线地址仅替换对应图片，正文、代码、链接及带不同参数的图片不变，Markdown 往返保留本地引用", () => {
  const original = "https://images.test/a.png";
  const local = "~/.editor/resources/local.png";
  const markdown = `正文 ${original}\n\n[源图](${original})\n\n\`${original}\`\n\n![offline](${original})\n\n![remote](${original}?size=2)`;
  const nodes = clipNodes(markdown, { [original]: local });
  expect(images(nodes)).toEqual([local, `${original}?size=2`]);
  const serialized = getMarkdown(nodes);
  expect(Node.string(nodes[0])).toBe(`正文 ${original}`);
  expect(serialized).toContain(`[源图](${original})`);
  expect(serialized).toContain(`\`${original}\``);
  expect(images(importFromMarkdown(serialized))).toEqual([local, `${original}?size=2`]);
});
