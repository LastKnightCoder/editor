/** Conservative source preflight, before Markdown token/AST allocation. Fenced code is literal. */
export function assertImportMarkdownBudget(markdown: string) {
  let units = 0,
    lines = 0,
    start = 0;
  let fence: { char: string; length: number } | undefined;
  const syntax = new Set([
    "*",
    "_",
    "[",
    "]",
    "<",
    ">",
    "|",
    ":",
    "`",
    "{",
    "}",
    "~",
    "^",
    "$",
    "#",
    "-",
    "+",
    "!",
    "\\",
  ]);
  while (start < markdown.length) {
    let end = markdown.indexOf("\n", start);
    if (end < 0) end = markdown.length;
    const line = markdown.slice(start, end),
      marker = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (
        marker &&
        marker[2][0] === fence.char &&
        marker[2].length >= fence.length &&
        !marker[3].trim()
      )
        fence = undefined;
    } else if (marker && !(marker[2][0] === "`" && marker[3].includes("`"))) {
      fence = { char: marker[2][0], length: marker[2].length };
    } else {
      if (++lines > 50000) throw new Error("Markdown 段落或结构超过处理预算，请拆分后导入");
      const prefix =
        /^[ \t]*(?:(?:>[ \t]*|[-+*][ \t]+|\d+[.)][ \t]+)[ \t]*)*/.exec(line)?.[0] ?? "";
      if (prefix.length > 256 || (prefix.match(/[>+*-]/g)?.length ?? 0) > 64)
        throw new Error("Markdown 嵌套超过处理预算，请拆分后导入");
      for (let index = 0; index < line.length; index++)
        if (syntax.has(line[index]) && ++units > 50000)
          throw new Error("Markdown 段落或结构超过处理预算，请拆分后导入");
    }
    start = end + 1;
  }
}
