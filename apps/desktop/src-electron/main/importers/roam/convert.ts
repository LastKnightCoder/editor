import { importDocumentUrl, type ImportDiagnostic } from "@tau/content-import";
import { randomUUID } from "node:crypto";

export interface RoamBlock {
  string?: string;
  uid?: string;
  heading?: number;
  children?: RoamBlock[];
}
export interface RoamPage extends RoamBlock {
  title: string;
  "create-time"?: number;
  "edit-time"?: number;
  "create-email"?: string;
  "edit-email"?: string;
}
export interface RoamTarget {
  sourceId: string;
  text: string;
}
export interface RoamResolvers {
  page(title: string): RoamTarget | undefined;
  block(uid: string): RoamTarget | undefined;
}

export function validateRoamPage(value: Record<string, unknown>): RoamPage {
  if (typeof value.title !== "string" || !value.title.trim()) throw new Error("Roam 页面缺少标题");
  for (const key of ["create-time", "edit-time"])
    if (
      value[key] != null &&
      (typeof value[key] !== "number" ||
        !Number.isSafeInteger(value[key]) ||
        Math.abs(value[key]) > 8640000000000000)
    )
      throw new Error("无效的 Roam 来源时间");
  for (const key of ["create-email", "edit-email"])
    if (value[key] != null && (typeof value[key] !== "string" || value[key].length > 1024))
      throw new Error("无效的 Roam 来源作者");
  let count = 0;
  const stack = [{ value, depth: 0 }];
  while (stack.length) {
    const entry = stack.pop()!;
    if (++count > 100_000 || entry.depth > 64) throw new Error("Roam 单页块数量或层级超过预算");
    const block = entry.value;
    if (
      (block.string !== undefined && typeof block.string !== "string") ||
      (block.uid !== undefined && (typeof block.uid !== "string" || block.uid.length > 512))
    )
      throw new Error("无效的 Roam 块文字或身份");
    if (block.heading !== undefined && ![0, 1, 2, 3].includes(Number(block.heading)))
      throw new Error("无效的 Roam 标题层级");
    if (block.children !== undefined) {
      if (!Array.isArray(block.children)) throw new Error("无效的 Roam 子块集合");
      for (const child of block.children) {
        if (!child || typeof child !== "object" || Array.isArray(child))
          throw new Error("无效的 Roam 子块");
        stack.push({ value: child, depth: entry.depth + 1 });
      }
    }
  }
  return value as unknown as RoamPage;
}

function outsideCode(text: string, rewrite: (value: string) => string): string {
  let fence: string | undefined;
  const output: string[] = [],
    prose: string[] = [];
  const flush = () => {
    output.push(
      prose
        .join("")
        .split(/(`+[^`]*`+)/)
        .map((part, index) => (index % 2 ? part : rewrite(part)))
        .join("")
    );
    prose.length = 0;
  };
  for (const line of text.match(/[^\n]*(?:\n|$)/g) ?? []) {
    const match = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      output.push(line);
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length) fence = undefined;
    } else if (match) {
      flush();
      output.push(line);
      if (!line.slice(match[0].length).includes(match[1])) fence = match[1];
    } else prose.push(line);
  }
  flush();
  return output.join("");
}
const label = (value: string) => value.replace(/([\\`*_[\]<>])/g, "\\$1").replace(/\s+/g, " ");
const code = (value: string) => {
  let length = 3;
  for (const match of value.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  const fence = "`".repeat(length);
  return `${fence}\n${value}\n${fence}`;
};

export function convertRoamPage(
  page: RoamPage,
  sourceId: string,
  resolve: RoamResolvers,
  checkpoint: () => void
) {
  const tags = new Set<string>(),
    diagnostics: ImportDiagnostic[] = [],
    warnings = new Set<string>();
  const warn = (code: string, message: string) => {
    if (!warnings.has(code)) diagnostics.push({ sourceId, code, severity: "warning", message });
    warnings.add(code);
  };
  const link = (target: RoamTarget | undefined, text: string, original: string) =>
    target ? `[${label(text)}](${importDocumentUrl(target.sourceId)})` : original;
  const blockLink = (uid: string, alias?: string, original = `((${uid}))`) => {
    const target = resolve.block(uid);
    if (!target) {
      if (/^[A-Za-z0-9_-]{9,}$/.test(uid))
        warn("roam-unresolved", "部分块引用缺失或身份重复，已保留原记法");
      return original;
    }
    warn(
      "roam-block-reference",
      "块引用和嵌入已保留为带摘要的来源页面链接，原块正文保存在该页面中"
    );
    return link(target, alias ?? (target.text.slice(0, 256) || uid), original);
  };
  const text = (input: string) => {
    if (/^\s*\{\{(?:\[\[)?query(?:\]\])?\s*:/i.test(input)) {
      warn("roam-query", "Roam 动态查询已保留为原始代码，不会执行查询");
      return code(input);
    }
    // Roam permits a closing fence glued to the final code line.
    input = input.replace(/^(\s*```[^\n]*\n[\s\S]*?)([^\n`])```\s*$/m, "$1$2\n```");
    return outsideCode(input, value => {
      const nonce = `TAUROAM${randomUUID()}-`,
        replacements: string[] = [];
      let expanded = 0;
      const keep = (replacement: string, original: string) => {
        if (replacement === original) return original;
        if ((expanded += replacement.length) > 8 * 1024 * 1024)
          throw new Error("Roam 单块引用展开超过预算");
        return `${nonce}${replacements.push(replacement) - 1}END`;
      };
      value = value.replace(/\{\{(?:\[\[)?(TODO|DONE)(?:\]\])?\}\}/g, (_, state: string) =>
        state === "DONE" ? "[x]" : "[ ]"
      );
      value = value.replace(
        /\{\{(?:\[\[)?embed(?:-path)?(?:\]\])?\s*:\s*\(\(([^()]+)\)\)\s*\}\}/gi,
        (whole, uid: string) => keep(blockLink(uid, undefined, whole), whole)
      );
      value = value.replace(
        /\{\{(?:\[\[)?embed(?:\]\])?\s*:\s*\[\[([^\]]+)\]\]\s*\}\}/gi,
        (whole, title: string) => {
          warn("roam-page-embed", "页面嵌入已保留为来源页面链接");
          return keep(link(resolve.page(title), title, whole), whole);
        }
      );
      value = value.replace(
        /\[([^\]\n]+)\]\(\(\(([^()]+)\)\)\)/g,
        (whole, alias: string, uid: string) => keep(blockLink(uid, alias, whole), whole)
      );
      value = value.replace(/\(\(([^()\n]+)\)\)/g, (whole, uid: string) =>
        keep(blockLink(uid, undefined, whole), whole)
      );
      value = value.replace(/#\[\[([^\]]+)\]\]/g, (_, tag: string) => {
        tags.add(tag);
        return `#${label(tag)}`;
      });
      for (const match of value.matchAll(/(?:^|\s)#([^\s#.,;:!?()[\]{}"'`]+)/g))
        if (!/^\d+$/.test(match[1])) tags.add(match[1]);
      value = value.replace(/\[\[([^\]\n]+)\]\]/g, (whole, title: string) =>
        keep(link(resolve.page(title), title, whole), whole)
      );
      value = value.replace(
        /\{\{(?:\[\[)?(video|audio|pdf|iframe)(?:\]\])?\s*:\s*(https?:\/\/[^\s{}]+)\s*\}\}/gi,
        (whole, type: string, url: string) =>
          keep(`[${type}](${url.replace(/[()]/g, char => encodeURIComponent(char))})`, whole)
      );
      if (/\{\{/.test(value)) warn("roam-component", "未支持的 Roam 动态组件已保留原记法");
      return value
        .replace(/__(.+?)__/g, "*$1*")
        .replace(/\^\^(.+?)\^\^/g, ":highlight[$1]")
        .replace(
          new RegExp(`${nonce}(\\d+)END`, "g"),
          (_, index: string) => replacements[Number(index)]
        );
    });
  };
  const table = (block: RoamBlock): string => {
    const rows: string[][] = [];
    const walk = (item: RoamBlock, before: string[]) => {
      checkpoint();
      const cells = [
        ...before,
        text(item.string ?? "")
          .replace(/\|/g, "\\|")
          .replace(/\n/g, "<br>"),
      ];
      if (!item.children?.length) rows.push(cells);
      else
        for (const [index, child] of item.children.entries())
          walk(child, index ? cells.map(() => "") : cells);
    };
    for (const child of block.children ?? []) walk(child, []);
    if (!rows.length) return "";
    const width = rows.reduce((max, row) => Math.max(max, row.length), 1);
    for (const row of rows) while (row.length < width) row.push("");
    rows.splice(
      1,
      0,
      Array.from({ length: width }, () => "---")
    );
    return rows.map(row => `| ${row.join(" | ")} |`).join("\n");
  };
  const render = (blocks: readonly RoamBlock[], depth = 0): string => {
    const output: string[] = [];
    for (const block of blocks) {
      checkpoint();
      if (/^\s*\{\{(?:table|\[\[table\]\])\}\}\s*$/i.test(block.string ?? "")) {
        output.push(table(block));
        continue;
      }
      const value = text(block.string ?? ""),
        heading = block.heading ? `${"#".repeat(block.heading)} ` : "";
      if (value) {
        const task = /^\s*\[[ xX]\]\s/.test(value);
        const marker = task
          ? "* "
          : depth && !heading && !/^\s*(`{3,}|~{3,})/.test(value)
            ? "- "
            : heading;
        output.push(
          marker + value.replace(/\n/g, marker === "- " || marker === "* " ? "\n  " : "\n")
        );
      }
      if (block.children?.length) {
        const children = render(block.children, depth + 1);
        output.push(depth && !heading ? children.replace(/^/gm, "  ") : children);
      }
    }
    return output.filter(Boolean).join("\n\n");
  };
  const attributes: Record<string, string> = Object.create(null);
  let attributeBytes = 0;
  for (const block of page.children ?? []) {
    const match = block.string?.match(/^([^\n[\]{}:]{1,80})::\s*([^\n]+)$/);
    if (match && !block.children?.length) {
      attributeBytes += Buffer.byteLength(match[0]);
      if (attributeBytes <= 64 * 1024) attributes[match[1].trim()] = match[2];
      else warn("roam-attributes", "超出元信息预算的属性仅保留在原正文中");
    }
  }
  const markdown = render(page.children ?? []);
  if (markdown.length > 16 * 1024 * 1024) throw new Error("Roam 单页转换结果超过预算");
  return { markdown, tags: [...tags], diagnostics, attributes };
}
