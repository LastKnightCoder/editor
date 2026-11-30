import { parse as parseYaml } from "yaml";

export function readFrontmatter(
  markdown: string,
  source?: string
): { tags: string[]; title?: string } {
  const match = markdown.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { tags: [] };
  try {
    const value: unknown = parseYaml(match[1]);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { tags: [] };
    const meta = value as Record<string, unknown>;
    const raw = meta.tags ?? meta.tag;
    const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,，\s]+/) : [];
    return {
      tags: [...new Set(list.map(tag => String(tag).trim().replace(/^#/, "")).filter(Boolean))],
      title: typeof meta.title === "string" ? meta.title.trim() || undefined : undefined,
    };
  } catch (error) {
    console.warn(
      "[transfer] frontmatter 解析失败",
      { source },
      error instanceof Error ? error.message.split("\n")[0] : String(error)
    );
    return { tags: [] };
  }
}
