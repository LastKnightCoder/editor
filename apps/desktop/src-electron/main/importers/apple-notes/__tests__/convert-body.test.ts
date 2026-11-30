// @vitest-environment node
import { expect, it } from "vitest";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { convertAppleNoteBody, appleNoteTitle, type AppleBodyContext } from "../convert-body";
import { decodeAppleNote, type AppleNoteBody, type AppleNoteRun } from "../protobuf";

const directory = resolve(
  __dirname,
  "../../../../../src/importers/__tests__/fixtures/upstream/apple-notes"
);
function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}
function context() {
  const warnings: string[] = [];
  const value: AppleBodyContext = {
    checkpoint: () => undefined,
    warn: code => {
      warnings.push(code);
    },
    resolveLink: () => undefined,
    attachment: async () => undefined,
  };
  return { value, warnings };
}
function source(
  parts: { text: string; style?: AppleNoteRun["paragraphStyle"]; props?: Partial<AppleNoteRun> }[]
): AppleNoteBody {
  return {
    noteText: parts.map(part => part.text).join(""),
    attributeRun: parts.map(part => ({
      length: part.text.length,
      paragraphStyle: part.style,
      ...part.props,
    })),
  };
}

it("converts the original public prose, emoji and wide-character bodies without treating their text as Markdown", async () => {
  const files = (await readdir(directory)).filter(
    name => name.endsWith(".bin") && !name.includes("table")
  );
  expect(files.length).toBeGreaterThan(0);
  for (const name of files) {
    const body = decodeAppleNote(
        await readFile(resolve(directory, name)),
        name !== "simple_note_protobuf.bin"
      ),
      state = context();
    const converted = await convertAppleNoteBody(body, state.value);
    expect(converted.content.length, name).toBeGreaterThan(0);
    for (const leaf of nodes(converted.content, "formatted")) {
      const text = String(leaf.text);
      if (text.length) {
        expect(text.charCodeAt(0) >= 0xdc00 && text.charCodeAt(0) <= 0xdfff, name).toBe(false);
        expect(
          text.charCodeAt(text.length - 1) >= 0xd800 && text.charCodeAt(text.length - 1) <= 0xdbff,
          name
        ).toBe(false);
      }
    }
    const title = appleNoteTitle(body, "stored");
    expect(title.length, name).toBeGreaterThan(0);
  }
});

it("retains actual task state, mixed child lists, quote blocks and code URL text through native conversion", async () => {
  const body = source([
    { text: "待办\n", style: { styleType: 103, checklist: { done: 0 } } },
    { text: "完成\n", style: { styleType: 103, checklist: { done: 1 } } },
    { text: "Parent\n", style: { styleType: 100 } },
    { text: "Child\n", style: { styleType: 100, indentAmount: 1 } },
    { text: "Number\n", style: { styleType: 102, indentAmount: 1 } },
    { text: "引用\n", style: { blockquote: 1 } },
    {
      text: "https://example.com :custom[原文] $$literal$$\n",
      style: { styleType: 4 },
      props: { link: "https://example.com" },
    },
    { text: "Soft\u2028return\n", props: { fontWeight: 3, underlined: true } },
    { text: "\n", style: { styleType: 103, checklist: { done: 0 } } },
  ]);
  const state = context(),
    result = await convertAppleNoteBody(body, state.value);
  expect(nodes(result.content, "check-list-item").map(item => item.checked)).toEqual([
    false,
    true,
    false,
  ]);
  expect(nodes(result.content, "blockquote")).toHaveLength(1);
  expect(nodes(result.content, "code-step")[0]?.code).toBe(
    "https://example.com :custom[原文] $$literal$$"
  );
  expect(
    nodes(result.content, "formatted").some(
      leaf => leaf.text === "Soft\nreturn" && leaf.bold && leaf.italic && leaf.underline
    )
  ).toBe(true);
  const lists = nodes(result.content, "bulleted-list");
  expect(lists.length).toBeGreaterThan(0);
  expect(JSON.stringify(lists).includes("Child")).toBe(true);
  expect(JSON.stringify(lists).includes("Number")).toBe(true);
});

it("keeps missing objects readable and reports an incomplete source range instead of discarding the suffix", async () => {
  const body: AppleNoteBody = {
    noteText: "Title\nA\uFFFCB :demo[x] $$text$$",
    attributeRun: [{ length: 7 }],
  };
  const state = context(),
    result = await convertAppleNoteBody(body, state.value);
  const text = nodes(result.content, "formatted")
    .map(leaf => String(leaf.text))
    .join("");
  expect(text).toContain("A[未提供的嵌入对象]B :demo[x] $$text$$");
  expect(state.warnings).toContain("apple-note-ranges");
  expect(state.warnings).toContain("apple-note-attachment");
  expect(appleNoteTitle({ noteText: "\n\uFFFC\n完整标题\n正文", attributeRun: [] }, "stored")).toBe(
    "完整标题"
  );
});
