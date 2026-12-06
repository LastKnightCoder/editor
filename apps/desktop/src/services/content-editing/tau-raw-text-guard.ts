import { hasMarkdownSyntax } from "@tau/markdown";
import { EditEngineError } from "./edit-engine";

const ALLOWED_BLANK_PARAGRAPH_KEYS = new Set(["type", "collabId", "tauContract", "children"]);
const ALLOWED_BLANK_TEXT_KEYS = new Set(["type", "text"]);
const FENCE_OPEN = /^(\u0060{3,})(tau-[a-z-]+)(?: (.*))?$/;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const hasOnlyAllowedKeys = (record: Record<string, unknown>, allowed: ReadonlySet<string>) =>
  Object.entries(record).every(([key, value]) => value === undefined || allowed.has(key));

/** 仅当整篇文档为空或只剩无自定义属性的空段落时，允许全文替换为普通 Markdown。 */
export function isBlankTauDocument(content: readonly unknown[]): boolean {
  return content.every(node => {
    if (
      !isPlainRecord(node) ||
      node.type !== "paragraph" ||
      !hasOnlyAllowedKeys(node, ALLOWED_BLANK_PARAGRAPH_KEYS) ||
      !Array.isArray(node.children)
    )
      return false;
    return node.children.every(
      child =>
        isPlainRecord(child) &&
        child.type === "formatted" &&
        child.text === "" &&
        hasOnlyAllowedKeys(child, ALLOWED_BLANK_TEXT_KEYS)
    );
  });
}

interface TauTextEntry {
  parentType?: string;
  text: string;
}

function extractTauTextEntries(source: string): TauTextEntry[] {
  const lines = source.split("\n");
  const syntax = (index: number) => (lines[index] ?? "").replace(/\r$/, "");
  const entries: TauTextEntry[] = [];
  const stack: Array<string | undefined> = [];

  for (let index = 0; index < lines.length; index++) {
    const line = syntax(index);
    if (line.startsWith(":::tau ")) {
      let type: string | undefined;
      try {
        const parsed: unknown = JSON.parse(line.slice(7));
        if (isPlainRecord(parsed) && typeof parsed.type === "string") type = parsed.type;
      } catch {
        // 非法 JSON 会由解码器报错，这里仅做防御性跳过。
      }
      stack.push(type);
      continue;
    }
    if (line === ":::") {
      stack.pop();
      continue;
    }
    const opening = FENCE_OPEN.exec(line);
    if (!opening) continue;
    const fence = opening[1];
    const kind = opening[2];
    let closing = index + 1;
    while (closing < lines.length && syntax(closing).trimEnd() !== fence) closing++;
    if (closing === lines.length) break;
    if (kind === "tau-text" || kind === "tau-text-json") {
      const raw = lines.slice(index + 1, closing).join("\n");
      let text = raw;
      if (kind === "tau-text-json") {
        try {
          const decoded: unknown = JSON.parse(raw);
          if (typeof decoded === "string") text = decoded;
        } catch {
          // 保持原值，交由解码器处理。
        }
      }
      entries.push({ parentType: stack.at(-1), text });
    }
    index = closing;
  }

  return entries;
}

export function looksLikeUnparsedMarkdown(text: string): boolean {
  if (!text.trim()) return false;
  return hasMarkdownSyntax(text);
}

/** 拦截 Agent 在本次编辑中向 tau-text 写入未解析 Markdown 的误用，原文未改动的 tau-text 放行。 */
export function assertNoMarkdownInEditedTauText(beforeSource: string, afterSource: string): void {
  const existing = new Map<string, number>();
  for (const entry of extractTauTextEntries(beforeSource)) {
    const key = `${entry.parentType ?? ""}\0${entry.text}`;
    existing.set(key, (existing.get(key) ?? 0) + 1);
  }
  for (const entry of extractTauTextEntries(afterSource)) {
    const key = `${entry.parentType ?? ""}\0${entry.text}`;
    const remaining = existing.get(key) ?? 0;
    if (remaining > 0) {
      existing.set(key, remaining - 1);
      continue;
    }
    if (entry.parentType === "code-block") continue;
    if (looksLikeUnparsedMarkdown(entry.text)) {
      throw new EditEngineError(
        "RAW_TEXT_MARKDOWN_REJECTED",
        "tau-text 仅用于保留原始字面量，不会解析任何 Markdown。写入标题、列表或多段 Markdown 请使用 ```tau-md 围栏（放在顶层或块级容器内，不要包在 paragraph 里）；写入单段行内格式（如加粗、:styled-text[...]）请改用 ```tau-inline。",
        { parentType: entry.parentType }
      );
    }
  }
}
