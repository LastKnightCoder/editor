// @vitest-environment node
import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { convertAppleTable } from "../table";
import type { AppleBodyContext } from "../convert-body";

it("converts the original public CRDT tables, including wide cells and right-to-left ordering, into editable cells", async () => {
  const context: AppleBodyContext = {
    checkpoint: () => undefined,
    warn: () => undefined,
    resolveLink: () => undefined,
    attachment: async () => undefined,
  };
  for (const name of [
    "table_gzipped.bin",
    "table_formats_gzipped.bin",
    "right_to_left_table_gzipped.bin",
  ]) {
    const bytes = await readFile(
      resolve(
        __dirname,
        "../../../../../src/importers/__tests__/fixtures/upstream/apple-notes",
        name
      )
    );
    const result = await convertAppleTable(bytes, context),
      table = result[0];
    if (table.type !== "table") throw new Error("Expected native table");
    expect(table.children.length, name).toBeGreaterThan(0);
    expect(
      table.children.every(row => row.children.length === table.children[0].children.length),
      name
    ).toBe(true);
    expect(
      table.children.every(row => row.children.every(cell => cell.children.length > 0)),
      name
    ).toBe(true);
    const text = (value: unknown): string =>
      !value || typeof value !== "object"
        ? ""
        : Array.isArray(value)
          ? value.map(text).join("")
          : "text" in value
            ? String(value.text)
            : "children" in value
              ? text(value.children)
              : "";
    if (name === "table_gzipped.bin")
      expect(table.children.map(row => row.children.map(text))).toEqual([
        ["Row 1 Column 1", "Row 1 Column 2"],
        ["Row 2 Column 1", "Row 2 Column 2"],
      ]);
    if (name === "right_to_left_table_gzipped.bin") {
      expect(text(table.children[0].children[1])).toBe("اول");
      expect(text(table.children[1].children[0])).toBe("نهاية");
    }
    if (name === "table_formats_gzipped.bin") {
      const serialized = JSON.stringify(table);
      for (const value of ["Bold italics", "Underline", "Mixed "])
        expect(serialized).toContain(value);
      expect(serialized).toContain('"bold":true');
      expect(serialized).toContain('"italic":true');
      expect(serialized).toContain('"underline":true');
    }
  }
});
