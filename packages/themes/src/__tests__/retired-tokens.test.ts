import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 已退役的 token 不许回流：
 * - bg-group：夹在 page 与 surface 之间读不出层级；
 * - bg-sunken：沉在 page 之下，浅色发闷、深色近黑且与 bg-track/bg-hover 语义重叠。
 * 替代口径——hover/柔和占位用 bg-hover，静态容器用 bg-surface + line-1 描边，轨道用 bg-track，分隔线用 line-1。
 */
const RETIRED =
  /\bbg-group\b|--tau-bg-group|--color-group\b|\bbg-sunken\b|--tau-bg-sunken|--color-sunken\b|--ed-bg-sunken/;
const ROOTS = [
  "..",
  "../../../ui/src",
  "../../../../apps/desktop/src",
  "../../../editor/src",
  "../../../database/src",
  "../../../shared/src",
  "../../../chat-ui/src",
].map(p => resolve(import.meta.dirname, p));
const EXT = /\.(tsx?|css)$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (EXT.test(name)) out.push(full);
  }
  return out;
}

describe("退役 token 不回流", () => {
  it("源码中不再出现已退役 token（bg-group / bg-sunken）", () => {
    const files = ROOTS.flatMap(root => walk(root));
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap(file =>
      readFileSync(file, "utf-8")
        .split("\n")
        .map((line, i) => (RETIRED.test(line) ? `${file}:${i + 1}` : null))
        .filter((s): s is string => s !== null)
    );
    expect(hits, `发现已退役 token：\n${hits.join("\n")}`).toEqual([]);
  });
});
