/** Bound JSON container/field expansion before JSON.parse allocates attacker-controlled object graphs. */
export function assertImportJsonBudget(text: string, maxDepth = 128, maxFields = 250000) {
  let quoted = false,
    escaped = false,
    depth = 0,
    fields = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{" || char === "[") {
      if (++depth > maxDepth) throw new Error("JSON 嵌套超过处理预算");
      fields++;
    } else if (char === "}" || char === "]") depth--;
    else if (char === "," || char === ":") fields++;
    if (fields > maxFields) throw new Error("JSON 字段展开超过处理预算");
  }
}
