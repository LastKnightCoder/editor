import { assertMarkupBudget } from "./markup-budget";
import type { ImportItem, ImportSource, ImportScanContext } from "@tau/content-import";
import { createMarkdownContent } from "@/utils/web-clipper/markdown-converter";

export function htmlBody(html: string) {
  assertMarkupBudget(html);
  const document = new DOMParser().parseFromString(html, "text/html");
  const title = document.title.trim();
  document
    .querySelectorAll("script,style,iframe,object,embed,base,meta,link")
    .forEach(element => element.remove());
  for (const element of document.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      if (
        /^on/i.test(attribute.name) ||
        (/^(href|src)$/i.test(attribute.name) &&
          /^\s*(javascript|vbscript):/i.test(attribute.value))
      )
        element.removeAttribute(attribute.name);
    }
  }
  return {
    title,
    markdown: createMarkdownContent(document.body.innerHTML, undefined, {
      throwOnError: true,
      keepLeadingHeading: true,
    }),
  };
}

export async function* scanPlain(
  source: ImportSource,
  context: ImportScanContext,
  format: "text" | "html"
): AsyncIterable<ImportItem> {
  let done = 0;
  for await (const file of source.files(context.signal)) {
    if (!(format === "text" ? /\.txt$/i : /\.html?$/i).test(file.path)) continue;
    try {
      const text = await source.readText(file.path, context.signal);
      if (format === "text") {
        let paragraphs = 1;
        for (let index = 0; index < text.length; index++)
          if (text.charCodeAt(index) === 10 && ++paragraphs > 100_000)
            throw new Error("TXT 段落数量超过十万项预算，请拆分后导入");
      }
      const name =
        file.path
          .split("/")
          .pop()
          ?.replace(/\.[^.]+$/, "") || "未命名";
      const converted = format === "html" ? htmlBody(text) : undefined;
      yield {
        kind: "document",
        sourceId: file.path,
        title: converted?.title || name,
        folder: file.path.split("/").slice(0, -1),
        body: converted
          ? { markdown: converted.markdown }
          : {
              nodes: text
                .replace(/^\uFEFF/, "")
                .split(/\r?\n/)
                .map(line => ({
                  type: "paragraph",
                  children: [{ type: "formatted", text: line }],
                })),
            },
      };
    } catch (error) {
      context.signal.throwIfAborted();
      yield {
        kind: "diagnostic",
        sourceId: file.path,
        code: "document-read",
        severity: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    context.progress(++done);
  }
}
