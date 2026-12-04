import { describe, expect, it } from "vitest";
import { materialQuoteMarkdown } from "../material-markdown";
import { importFromMarkdown } from "@/utils/markdown";
import { normalizeLocalResourcePath } from "@tau/shared/resource-path";

describe("带图材料的 Markdown 解析契约", () => {
  it.each([
    "~/.editor/resources/a b.png",
    "~/.editor/resources/a)b.png",
    "https://example.test/a(b).png",
    "https://example.test/a)b.png",
    "C:\\Users\\reader\\figures\\a b.png",
    "~/.editor/resources/a<b>.png",
  ])("图片地址 %s 可往返为完整图片节点", imageUrl => {
    const title = "图 [1] \\ 说明";
    const content = importFromMarkdown(
      materialQuoteMarkdown({ imageUrl, title, quote: "", note: "", meta: "PDF" })
    );
    expect(content[0]).toMatchObject({
      type: "image",
      url: normalizeLocalResourcePath(imageUrl),
      alt: title,
    });
  });
});
