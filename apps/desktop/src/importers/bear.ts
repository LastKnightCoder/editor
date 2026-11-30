import type { Descendant } from "slate";
import {
  importDocumentUrl,
  importResourceUrl,
  normalizeRelativePath,
  type ImportDiagnostic,
} from "@tau/content-import";
import { importFromMarkdown } from "@/utils/markdown";
import { obsidianDialect, collectInlineTags } from "@/utils/content-transfer/dialects";

// Code masking follows obsidianmd/obsidian-importer, MIT (see fixtures/upstream/LICENSE).
export function outsideBearCode(content: string, transform: (text: string) => string): string {
  const code: string[] = [],
    prefix = `TAUBEAR${crypto.randomUUID().replaceAll("-", "")}CODE`;
  const hide = (text: string) => `${prefix}${code.push(text) - 1}END`;
  let fence: string | undefined;
  const masked = content
    .split("\n")
    .map(line => {
      if (fence) {
        const closing = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/)?.[1];
        if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = undefined;
        return hide(line);
      }
      fence = line.match(/^ {0,3}(`{3,}(?!.*`)|~{3,})/)?.[1];
      return fence ? hide(line) : line;
    })
    .join("\n")
    .replace(/(?<!`)(`+)(?!`)(?:[^\n]|\n(?![ \t]*\n))*?(?<!`)\1(?!`)/g, hide);
  const restore = (text: string): string =>
    text.replace(new RegExp(`${prefix}(\\d+)END`, "g"), (_, index: string) =>
      restore(code[Number(index)])
    );
  return restore(transform(masked));
}

const normalized = (name: string) => name.normalize("NFC").toLocaleLowerCase("en");
export function uniqueBearNames(notes: readonly { path: string; title: string; id: string }[]) {
  const names = new Map<string, string | null>();
  for (const note of notes)
    for (const name of [note.title, note.id].filter(Boolean)) {
      const key = normalized(name);
      names.set(key, names.has(key) && names.get(key) !== note.path ? null : note.path);
    }
  return (name: string) => names.get(normalized(name)) ?? null;
}

export function convertBearMarkdown(
  markdown: string,
  path: string,
  title: string,
  files: readonly string[],
  resolve: (name: string) => string | null,
  resolveAsset?: (url: string) => string | undefined
) {
  const diagnostics: ImportDiagnostic[] = [],
    tags = new Set<string>();
  const dimensions = new Map<string, number>();
  const dir = path.split("/").slice(0, -1).join("/");
  const localAsset = (url: string): string | undefined => {
    if (/^[a-z][a-z0-9+.-]*:|^[\\/]/i.test(url)) return undefined;
    let decoded: string;
    try {
      decoded = decodeURIComponent(url);
    } catch {
      return undefined;
    }
    const mapped = resolveAsset?.(decoded);
    if (mapped) return mapped;
    const target = normalizeRelativePath(`${dir}/${decoded}`);
    return target && files.includes(target) ? target : undefined;
  };
  let transformed = outsideBearCode(markdown, outside => {
    const lines = outside.split("\n");
    if (lines[0]?.startsWith("# ") && ["", title.trim()].includes(lines[0].slice(2).trim()))
      lines.shift();
    let body = lines
      .map((line, index) =>
        index > 0 &&
        line.includes("|") &&
        /^[\s|:-]*-[\s|:-]*$/.test(lines[index + 1] ?? "") &&
        lines[index - 1].trim()
          ? `\n${line}`
          : line
      )
      .join("\n");
    body = body.replace(/(?<!\S)#([^#\n]+?)#(?=\s|$|[.,，。])/g, (whole, tag: string) => {
      tags.add(tag);
      return whole;
    });
    for (const tag of collectInlineTags(body.replace(/(?<!\S)#[^#\n]+?#(?=\s|$|[.,，。])/g, "")))
      if (!/^\d+$/.test(tag)) tags.add(tag);
    body = body.replace(
      /(?<![~\\])~([^~\s\n\\](?:[^~\n]*[^~\s\n\\])?)~(?!~)/g,
      (_, value: string) => `:underline[${value}]`
    );
    body = body.replace(
      /!\[([^\]]*)\]\(([^()\s]*)\)<!--\s*(\{[^}]*\})\s*-->/g,
      (whole, alt: string, url: string, json: string) => {
        try {
          const width: unknown = JSON.parse(json).width;
          if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return whole;
          dimensions.set(url, width);
          return `![${alt}](${url})`;
        } catch {
          return whole;
        }
      }
    );
    const result = obsidianDialect.transform(body, {
      path,
      files: [...files],
      resolveNote: resolve,
      resolveFile: name => localAsset(name) ?? null,
    });
    for (const message of result.notes)
      diagnostics.push({ sourceId: path, code: "bear-conversion", severity: "warning", message });
    for (const name of result.unresolvedLinks)
      diagnostics.push({
        sourceId: path,
        code: "bear-link",
        severity: "warning",
        message: `未找到 Bear 笔记：${name}`,
      });
    return result.markdown;
  });
  // Bear source IDs are resolved independently of filenames, which may be duplicated.
  transformed = outsideBearCode(transformed, text =>
    text.replace(/bear:\/\/x-callback-url\/open-note\?[^\s)]+/gi, url => {
      try {
        const id = new URL(url).searchParams.get("id");
        const target = id ? resolve(id) : null;
        if (target) return importDocumentUrl(target);
      } catch {
        /* Keep the original external link. */
      }
      diagnostics.push({
        sourceId: path,
        code: "bear-link",
        severity: "warning",
        message: `未找到 Bear 笔记：${url}`,
      });
      return url;
    })
  );
  const content = importFromMarkdown(transformed, ["yaml"]);
  const attachments: Descendant[] = [];
  const walk = (node: Descendant): Descendant[] => {
    if (node.type === "image" || node.type === "inline-image") {
      if (dimensions.has(node.url)) node.width = dimensions.get(node.url);
      const asset = localAsset(node.url);
      if (asset) node.url = importResourceUrl(asset);
    } else if (node.type === "link") {
      const asset = localAsset(node.url);
      if (asset && !/(^|\/)text\.(md|markdown)$/i.test(asset)) {
        const file = importFromMarkdown(
          `:::file-attachment{fileName="resource" filePath="${importResourceUrl(asset)}" isLocal=true}\n:::`
        );
        const setName = (entry: Descendant): void => {
          if (entry.type === "file-attachment") entry.fileName = asset.split("/").pop() || "file";
          if ("children" in entry) entry.children.forEach(setName);
        };
        file.forEach(setName);
        attachments.push(...file);
        return node.children;
      }
    }
    if ("children" in node) Object.assign(node, { children: node.children.flatMap(walk) });
    return [node];
  };
  const converted = content.flatMap(walk);
  converted.push(...attachments);
  return { content: converted, tags: [...tags], diagnostics };
}
