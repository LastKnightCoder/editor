// @vitest-environment node
import { expect, it } from "vitest";
import { convertOneNotePage } from "../convert-page";
import type { NativeImportContext } from "../../types";
import type { Page, Paragraph } from "../vendor/semantic/content";

const context: NativeImportContext = {
  locate: async () => undefined,
  inputs: [],
  outputDirectory: "",
  checkpoint: () => undefined,
  progress: () => undefined,
  emit: async () => {
    throw new Error("Pure page conversion must not emit a document");
  },
  stage: async () => {
    throw new Error("This page has no attachments");
  },
};
const paragraph = (text: string, level: number, ordered = false): Paragraph => ({
  kind: "paragraph",
  runs: [{ text }],
  children: [],
  list: { level, ordered },
});
const page = (directContent: Page["directContent"]): Page => ({
  id: "page",
  title: "Mixed formats",
  level: 0,
  isConflictPage: false,
  isDeleted: false,
  outlines: [],
  directContent,
});

it("keeps every nested list when sibling levels change from bullets to numbering and back", async () => {
  const converted = await convertOneNotePage(
    page([
      paragraph("parent", 0),
      paragraph("first bullet", 1),
      paragraph("numbered sibling", 1, true),
      paragraph("last bullet", 1),
      paragraph("next parent", 0),
    ]),
    "source",
    context,
    () => undefined
  );
  const root = converted.content[0];
  if (root.type !== "bulleted-list") throw new Error("Expected the parent list");
  expect(root.children).toHaveLength(2);
  expect(root.children[0].children.map(block => block.type)).toEqual([
    "paragraph",
    "bulleted-list",
    "numbered-list",
    "bulleted-list",
  ]);
  for (const text of ["parent", "first bullet", "numbered sibling", "last bullet", "next parent"])
    expect(JSON.stringify(root)).toContain(text);
});

it("preserves literal source punctuation and combined marks while refusing control-obscured script links", async () => {
  const converted = await convertOneNotePage(
    page([
      {
        kind: "paragraph",
        children: [],
        runs: [
          {
            text: ":custom[保留] $$literal$$",
            bold: true,
            italic: true,
            underline: true,
            strikethrough: true,
          },
          { text: "unsafe label", hyperlinkUrl: "java\tscript:alert(1)" },
          { text: "x² + y₁", math: true },
        ],
      },
    ]),
    "source",
    context,
    () => undefined
  );
  const block = converted.content[0];
  if (block.type !== "paragraph") throw new Error("Expected source paragraph");
  expect(block.children[0]).toMatchObject({
    text: ":custom[保留] $$literal$$",
    bold: true,
    italic: true,
    underline: true,
    strikethrough: true,
  });
  expect(block.children[1]).toMatchObject({ text: "unsafe label" });
  expect(block.children[2]).toMatchObject({ type: "inline-math", tex: "x^{2} + y_{1}" });
  expect(converted.diagnostics.some(warning => warning.code === "onenote-link")).toBe(true);
});
